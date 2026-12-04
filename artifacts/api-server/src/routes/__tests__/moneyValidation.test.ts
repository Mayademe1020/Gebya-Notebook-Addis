/**
 * @vitest-environment node
 *
 * M1 money write boundary. /sync/push must:
 *   - reject non-finite / negative (where forbidden) / absurd amounts with 400,
 *     never clamp them, and
 *   - round a valid amount to 2 dp exactly once before it is stored, so a
 *     0.1 + 0.2 style float never reaches the column.
 *
 * No Postgres runs here: the db is mocked and we assert on the values the
 * route hands to drizzle (what would be stored) and on the HTTP status.
 */
process.env.JWT_SECRET = "test-secret-for-unit-tests";
process.env.APP_BASE_URL = "http://localhost:3000";

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDbSelect, mockDbInsert, mockDbUpdate, mockDbTransaction, mockDb } = vi.hoisted(() => {
  const mockDbSelect = vi.fn();
  const mockDbInsert = vi.fn();
  const mockDbUpdate = vi.fn();
  const mockDbTransaction = vi.fn((fn: any) => fn(mockDb));
  const mockDb = {
    select: (...a: any[]) => mockDbSelect(...a),
    insert: (...a: any[]) => mockDbInsert(...a),
    update: (...a: any[]) => mockDbUpdate(...a),
    transaction: mockDbTransaction,
  };
  return { mockDbSelect, mockDbInsert, mockDbUpdate, mockDbTransaction, mockDb };
});

vi.mock("@workspace/db", () => ({ db: mockDb, requireDb: vi.fn(() => mockDb), customerBalanceExpression: vi.fn() }));

