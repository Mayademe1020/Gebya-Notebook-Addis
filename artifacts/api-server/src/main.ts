import 'dotenv/config';
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
// @ts-ignore
import helmet from "helmet";
// @ts-ignore
import rateLimit from "express-rate-limit";
import cookieParser from "cookie-parser";
import router from "./routes/index.js";
import { ensureSchema } from "./ensureSchema.js";
import { warmDb } from "@workspace/db";
import { scrubUrl } from "./lib/secure.js";
import { backupCreateBodyParser } from "./lib/backupBodyParser.js";
import { getIntegrationHealth } from "./services/integrationHealth.js";
import * as Sentry from "@sentry/node";

const app: Express = express();
// Trust the first proxy hop (Vercel) so req.ip reflects the real client IP
// behind X-Forwarded-For; required for accurate express-rate-limit behavior.
app.set("trust proxy", 1);
const isProduction = process.env.NODE_ENV === "production";

// H5 (telemetry): forward unhandled server errors to Sentry. Mirrors the
// client (`initSentry` gates on VITE_SENTRY_DSN and no-ops without it), so this
// init is a no-op until the pilot build env sets SENTRY_DSN. Privacy contract
// stays: sendDefaultPii false, exception-only, user consent not applicable to
// server-side crash reports.
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "production",
    release: process.env.SENTRY_RELEASE,
  });
}

function createRequestId() {
  return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
}

// ---- CORS CONFIG ----
const configuredOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const allowedOrigins = [
  process.env.REPLIT_DEV_DOMAIN
    ? `https://${process.env.REPLIT_DEV_DOMAIN}`
    : null,
  process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
  process.env.FRONTEND_URL || null,
  "https://gebya-notebook-addis-gebya.vercel.app",
  ...configuredOrigins,
].filter(Boolean) as string[];

function isAllowedOrigin(origin?: string | null) {
  if (!origin) {
    return true;
  }
  if (!isProduction && allowedOrigins.length === 0) {
    return true;
  }
  if (isProduction && allowedOrigins.length === 0) {
    console.error("[security] CORS_ORIGIN is not set in production. Rejecting all cross-origin requests.");
    return false;
  }
  // Local dev origins only outside production. Preview *.vercel.app subdomains
  // are attacker-controllable, so they are NEVER trusted — they must be added
  // explicitly via CORS_ORIGIN.
  if (!isProduction && (origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1"))) {
    return true;
  }
  return allowedOrigins.includes(origin);
}

// ---- SAFE HELMET ----
try {
  const h = (helmet as any)?.default ?? helmet;
  if (typeof h === "function") {
    app.use(h());
  }
} catch (e) {
  console.error("Helmet failed:", e);
}

// ---- CORS PREFLIGHT HANDLER ----
// Vercel serverless intercepts OPTIONS before reaching cors middleware,
// so we handle it explicitly BEFORE cors middleware to ensure it returns 200.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method === "OPTIONS") {
    const origin = req.headers.origin;
    // Only echo the origin when it is actually allowed. Sending "*" together
    // with credentials: true is invalid and rejected by browsers; for
    // disallowed origins we omit the header so the request is refused.
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Business-Id");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Max-Age", "86400");
    }
    res.status(200).end();
    return;
  }
  next();
});

// ---- CORS ----
app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  })
);

// ---- RATE LIMITS ----
try {
  const rl = (rateLimit as any)?.default ?? rateLimit;
  if (typeof rl === "function") {
    app.use(rl({ windowMs: 15 * 60 * 1000, max: 200, standardHeaders: true, legacyHeaders: false, message: { error: "Too many requests." } }));
  }
} catch (e) {
  console.error("RateLimit failed:", e);
}

// ---- BODY PARSING ----
// Full-ledger cloud snapshots need more than the 2 MB global cap (see
// lib/backupBodyParser.ts); mount that parser ahead of the global one.
app.use(backupCreateBodyParser);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

// ---- COOKIE PARSING (for httpOnly JWT cookie) ----
app.use(cookieParser());

// ---- REQUEST CONTEXT ----
app.use((req, res, next) => {
  const requestId = createRequestId();
  const startedAt = Date.now();
  res.locals.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  res.on("finish", () => {
    console.info("[api]", JSON.stringify({
      requestId,
      method: req.method,
      path: scrubUrl(req.originalUrl || req.url),
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
    }));
  });
  next();
});

// ---- ROOT ----
// Opening the API base URL (e.g. http://localhost:8080/ or the deployed
// api-server URL) used to return Express's default "Cannot GET /". Return a
// small status payload so the service is discoverable from the browser.
app.get("/", (_req, res) => {
  res.status(200).json({
    service: "gebya-api",
    status: "ok",
    message: "Gebya Notebook API",
    health: "/healthz",
    api: "/api",
  });
});

// In-app health check so /api/healthz resolves through the main Express app
// (not only the separate Vercel function). Handy for uptime probes and confirms
// the bundled server boots without depending on the standalone healthz file.
// M5: answer with the same per-integration status the /healthz router returns,
// so probes and the app's own health consumers see one shape.
app.get("/api/healthz", (_req, res) => {
  res.status(200).json({
    status: "ok",
    integrations: getIntegrationHealth(),
  });
});

// ---- ROUTES ----
// Bring the live DB schema in line with the code (idempotent, once per container)
// so e.g. createShop's INSERTs against `businesses` don't fail on stale columns.
//
// M3 fix: the schema migration is now AWAITED before any API route is served,
// instead of running fire-and-forget. The old fire-and-forget kicked the migration
// off in the background and let the first request race it, so after a cold start
// the first request could hit a missing table/column before the ALTERs finished and
// 500. Now the (memoized) migration promise is awaited via middleware ahead of the
// routers: the first request of a cold start waits for the bootstrap/ALTERs to
// settle, and every later request in the same cold start proceeds immediately
// (the promise is cached, so only the first request pays the wait).
//
// NOTE: the probes mounted above (`/` and `/api/healthz`) sit in the chain before
// this middleware, so uptime probes are never held up by schema convergence.
//
// The 690 ALTER statements can take >60s on cold start, which exceeds Vercel's
// serverless timeout and blocks ALL routes — that was the original motivation for
// fire-and-forget; with the gate in place the function holds the first request for
// the migration duration instead of letting it fail.
// Warm the DB connection pool before schema migration to reduce cold-start latency
warmDb().catch(() => {});
const schemaReady: Promise<void> = ensureSchema();
app.use((req: Request, res: Response, next: NextFunction) => {
  schemaReady.then(() => next()).catch(() => next());
});

app.use("/", router);
app.use("/api", router);

// ---- ERROR HANDLER ----
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const requestId = res.locals.requestId || createRequestId();
  console.error("[api:error]", JSON.stringify({
    requestId,
    method: req.method,
    path: scrubUrl(req.originalUrl || req.url),
    message: err instanceof Error ? err.message : "Unhandled error",
    cause:
      err instanceof Error && (err as any).cause
        ? String((err as any).cause)
        : undefined,
  }));

  // H5 (telemetry): report unhandled errors to Sentry. Captures the error
  // itself only - never the request body - and tags the route so server-side
  // issues are attributable without PII leaving the server.
  try {
    Sentry.withScope((scope) => {
      try {
        scope.setTag("route", scrubUrl(req.originalUrl || req.url));
      } catch {
        // tag failures must never break the error path
      }
    });
    Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
  } catch {
    // never let telemetry break the error path
  }

  if (res.headersSent) {
    return;
  }
  res.status(500).json({
    error: "Internal server error",
    request_id: requestId,
  });
});

export default app;