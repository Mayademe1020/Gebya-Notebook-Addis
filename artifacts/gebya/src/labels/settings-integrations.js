// Post-R2.1 labels — delivery-channel readiness (cleanup M5).
//
// Rule: "no anchor, no string". SMS and Telegram are optional pilot channels
// that default OFF, so Settings must say which one is actually configured
// before an owner taps "send reminder". The Amharic here is intentionally the
// English anchor: it is listed in docs/NEW_AMHARIC_STRINGS.md as PENDING the
// Merkato reviewer, who replaces `am` with the approved term. Until then an
// Amharic user sees the English string, which is honest and reviewable.
export default {
  "settings-integrations.title": { en: "Delivery channels", am: "Delivery channels" },
  "settings-integrations.sms": { en: "SMS (Ethio Telecom)", am: "SMS (Ethio Telecom)" },
  "settings-integrations.telegram": { en: "Telegram", am: "Telegram" },
  "settings-integrations.configured": { en: "Configured", am: "Configured" },
  "settings-integrations.not-configured": { en: "Not configured", am: "Not configured" },
  "settings-integrations.linked": { en: "Linked", am: "Linked" },
  "settings-integrations.not-linked": { en: "Not linked", am: "Not linked" },
  "settings-integrations.none-configured": {
    en: "No channel is configured, so reminders cannot be delivered yet.",
    am: "No channel is configured, so reminders cannot be delivered yet.",
  },
};