vi.mock("@workspace/db/schema", () => ({
  transactions: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  customers: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  customerTransactions: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  catalogEntries: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  suppliers: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  supplierTransactions: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  staffMembers: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
  settings: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", key: "key", syncVersion: "syncVersion" },
  analytics: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", key: "key", syncVersion: "syncVersion" },
  devices: { userId: "userId", deviceId: "deviceId", tokenHash: "tokenHash", staffId: "staffId" },
  businessMembers: { userId: "userId", businessId: "businessId", role: "role", active: "active" },
  auditLog: { id: "id", businessId: "businessId" },
  notifications: { id: "id", businessId: "businessId", ownerUserId: "ownerUserId" },
  settlements: { businessId: "businessId", updatedAt: "updatedAt", deviceId: "deviceId", localId: "localId", syncVersion: "syncVersion", id: "id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  gt: vi.fn(() => ({})),
  asc: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  sql: Object.assign(vi.fn(() => ({})), { raw: vi.fn(() => ({})) }),
}));

vi.mock("jsonwebtoken", () => ({ default: { sign: vi.fn(), verify: vi.fn() } }));

vi.mock("../auth.js", () => ({ verifyJwt: vi.fn().mockReturnValue({ userId: 1 }) }));
vi.mock("../rateLimits.js", () => ({ syncRateLimiter: (_req: any, _res: any, next: any) => next() }));
vi.mock("../rbac.js", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireMembership: (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../services/pushNotificationSender.js", () => ({ sendPushToOwner: vi.fn() }));
vi.mock("../services/reminderConfiguration.js", () => ({ setLastReminderSentAt: vi.fn() }));
vi.mock("../services/reminderHistory.js", () => ({ createHistoryEntry: vi.fn() }));
vi.mock("../services/telegramBotService.js", () => ({ sendTelegramTextMessage: vi.fn() }));

import syncRouter from "../sync.js";
import { roundMoney2, MONEY_MAX_ABS } from "../../lib/money.js";

function makeReq(overrides: any = {}) {
  return {
    method: "POST", url: "/push", body: {}, query: {},
    headers: { authorization: "Bearer valid-token", "x-business-id": "1" },
    params: {}, ...overrides,
  } as any;
}

function makeRes() {
  const res: any = {};
  res.statusCode = 200;
  res.status = vi.fn(function (code: number) { res.statusCode = code; return res; });
  res.json = vi.fn(function (payload: any) { res.body = payload; return res; });
  return res;
}

function chainable(rows: any[]) {
  const q: any = {};
  q.from = vi.fn(() => q);
  q.where = vi.fn(() => q);
  q.orderBy = vi.fn(() => q);
  q.limit = vi.fn(() => Promise.resolve(rows));
  q.returning = vi.fn(() => Promise.resolve(rows));
  q.then = (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject);
  return q;
}

// insert().values(v) resolves and records the row that would be stored.
function insertChain(captured: any[]) {
  const q: any = {};
  q.values = vi.fn((v: any) => { captured.push(v); return Promise.resolve([v]); });
  q.returning = vi.fn(() => Promise.resolve([]));
  return q;
}

function findHandler(method: string, path: string) {
  const stack = (syncRouter as any).stack;
  const layer = stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  if (!layer) throw new Error(`${method.toUpperCase()} ${path} not found`);
  const routeStack = layer.route.stack;
  return routeStack[routeStack.length - 1].handle;
}

async function callHandler(handler: any, req: any, res: any) {
  const noop = () => {};
  await handler(req, res, noop);
}

// Wire the two auth/business selects plus a default empty lookup, and capture
// every row handed to insert().
function setup(captured: any[]) {
  mockDbSelect
    .mockReturnValueOnce(chainable([{ userId: 1, tokenHash: "hash", staffId: null }])) // validateAndLinkDevice
    .mockReturnValueOnce(chainable([{ businessId: 1 }])) // getBusinessForUser
    .mockReturnValue(chainable([])); // existing-row lookups
  mockDbUpdate.mockReturnValue({ set: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue(undefined) });
  mockDbInsert.mockImplementation(() => insertChain(captured));
}

function pushRow(table: string, row: any) {
  return { device_id: "dev-1", tables: { [table]: [row] } };
}

describe("POST /api/sync/push — money validation (M1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockDbInsert.mockReset();
    mockDbUpdate.mockReset();
    mockDbTransaction.mockReset();
    mockDbTransaction.mockImplementation((fn: any) => fn(mockDb));
  });

  const badCases: { name: string; table: string; row: any }[] = [
    { name: "NaN amount", table: "customer_transactions", row: { id: 1, transaction_id: "t1", customer_id: 1, type: "payment", amount: NaN, created_at: 1 } },
    { name: "Infinity amount", table: "customer_transactions", row: { id: 2, transaction_id: "t2", customer_id: 1, type: "payment", amount: Infinity, created_at: 1 } },
    { name: "negative payment", table: "customer_transactions", row: { id: 3, transaction_id: "t3", customer_id: 1, type: "payment", amount: -5, created_at: 1 } },
    { name: "absurd amount", table: "customer_transactions", row: { id: 4, transaction_id: "t4", customer_id: 1, type: "payment", amount: MONEY_MAX_ABS * 1000, created_at: 1 } },
    { name: "negative catalog price", table: "catalog_entries", row: { id: 5, transaction_id: "t5", name: "Sugar", default_price: -1, created_at: 1 } },
    { name: "negative paid_amount", table: "transactions", row: { id: 6, transaction_id: "t6", type: "sale", amount: 100, paid_amount: -1, item_name: "X", created_at: 1 } },
  ];

  for (const c of badCases) {
    it(`rejects ${c.name} with 400 and stores nothing`, async () => {
      const captured: any[] = [];
      setup(captured);
      const handler = findHandler("post", "/push");
      const res = makeRes();
      await callHandler(handler, makeReq({ body: pushRow(c.table, c.row) }), res);
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/money amount/i);
      expect(Array.isArray(res.body.details)).toBe(true);
      expect(res.body.details.length).toBeGreaterThan(0);
      // Nothing was written — the bad row aborted the push.
      expect(captured.length).toBe(0);
    });
  }

  it("rounds a 0.1 + 0.2 style amount to exactly 2 dp before storing", async () => {
    const captured: any[] = [];
    setup(captured);
    const handler = findHandler("post", "/push");
    const res = makeRes();
    const amount = 0.1 + 0.2; // 0.30000000000000004
    await callHandler(handler, makeReq({
      body: pushRow("catalog_entries", { id: 7, transaction_id: "t7", name: "Sugar", default_price: amount, created_at: 1 }),
    }), res);

    expect(res.statusCode).toBe(200);
    const stored = captured.find((r) => r && r.name === "Sugar");
    expect(stored).toBeTruthy();
    expect(stored.defaultPrice).toBe(0.3);
    expect(stored.defaultPrice).toBe(roundMoney2(amount));
  });

  it("stores a valid transaction amount rounded to 2 dp", async () => {
    const captured: any[] = [];
    setup(captured);
    const handler = findHandler("post", "/push");
    const res = makeRes();
    await callHandler(handler, makeReq({
      body: pushRow("transactions", { id: 8, transaction_id: "t8", type: "sale", amount: 0.1 + 0.2, item_name: "Milk", created_at: 1 }),
    }), res);
    expect(res.statusCode).toBe(200);
    const stored = captured.find((r) => r && r.itemName === "Milk");
    expect(stored.amount).toBe(0.3);
  });
});

describe("roundMoney2 (M1)", () => {
  it("rounds half away from zero to 2 dp and never drifts", () => {
    expect(roundMoney2(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney2(1.005)).toBe(1.01);
    expect(roundMoney2(-1.005)).toBe(-1.01);
    expect(roundMoney2(12.3)).toBe(12.3);
    expect(roundMoney2(Number.NaN)).toBeNaN();
  });
});