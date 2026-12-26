/**
 * @vitest-environment node
 *
 * Cloud snapshot transport contract for /backup/*.
 *
 * The client's snapshot payload carries the full local ledger (including
 * settlements and analytics, as captured by BACKUP_TABLES) as one JSON string.
 * The server must store and return that payload verbatim with a checksum that
 * matches it, and record the table list in the `tables` metadata column — no
 * column renaming, filtering or truncation on the way through.
 */
process.env.JWT_SECRET = "test-secret-for-unit-tests";
process.env.APP_BASE_URL = "http://localhost:3000";

import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";

const { state, mockDb } = vi.hoisted(() => {
  const state = {
    queue: [] as any[][],
    stored: [] as any[],
    inserted: [] as any[],
  };

  function thenable(rows: any[]) {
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
      q.limit = () => Promise.resolve(state.queue.length ? state.queue.shift()! : []);
      q.then = (onF: any, onR: any) => Promise.resolve(state.queue.length ? state.queue.shift()! : []).then(onF, onR);
      return q;
    },
    insert: () => ({
      values: (values: any) => {
        state.inserted.push(values);
        return thenable([]);
      },
    }),
    delete: () => ({ where: () => Promise.resolve(undefined) }),
  };

  return { state, mockDb };
});

vi.mock("@workspace/db", () => ({ db: mockDb, requireDb: () => mockDb }));
vi.mock("@workspace/db/schema", () => ({
  snapshots: { id: "id", userId: "userId", createdAt: "createdAt" },
  businessMembers: { userId: "userId", businessId: "businessId", role: "role", active: "active", permissions: "permissions" },
  auditLog: { id: "id", businessId: "businessId" },
  users: { id: "id", phoneNumber: "phoneNumber", email: "email" },
}));
vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  desc: vi.fn(() => ({})),
}));
vi.mock("../auth.js", () => ({
  verifyJwt: (token: string) => (token === "valid-token" ? { userId: 7 } : null),
}));

import backupRouter from "../backup.js";

function makeReq(method: string, url: string, opts: any = {}) {
  return {
    method,
    url,
    originalUrl: url,
    body: opts.body || {},
    query: {},
    headers: { authorization: "Bearer valid-token" },
    params: opts.params || {},
    locals: {},
  } as any;
}

function makeRes() {
  let resolveDone: (v: any) => void = () => {};
  const done = new Promise<any>((r) => { resolveDone = r; });
  const res: any = { statusCode: 200 };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => { res.body = body; resolveDone(res); return res; };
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

describe("/backup snapshot payload transport", () => {
  beforeEach(() => {
    state.queue = [];
    state.stored = [];
    state.inserted = [];
  });

  it("stores and downloads settlements and analytics verbatim with a matching checksum", async () => {
    const tables = {
      transactions: [{ id: 1, amount: 100, item_name: "Teff" }],
      settlements: [{ id: 3, settlement_id: "s-3", staff_id: 2, expected_cash: 2500, reconciliation_status: "confirmed" }],
      analytics: [{ key: "session_count", value: "42", count: 42, created_at: 1763600000000 }],
      settings: [{ key: "shop_name", value: "Tigist Shop" }],
    };
    const payload = JSON.stringify({
      gebya_backup_version: 1,
      tables,
      count: 4,
    });

    // requirePermission membership lookup, then /create's existing-snapshots query
    state.queue = [[{ role: "owner", permissions: {}, businessId: 1 }], []];
    const created = await dispatch(backupRouter, makeReq("POST", "/create", {
      body: {
        device_id: "device-1",
        name: "Auto-backup 2026-12-26",
        tables: Object.keys(tables),
        record_count: 4,
        payload,
      },
    }));
    expect(created.statusCode).toBe(200);
    expect(created.body.ok).toBe(true);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0].payload).toBe(payload);
    expect(JSON.parse(state.inserted[0].tables)).toContain("settlements");
    expect(JSON.parse(state.inserted[0].tables)).toContain("analytics");
    expect(state.inserted[0].checksum).toBe(crypto.createHash("sha256").update(payload).digest("hex"));

    // Store what /create inserted, then serve it back through /download/:id
    state.stored = [{ ...state.inserted[0], id: 7 }];
    state.queue = [
      [{ role: "owner", permissions: {}, businessId: 1 }],
      state.stored,
    ];
    const downloaded = await dispatch(backupRouter, makeReq("GET", "/download/7", { params: { id: "7" } }));
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.body.snapshot.payload).toBe(payload);
    expect(JSON.parse(downloaded.body.snapshot.payload).tables).toEqual(tables);
  });
});
