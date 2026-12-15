// M5 — integration health for the silent-integrations cleanup.
//
// SMS, push and Telegram are optional pilot integrations and all default OFF
// (no SMS credentials, no Telegram bot token, no VAPID keys). "The API is up"
// therefore does not mean "these channels can deliver". This is the single
// place that decides how each optional channel reports readiness, and the
// shape /api/healthz answers with.
//
// The cleanup-wave contract (pilot action plan, P1-5 — "Integration health in
// the API and in Settings"):
//   - /api/healthz exposes per-integration status so a caller (owner dashboard,
//     uptime probe, future Settings UI) can tell "service ok" from "sms not
//     configured".
//   - a failed send says why (e.g. "SMS is not configured") instead of a false
//     success.

import { isSmsEnabled } from "./smsSender.js";
import { isTelegramBotConfigured } from "./telegramBotService.js";
import { isPushConfigured } from "./pushNotificationSender.js";

export type IntegrationStatus = "not_configured" | "configured";

export interface IntegrationHealth {
  sms: IntegrationStatus;
  telegram: IntegrationStatus;
  push: IntegrationStatus;
}

export function getIntegrationHealth(): IntegrationHealth {
  return {
    sms: isSmsEnabled() ? "configured" : "not_configured",
    telegram: isTelegramBotConfigured() ? "configured" : "not_configured",
    push: isPushConfigured() ? "configured" : "not_configured",
  };
}
