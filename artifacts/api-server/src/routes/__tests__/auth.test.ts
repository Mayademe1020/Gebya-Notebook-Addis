/**
 * @vitest-environment node
 */
process.env.JWT_SECRET = "test-secret-for-unit-tests";
process.env.NODE_ENV = "development";

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockDbSelect, mockDbInsert, mockDbUpdate, mockDb } = vi.hoisted(() => {
  const mockDbSelect = vi.fn();
  const mockDbInsert = vi.fn();
  const mockDbUpdate = vi.fn();
  const mockDb = {
    select: (...a: any[]) => mockDbSelect(...a),
    insert: (...a: any[]) => mockDbInsert(...a),
    update: (...a: any[]) => mockDbUpdate(...a),
  };
  return { mockDbSelect, mockDbInsert, mockDbUpdate, mockDb };
});

vi.mock("@workspace/db", () => ({ db: mockDb, requireDb: vi.fn(() => mockDb) }));

vi.mock("@workspace/db/schema", () => ({
  users: { id: "id", phoneNumber: "phone_number", active: "active", preferredLang: "preferred_lang", createdAt: "created_at" },
  devices: { deviceId: "device_id", userId: "user_id", name: "name", lastSeenAt: "last_seen_at" },
  otps: { id: "id", phoneNumber: "phone_number", codeHash: "code_hash", otpHash: "otp_hash", attempts: "attempts", maxAttempts: "max_attempts", expiresAt: "expires_at", consumed: "consumed", userId: "user_id", verifiedAt: "verified_at", lockedAt: "locked_at", createdAt: "created_at" },
  businesses: { id: "id", name: "name", plan: "plan" },
  businessMembers: { userId: "user_id", businessId: "business_id", role: "role", permissions: "permissions" },
  revokedTokens: { jti: "jti", userId: "user_id", revokedAt: "revoked_at", expiresAt: "expires_at", reason: "reason" },
  normalizePhone: vi.fn((p: string) => (p && p.length >= 8 ? `+251${p.replace(/^0/, "")}` : null)),
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  gt: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  desc: vi.fn(() => ({})),
}));

vi.mock("jsonwebtoken", () => ({
  default: {
    sign: vi.fn(() => "mock-jwt-token"),
    verify: vi.fn(() => ({ userId: 1, type: "access" })),
    decode: vi.fn(() => ({ userId: 1, type: "access", role: "owner", jti: "mock-jti", exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) })),
  },
}));

vi.mock("../../services/telegramBotService.js", () => ({
  sendTelegramTextMessage: vi.fn(),
  isTelegramBotConfigured: vi.fn(() => true),
}));

vi.mock("../../services/smsSender.js", () => ({
  sendSms: vi.fn(),
  isSmsEnabled: vi.fn(() => false),
}));

import authRouter from "../auth.js";
import { normalizePhone } from "@workspace/db/schema";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { sendTelegramTextMessage, isTelegramBotConfigured } from "../../services/telegramBotService.js";
import { sendSms, isSmsEnabled } from "../../services/smsSender.js";

