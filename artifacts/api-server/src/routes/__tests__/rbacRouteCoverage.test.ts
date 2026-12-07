/**
 * @vitest-environment node
 *
 * M4: RBAC coverage on every route.
 *
 * Before this change most API routes checked only that the token was valid
 * (`verifyJwt`) or that the caller was a member (`requireDeviceContext`).
 * A cashier, a viewer, or a revoked device could therefore call owner-only
 * endpoints: create/list/download a full shop snapshot, hand the shop's
 * sales/credit/customer data to a bank, or link a customer's ledger to an
 * external Telegram chat.
 *
 * These tests exercise the REAL `requirePermission` middleware (only the
 * database and the JWT verifier are mocked) and assert that a caller without
 * the permission is refused with 403 *before* the handler runs. Each block
 * also pins the route wiring in the source, so removing a gate fails here.
 */
process.env.JWT_SECRET = "test-secret-for-unit-tests";
process.env.APP_BASE_URL = "http://localhost:3000";

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

// ─── Mocked database ───────────────────────────────────────────────────────
// A queue of row-sets: each terminal query (`.limit()`, awaited `.then`,
// `.returning()`) consumes the next set. This lets one request walk the
// member lookup and then the handler's own queries.
const { state, mockDb } = vi.hoisted(() => {
  const state = { queue: [] as any[][], inserts: 0 };

  function nextRows(): any[] {
    return state.queue.length > 0 ? state.queue.shift()! : [];
  }

  function makeThenable(rows: any[]) {
    const p = Promise.resolve(rows);
    return {
      returning: () => p,
      then: (onF: any, onR: any) => p.then(onF, onR),
    };
  }

  const mockDb = {
    select: () => {
      const q: any = {};
      q.from = () => q;
      q.where = () => q;
      q.orderBy = () => q;
      q.limit = () => Promise.resolve(nextRows());
      q.then = (onF: any, onR: any) => Promise.resolve(nextRows()).then(onF, onR);
      return q;
    },
    insert: () => ({
      values: () => {
        state.inserts += 1;
        return makeThenable(nextRows());
      },
    }),
    update: () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) }),
    delete: () => ({ where: () => Promise.resolve(undefined) }),
  };

  return { state, mockDb };
});

vi.mock("@workspace/db", () => ({ db: mockDb, requireDb: () => mockDb }));

vi.mock("@workspace/db/schema", () => ({
  businessMembers: { userId: "userId", businessId: "businessId", role: "role", active: "active", permissions: "permissions" },
  auditLog: { id: "id", businessId: "businessId" },
  snapshots: { id: "id", userId: "userId" },
  businesses: { id: "id", name: "name" },
  customers: { id: "id", businessId: "businessId", name: "name", displayName: "displayName" },
  notifications: { id: "id", businessId: "businessId" },
  users: { id: "id", phoneNumber: "phoneNumber", email: "email" },
}));

vi.mock("@workspace/db/schema/bank_analytics", () => ({
  bankUsers: { id: "id", bankName: "bankName" },
  bankDataShares: { id: "id", businessId: "businessId", bankName: "bankName", status: "status" },
  bankReportSnapshots: { id: "id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  gt: vi.fn(() => ({})),
  gte: vi.fn(() => ({})),
  lte: vi.fn(() => ({})),
  asc: vi.fn(() => ({})),
  desc: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  sql: Object.assign(vi.fn(() => ({})), { raw: vi.fn(() => ({})) }),
}));

// The JWT verifier is the only auth seam; everything else (including the
// real requirePermission / requireDeviceContext) runs for real.
vi.mock("../auth.js", () => ({
  verifyJwt: (token: string) => (token === "valid-token" ? { userId: 7 } : null),
}));

import backupRouter from "../backup.js";
import analyticsRouter from "../analytics.js";
import telegramRouter from "../telegram.js";
import { requirePermission } from "../rbac.js";

// ─── Helpers ───────────────────────────────────────────────────────────────

function makeReq(method: string, url: string, opts: any = {}) {
  return {
    method,
    url,
    originalUrl: url,
    body: opts.body || {},
    query: opts.query || {},
    headers: opts.headers || {},
    params: opts.params || {},
    locals: {},
  } as any;
}

function makeRes() {
  let resolveDone: (v: any) => void = () => {};
  const done = new Promise<any>((r) => { resolveDone = r; });
  const res: any = { statusCode: 200, body: undefined, _statusCalled: false };
  res.status = (code: number) => { res.statusCode = code; res._statusCalled = true; return res; };
  res.json = (body: any) => { if (!res._statusCalled) res.statusCode = 200; res.body = body; resolveDone(res); return res; };
  res.send = (body: any) => { if (!res._statusCalled) res.statusCode = 200; res.body = body; resolveDone(res); return res; };
  res.end = () => { resolveDone(res); return res; };
  res.done = done;
  return res;
}

async function dispatch(router: any, req: any) {
  const res = makeRes();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("handler timed out")), 4000);
    router.handle(req, res, (err?: any) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    });
    res.done.then(() => { clearTimeout(timer); resolve(); }, reject);
  });
  return res;
}

