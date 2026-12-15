/**
 * @vitest-environment node
 *
 * Health routes — M5 integration health.
 *
 * Express 5 testing pattern
 * ──────────────────────────────────────────────────────────────────────
 * Express 5 no longer invokes the `done` callback when a handler sends a
 * response (it did in Express 4). To drive a request through a router and wait
 * for the handler to finish we:
 *   1. Build a fake `req` via `createReq`.
 *   2. Build a fake `res` via `createRes` whose `json()` resolves a pending
 *      promise.
 *   3. Call `router.handle(req, res, done)` inside a promise that resolves when
 *      the response lands.
 * ──────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import healthRouter from "../../routes/health.js";
import { getIntegrationHealth } from "../../services/integrationHealth.js";
import { isSmsEnabled } from "../../services/smsSender.js";
import { isTelegramBotConfigured } from "../../services/telegramBotService.js";
import { isPushConfigured } from "../../services/pushNotificationSender.js";

vi.mock("../../services/smsSender.js", () => ({ isSmsEnabled: vi.fn() }));
vi.mock("../../services/telegramBotService.js", () => ({ isTelegramBotConfigured: vi.fn() }));
vi.mock("../../services/pushNotificationSender.js", () => ({ isPushConfigured: vi.fn() }));

const mockIsSmsEnabled = isSmsEnabled as ReturnType<typeof vi.fn>;
const mockIsTelegramBotConfigured = isTelegramBotConfigured as ReturnType<typeof vi.fn>;
const mockIsPushConfigured = isPushConfigured as ReturnType<typeof vi.fn>;

let pendingResolve: (() => void) | null = null;

function createReq(method: string, url: string, body: any = {}, query: any = {}, headers: any = {}, deviceContext: any = { userId: 1, businessId: 1, role: "owner", permissions: { can_edit_settings: true, can_view_reports: true } }): any {
  return { method, url, body, query, headers, locals: {}, params: {}, deviceContext };
}

function createRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    _statusCalled: false,
    headers: {},
    locals: {},
    status: vi.fn(function (this: any, code: number) {
      this.statusCode = code;
      this._statusCalled = true;
      return res;
    }),
    json: vi.fn(function (this: any, payload: any) {
      if (!this._statusCalled) this.status(200);
      this.body = payload;
      pendingResolve?.();
      pendingResolve = null;
      return res;
    }),
    send: vi.fn(function (this: any, payload: any) {
      if (!this._statusCalled) this.status(200);
      this.body = payload;
      pendingResolve?.();
      pendingResolve = null;
      return res;
    }),
    end: vi.fn(function (this: any) {
      if (!this._statusCalled) this.status(200);
      pendingResolve?.();
      pendingResolve = null;
      return res;
    }),
  };
  return res;
}

async function runHandler(req: any, res: any): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("runHandler timed out: handler never responded")), 6000);
    pendingResolve = () => {
      clearTimeout(timer);
      resolve();
    };
    healthRouter.handle(req, res, (err: any) => {
      clearTimeout(timer);
      if (err) reject(err);
    });
  });
}

describe("health routes — integration status (M5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsSmsEnabled.mockReturnValue(false);
    mockIsTelegramBotConfigured.mockReturnValue(false);
    mockIsPushConfigured.mockReturnValue(false);
  });

  it("reports the service as ok and every optional integration as not_configured by default", async () => {
    const res = createRes();
    await runHandler(createReq("GET", "/"), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      status: "ok",
      integrations: {
        sms: "not_configured",
        telegram: "not_configured",
        push: "not_configured",
      },
    });
  });

  it("reports sms as configured only when SMS sending is enabled", async () => {
    mockIsSmsEnabled.mockReturnValue(true);
    const res = createRes();
    await runHandler(createReq("GET", "/"), res);

    expect(res.body.integrations.sms).toBe("configured");
  });

  it("reports telegram as configured only when the bot token is present", async () => {
    mockIsTelegramBotConfigured.mockReturnValue(true);
    const res = createRes();
    await runHandler(createReq("GET", "/"), res);

    expect(res.body.integrations.telegram).toBe("configured");
  });

  it("reports push as configured only when VAPID is configured", async () => {
    mockIsPushConfigured.mockReturnValue(true);
    const res = createRes();
    await runHandler(createReq("GET", "/"), res);

    expect(res.body.integrations.push).toBe("configured");
  });

  it("getIntegrationHealth mirrors the per-integration statuses", () => {
    expect(getIntegrationHealth()).toEqual({
      sms: "not_configured",
      telegram: "not_configured",
      push: "not_configured",
    });
  });
});