function hashOtpForTest(plain: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(plain, salt, 100000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

const mockNormalizePhone = normalizePhone as ReturnType<typeof vi.fn>;
const mockJwtSign = jwt.sign as ReturnType<typeof vi.fn>;
const mockJwtVerify = jwt.verify as ReturnType<typeof vi.fn>;

function chainable(rows: any[]) {
  const q: any = {};
  q.from = vi.fn(() => q);
  q.where = vi.fn(() => q);
  q.orderBy = vi.fn(() => q);
  q.limit = vi.fn(() => Promise.resolve(rows));
  q.returning = vi.fn(() => Promise.resolve(rows));
  return q;
}

function findHandler(method: string, path: string) {
  const stack = (authRouter as any).stack;
  const layer = stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  if (!layer) throw new Error(`${method.toUpperCase()} ${path} not found`);
  const routeStack = layer.route.stack;
  return routeStack[routeStack.length - 1].handle;
}

function makeRes() {
  const res: any = {};
  res.statusCode = 200;
  res.status = vi.fn(function (code: number) { res.statusCode = code; return res; });
  res.json = vi.fn(function (payload: any) { res.body = payload; return res; });
  res.cookie = vi.fn();
  res.clearCookie = vi.fn();
  return res;
}

function makeReq(overrides: any = {}) {
  return {
    method: "POST", url: "/otp", body: {}, query: {},
    headers: {}, params: {}, cookies: {}, ...overrides,
  } as any;
}

describe("POST /api/auth/otp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockDbInsert.mockReset();
    mockDbUpdate.mockReset();
    mockNormalizePhone.mockImplementation((p: string) => (p && p.length >= 8 ? `+251${p.replace(/^0/, "")}` : null));
  });

  it("returns 400 when phone_number is missing", async () => {
    const handler = findHandler("post", "/otp");
    const req = makeReq({ body: {} });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/phone_number/);
  });

  it("returns 400 for invalid phone number", async () => {
    mockNormalizePhone.mockReturnValue(null);
    const handler = findHandler("post", "/otp");
    const req = makeReq({ body: { phone_number: "not-a-phone" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Invalid/);
  });

  it("returns ok=true with otp in dev mode", async () => {
    mockNormalizePhone.mockReturnValue("+251911111111");
    mockDbSelect.mockReturnValueOnce(chainable([]));
    mockDbInsert.mockReturnValue({ values: vi.fn().mockReturnThis(), returning: vi.fn().mockResolvedValue([]) });
    const handler = findHandler("post", "/otp");
    const req = makeReq({ body: { phone_number: "0911111111" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.phone_number).toBe("+251911111111");
    expect(res.body.otp).toBeDefined();
    expect(res.body.otp).toMatch(/^\d{6}$/);
  });
});

/**
 * H2 — the OTP route must report what actually happened. Before this, it
 * answered `sent: true` even when SMS was disabled (the default) and the user
 * had no linked Telegram, so a first-time phone was told "code sent" and never
 * received one.
 */
describe("POST /api/auth/otp — delivery result (H2)", () => {
  const mockTelegramSend = sendTelegramTextMessage as ReturnType<typeof vi.fn>;
  const mockTelegramConfigured = isTelegramBotConfigured as ReturnType<typeof vi.fn>;
  const mockSmsSend = sendSms as ReturnType<typeof vi.fn>;
  const mockSmsEnabled = isSmsEnabled as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockDbInsert.mockReset();
    mockDbUpdate.mockReset();
    mockNormalizePhone.mockImplementation((p: string) => (p && p.length >= 8 ? `+251${p.replace(/^0/, "")}` : null));
    mockDbInsert.mockReturnValue({ values: vi.fn().mockReturnThis(), returning: vi.fn().mockResolvedValue([]) });
    mockTelegramConfigured.mockReturnValue(true);
    mockTelegramSend.mockResolvedValue(undefined);
    mockSmsEnabled.mockReturnValue(false);
    mockSmsSend.mockResolvedValue({ success: true });
  });

  async function requestOtp(phone: string, userRows: any[] = []) {
    mockDbSelect.mockReturnValueOnce(chainable(userRows));
    const handler = findHandler("post", "/otp");
    const res = makeRes();
    await handler(makeReq({ body: { phone_number: phone } }), res, () => {});
    return res;
  }

  it("reports delivery 'none' when the phone has no Telegram and SMS is off", async () => {
    const res = await requestOtp("0922222201");
    expect(res.statusCode).toBe(200);
    expect(res.body.delivery).toBe("none");
    expect(res.body.reason).toBe("sms_not_configured");
    expect(res.body.sent).toBe(false);
    expect(res.body.provider).toBeNull();
  });

  it("reports delivery 'telegram' when a linked chat really got the code", async () => {
    const res = await requestOtp("0922222202", [{ id: 7, telegramChatId: "555" }]);
    expect(res.body.delivery).toBe("telegram");
    expect(res.body.sent).toBe(true);
    expect(res.body.reason).toBeNull();
    expect(mockTelegramSend).toHaveBeenCalledTimes(1);
    expect(mockTelegramSend.mock.calls[0][0]).toBe("555");
  });

  it("does not claim delivery when the Telegram bot is not configured", async () => {
    mockTelegramConfigured.mockReturnValue(false);
    const res = await requestOtp("0922222203", [{ id: 7, telegramChatId: "555" }]);
    expect(res.body.delivery).toBe("none");
    expect(res.body.reason).toBe("telegram_not_configured");
    expect(res.body.sent).toBe(false);
    expect(mockTelegramSend).not.toHaveBeenCalled();
  });

  it("does not claim delivery when Telegram throws", async () => {
    mockTelegramSend.mockRejectedValue(new Error("telegram down"));
    const res = await requestOtp("0922222204", [{ id: 7, telegramChatId: "555" }]);
    expect(res.body.delivery).toBe("none");
    expect(res.body.reason).toBe("telegram_send_failed");
    expect(res.body.sent).toBe(false);
  });

  it("reports delivery 'sms' when SMS is enabled and the provider accepts", async () => {
    mockSmsEnabled.mockReturnValue(true);
    const res = await requestOtp("0922222205");
    expect(res.body.delivery).toBe("sms");
    expect(res.body.sent).toBe(true);
    expect(mockSmsSend).toHaveBeenCalledTimes(1);
  });

  it("does not claim delivery when the SMS provider rejects the message", async () => {
    mockSmsEnabled.mockReturnValue(true);
    mockSmsSend.mockResolvedValue({ success: false, error: "no credit" });
    const res = await requestOtp("0922222206");
    expect(res.body.delivery).toBe("none");
    expect(res.body.reason).toBe("sms_send_failed");
    expect(res.body.sent).toBe(false);
  });
});

