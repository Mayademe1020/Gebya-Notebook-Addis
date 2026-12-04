/**
 * M3 — schema migration must be awaited before API routes are served.
 *
 * The app used to kick off the schema migration (ensureSchema) fire-and-forget in
 * main.ts, so the first request after a cold start raced the bootstrap/ALTER
 * statements and could 500 on a missing table/column before the schema converged.
 * The fix awaits the (memoized) migration promise before the API router is mounted.
 *
 * These tests boot the REAL app from src/main.ts with the ensureSchema module mocked
 * to a controllable promise, and pin the cold-start behavior:
 *   1. /api/healthz stays ungated (uptime probes never wait on schema convergence),
 *   2. a data request that arrives while the migration is still running is held
 *      until it settles instead of being answered early and failing.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

const h = vi.hoisted(() => ({ ensureSchema: vi.fn() }));

vi.mock("../../ensureSchema.js", () => ({
  ensureSchema: h.ensureSchema,
}));

describe("M3 — first request after cold start waits for the schema migration", () => {
  let app: any;
  let server: any;
  let baseUrl: string;
  let releaseSchema: () => void;
  let gate: Promise<void>;

  beforeAll(async () => {
    process.env.JWT_SECRET = "test-secret-for-unit-tests";
    process.env.APP_BASE_URL = "http://localhost:3000";
    process.env.TELEGRAM_WEBHOOK_SECRET = "test-tg-webhook-secret";
    process.env.REMINDER_CRON_SECRET = "test-cron-secret";
    process.env.SMS_ENABLED = "false";

    h.ensureSchema.mockReset();
    // Migration promise that stays pending until the test releases it.
    gate = new Promise<void>((resolve) => {
      releaseSchema = resolve;
    });
    h.ensureSchema.mockReturnValue(gate);

    const mod = await import("../../main.js");
    app = mod.default;

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("does not hold the health probe while the migration is pending", async () => {
    const res = await fetch(`${baseUrl}/api/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("ok");
  }, 10000);

  it("holds the first data request until the migration promise settles", async () => {
    const controller = new AbortController();
    const pending = fetch(`${baseUrl}/api/notifications`, { signal: controller.signal })
      .then(
        (res) => ({ settled: true as const, status: res.status }),
        () => ({ settled: false as const }),
      );
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("answered before migration settled")), 2000));
    let answeredEarly = false;
    try {
      await Promise.race([pending, timeout]);
      answeredEarly = true;
    } catch {
      answeredEarly = false;
    }
    // While the migration is still pending the request must not be answered yet.
    expect(answeredEarly).toBe(false);

    // Release the migration; the held request must now complete normally.
    releaseSchema();
    const finalOutcome = await pending;
    expect(finalOutcome.settled).toBe(true);
    controller.abort();
  }, 10000);
});