function authHeader() {
  return { authorization: "Bearer valid-token" };
}

function ownerRows(businessId = 1) {
  return [{ role: "owner", permissions: {}, businessId }];
}

function cashierRows(permissions: Record<string, boolean>, businessId = 1) {
  return [{ role: "cashier", permissions, businessId }];
}

beforeEach(() => {
  state.queue = [];
  state.inserts = 0;
});

// ─── The middleware itself ─────────────────────────────────────────────────

describe("requirePermission middleware", () => {
  it("lets an owner through and attaches the device context", async () => {
    state.queue = [ownerRows()];
    const req = makeReq("POST", "/x", { headers: authHeader() });
    const res = makeRes();
    const next = vi.fn();
    await requirePermission("can_view_reports")(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.deviceContext).toMatchObject({ userId: 7, role: "owner", businessId: 1 });
  });

  it("refuses a cashier without the permission with 403 and names it", async () => {
    state.queue = [cashierRows({ can_view_reports: false })];
    const req = makeReq("GET", "/x", { headers: authHeader() });
    const res = makeRes();
    const next = vi.fn();
    await requirePermission("can_view_reports")(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_view_reports");
  });

  it("returns 401 without a token", async () => {
    const req = makeReq("GET", "/x", { headers: {} });
    const res = makeRes();
    const next = vi.fn();
    await requirePermission("can_view_reports")(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });
});

// ─── /backup ───────────────────────────────────────────────────────────────

describe("POST /backup/create", () => {
  it("refuses a cashier who may not view reports before the handler runs", async () => {
    state.queue = [cashierRows({ can_view_reports: false })];
    const res = await dispatch(backupRouter, makeReq("POST", "/create", {
      headers: authHeader(),
      body: { device_id: "d1", name: "n", payload: "{}" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_view_reports");
    // Only the violation audit insert happened; the snapshot insert did not.
    expect(state.inserts).toBe(1);
  });

  it("lets an owner create a snapshot", async () => {
    state.queue = [ownerRows(), [], [{ id: 1 }]];
    const res = await dispatch(backupRouter, makeReq("POST", "/create", {
      headers: authHeader(),
      body: { device_id: "d1", name: "n", payload: "{}" },
    }));
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe("GET /backup/list", () => {
  it("refuses a cashier who may not view reports", async () => {
    state.queue = [cashierRows({ can_view_reports: false })];
    const res = await dispatch(backupRouter, makeReq("GET", "/list", { headers: authHeader() }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_view_reports");
  });
});

describe("GET /backup/download/:id", () => {
  it("refuses a cashier who may not view reports", async () => {
    state.queue = [cashierRows({ can_view_reports: false })];
    const res = await dispatch(backupRouter, makeReq("GET", "/download/1", {
      headers: authHeader(),
      params: { id: "1" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_view_reports");
  });
});

describe("DELETE /backup/delete/:id", () => {
  it("refuses a cashier who may not delete records", async () => {
    state.queue = [cashierRows({ can_delete_records: false })];
    const res = await dispatch(backupRouter, makeReq("DELETE", "/delete/1", {
      headers: authHeader(),
      params: { id: "1" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_delete_records");
  });

  it("lets an owner delete a snapshot", async () => {
    state.queue = [ownerRows()];
    const res = await dispatch(backupRouter, makeReq("DELETE", "/delete/1", {
      headers: authHeader(),
      params: { id: "1" },
    }));
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

// ─── /analytics (merchant endpoints) ───────────────────────────────────────

describe("POST /analytics/share", () => {
  it("refuses a cashier who may not edit settings", async () => {
    state.queue = [cashierRows({ can_edit_settings: false })];
    const res = await dispatch(analyticsRouter, makeReq("POST", "/share", {
      headers: authHeader(),
      body: { bankName: "NBE" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_edit_settings");
  });

  it("lets an owner grant a share", async () => {
    // requirePermission resolves the member, then the handler resolves it again.
    state.queue = [ownerRows(), ownerRows(), [], [{ id: 5 }]];
    const res = await dispatch(analyticsRouter, makeReq("POST", "/share", {
      headers: authHeader(),
      body: { bankName: "NBE" },
    }));
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe("DELETE /analytics/share/:id", () => {
  it("refuses a cashier who may not edit settings", async () => {
    state.queue = [cashierRows({ can_edit_settings: false })];
    const res = await dispatch(analyticsRouter, makeReq("DELETE", "/share/5", {
      headers: authHeader(),
      params: { id: "5" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_edit_settings");
  });
});

describe("GET /analytics/shares", () => {
  it("refuses a cashier who may not view reports", async () => {
    state.queue = [cashierRows({ can_view_reports: false })];
    const res = await dispatch(analyticsRouter, makeReq("GET", "/shares", { headers: authHeader() }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_view_reports");
  });
});

// ─── /telegram (customer link endpoints) ───────────────────────────────────

describe("POST /telegram/link-sessions", () => {
  it("refuses a cashier who may not add records", async () => {
    state.queue = [cashierRows({ can_add_records: false })];
    const res = await dispatch(telegramRouter, makeReq("POST", "/link-sessions", {
      headers: authHeader(),
      body: { shopId: 1, token: "t", customerId: 1, customerName: "C", shopName: "S" },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_add_records");
  });

  it("lets a cashier with can_add_records reach the handler", async () => {
    state.queue = [cashierRows({ can_add_records: true })];
    const res = await dispatch(telegramRouter, makeReq("POST", "/link-sessions", {
      headers: authHeader(),
      body: { shopId: 1, token: "t", customerId: 1, customerName: "C", shopName: "S" },
    }));
    expect(res.statusCode).not.toBe(403);
  });
});

describe("POST /telegram/one-time-code", () => {
  it("refuses a cashier who may not add records", async () => {
    state.queue = [cashierRows({ can_add_records: false })];
    const res = await dispatch(telegramRouter, makeReq("POST", "/one-time-code", {
      headers: authHeader(),
      body: { shopId: 1, customerId: 1 },
    }));
    expect(res.statusCode).toBe(403);
    expect(res.body.missing_permission).toBe("can_add_records");
  });
});

// ─── Route wiring: every gate names a real permission ──────────────────────
// These fail on the pre-M4 source (no requirePermission on these routes).

function source(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

function block(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  expect(start, `missing ${startMarker}`).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start);
  return src.slice(start, end > start ? end : start + 600);
}

describe("route wiring", () => {
  it("gates /backup/create, /list, /download on can_view_reports", () => {
    const src = source("../backup.ts");
    expect(block(src, 'router.post("/create"', 'router.get("/list"')).toMatch(/requirePermission\("can_view_reports"\)/);
    expect(block(src, 'router.get("/list"', 'router.get("/download/:id"')).toMatch(/requirePermission\("can_view_reports"\)/);
    expect(block(src, 'router.get("/download/:id"', 'router.delete("/delete/:id"')).toMatch(/requirePermission\("can_view_reports"\)/);
  });

  it("gates /backup/delete on can_delete_records", () => {
    const src = source("../backup.ts");
    expect(block(src, 'router.delete("/delete/:id"', "export default")).toMatch(/requirePermission\("can_delete_records"\)/);
  });

  it("gates the analytics merchant routes", () => {
    const src = source("../analytics.ts");
    expect(block(src, 'router.post("/share"', 'router.delete("/share/:id"')).toMatch(/requirePermission\("can_edit_settings"\)/);
    expect(block(src, 'router.delete("/share/:id"', 'router.get("/shares"')).toMatch(/requirePermission\("can_edit_settings"\)/);
    expect(block(src, 'router.get("/shares"', "// ── Bank endpoints")).toMatch(/requirePermission\("can_view_reports"\)/);
  });

  it("gates the telegram customer link routes on can_add_records", () => {
    const src = source("../telegram.ts");
    expect(block(src, 'router.post("/link-sessions"', 'router.get("/link-sessions/:token"')).toMatch(/requirePermission\("can_add_records"\)/);
    expect(block(src, 'router.post("/one-time-code"', 'router.post("/customers/sync"')).toMatch(/requirePermission\("can_add_records"\)/);
  });
});