describe("POST /api/auth/verify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockDbInsert.mockReset();
    mockDbUpdate.mockReset();
    mockJwtSign.mockReturnValue("mock-jwt-token");
    mockNormalizePhone.mockImplementation((p: string) => (p && p.length >= 8 ? `+251${p.replace(/^0/, "")}` : null));
  });

  it("returns 400 when phone_number is missing", async () => {
    const handler = findHandler("post", "/verify");
    const req = makeReq({ body: { otp: "123456" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/phone_number and otp/);
  });

  it("returns 400 when otp is missing", async () => {
    const handler = findHandler("post", "/verify");
    const req = makeReq({ body: { phone_number: "0911111111" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/phone_number and otp/);
  });

  it("returns 400 for invalid phone number", async () => {
    mockNormalizePhone.mockReturnValue(null);
    const handler = findHandler("post", "/verify");
    const req = makeReq({ body: { phone_number: "123", otp: "123456" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Invalid/);
  });

  it("returns 400 when no OTP record found", async () => {
    mockNormalizePhone.mockReturnValue("+251911111111");
    mockDbSelect.mockReturnValueOnce(chainable([]));
    const handler = findHandler("post", "/verify");
    const req = makeReq({ body: { phone_number: "0911111111", otp: "123456" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Invalid or expired OTP/);
  });

  it("returns 200 with token for valid OTP", async () => {
    mockNormalizePhone.mockReturnValue("+251911111111");
    const storedHash = hashOtpForTest("123456");
    mockDbSelect
      .mockReturnValueOnce(chainable([{ id: 1, phoneNumber: "+251911111111", codeHash: storedHash, attempts: 0, maxAttempts: 5, expiresAt: new Date(Date.now() + 600000), consumed: false }]))
      .mockReturnValueOnce(chainable([{ id: 1, phoneNumber: "+251911111111", active: true }]))
      .mockReturnValueOnce(chainable([{ businessId: 1, role: "owner", permissions: null }]))
      .mockReturnValueOnce(chainable([{ id: 1, name: "Test Shop", plan: "free" }]));
    mockDbUpdate.mockReturnValue({ set: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue(undefined) });
    mockDbInsert.mockReturnValue({ values: vi.fn().mockReturnThis(), returning: vi.fn().mockResolvedValue([{ id: 1, phoneNumber: "+251911111111" }]) });
    const handler = findHandler("post", "/verify");
    const req = makeReq({ body: { phone_number: "0911111111", otp: "123456" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.token).toBe("mock-jwt-token");
    expect(res.body.user).toBeDefined();
  });
});

describe("POST /api/auth/link-device", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbInsert.mockReset();
    mockJwtVerify.mockReturnValue({ userId: 1, type: "access" });
  });

  it("returns 401 when no token", async () => {
    const handler = findHandler("post", "/link-device");
    const req = makeReq({ headers: {} });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toMatch(/token/);
  });

  it("returns 400 when device_id is missing", async () => {
    const handler = findHandler("post", "/link-device");
    const req = makeReq({ headers: { authorization: "Bearer valid-token" }, body: {} });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/device_id/);
  });

  it("returns ok=true with device_id for valid request", async () => {
    mockDbInsert.mockReturnValue({ values: vi.fn().mockReturnThis(), onConflictDoUpdate: vi.fn().mockResolvedValue(undefined) });
    const handler = findHandler("post", "/link-device");
    const req = makeReq({ headers: { authorization: "Bearer valid-token" }, body: { device_id: "device-123" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.device_id).toBe("device-123");
  });
});

describe("POST /api/auth/logout", () => {
  it("returns ok=true and clears cookie", async () => {
    const handler = findHandler("post", "/logout");
    const req = makeReq({});
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.clearCookie).toHaveBeenCalled();
  });
});

describe("GET /api/auth/me", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockJwtVerify.mockReturnValue({ userId: 1, type: "access" });
  });

  it("returns 401 when no token", async () => {
    const handler = findHandler("get", "/me");
    const req = makeReq({ method: "GET", url: "/me", headers: {}, cookies: {} });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toMatch(/token/);
  });

  it("returns 404 when user not found", async () => {
    mockDbSelect.mockReturnValueOnce(chainable([]));
    const handler = findHandler("get", "/me");
    const req = makeReq({ method: "GET", url: "/me", headers: { authorization: "Bearer valid-token" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(404);
    expect(res.body.error).toMatch(/User not found/);
  });

  it("returns user info for valid token", async () => {
    mockDbSelect
      .mockReturnValueOnce(chainable([{ id: 1, phoneNumber: "+251911111111", active: true, preferredLang: "en", createdAt: new Date() }]))
      .mockReturnValueOnce(chainable([{ businessId: 1, role: "owner", permissions: null }]))
      .mockReturnValueOnce(chainable([{ id: 1, name: "Test Shop", plan: "free" }]));
    const handler = findHandler("get", "/me");
    const req = makeReq({ method: "GET", url: "/me", headers: { authorization: "Bearer valid-token" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.phone_number).toBe("+251911111111");
  });
});

describe("POST /api/auth/refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReset();
    mockDbInsert.mockReset();
    mockDbUpdate.mockReset();
    // Default verify: returns a valid decoded payload with role/jti/exp.
    const nowSec = Math.floor(Date.now() / 1000);
    mockJwtVerify.mockImplementation((_token: string, _secret: any, options?: any) => {
      if (options?.ignoreExpiration) return { userId: 1, type: "access", role: "owner", jti: "mock-jti", exp: nowSec - 60, iat: nowSec - 3600 };
      return { userId: 1, type: "access", role: "owner", jti: "mock-jti", exp: nowSec + 3600, iat: nowSec };
    });
  });

  it("returns 401 when no token is presented", async () => {
    const handler = findHandler("post", "/refresh");
    const req = makeReq({ headers: {} });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toMatch(/token/i);
  });

  it("returns 401 for a token that is past the refresh window", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // token is 2 years old — well past the 1y + 30d window
    mockJwtVerify.mockImplementation((_t: string, _s: any, options?: any) => ({
      userId: 1, type: "access", role: "owner", jti: "old-jti",
      exp: nowSec - 365 * 24 * 60 * 60, iat: nowSec - 2 * 365 * 24 * 60 * 60,
      ...(options?.ignoreExpiration ? {} : {}),
    }));
    // jwt.decode (not the verify mock) is what the handler reads for iat
    vi.mocked(jwt.decode).mockReturnValueOnce({
      userId: 1, role: "owner", jti: "old-jti",
      exp: nowSec - 365 * 24 * 60 * 60, iat: nowSec - 2 * 365 * 24 * 60 * 60,
    } as any);
    const handler = findHandler("post", "/refresh");
    const req = makeReq({ headers: { authorization: "Bearer expired-old-token" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe("refresh_window_closed");
  });

  it("returns 401 when the token has been revoked", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    vi.mocked(jwt.decode).mockReturnValueOnce({
      userId: 1, role: "owner", jti: "revoked-jti",
      exp: nowSec + 3600, iat: nowSec,
    } as any);
    mockDbSelect.mockReturnValueOnce(chainable([{ jti: "revoked-jti" }]));
    const handler = findHandler("post", "/refresh");
    const req = makeReq({ headers: { authorization: "Bearer revoked-token" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe("token_revoked");
  });

  it("returns a new token for a valid in-window token", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    vi.mocked(jwt.decode).mockReturnValueOnce({
      userId: 1, role: "owner", jti: "fresh-jti",
      exp: nowSec + 3600, iat: nowSec,
    } as any);
    mockDbSelect.mockReturnValueOnce(chainable([])); // not revoked
    const handler = findHandler("post", "/refresh");
    const req = makeReq({ headers: { authorization: "Bearer fresh-token" } });
    const res = makeRes();
    await handler(req, res, () => {});
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.token).toBe("mock-jwt-token");
    expect(res.body.role).toBe("owner");
  });
});
