// H2 — honest OTP delivery result.
//
// POST /api/auth/otp answers with a real outcome:
//   { delivery: 'telegram' | 'sms' | 'none', reason, sent, provider }
// Before H2 it always answered `sent: true`, so a first-time phone with no
// linked Telegram chat and no SMS provider was told "code sent" and never got
// one. These helpers turn the server's answer into what the user actually sees:
// a truthful toast when a code really went out, and a truthful explanation
// (plus the "use without cloud" way out) when nothing did.
//
// Amharic: the Telegram line reuses the approved copy already shipped in the
// sign-in screen. The two new lines carry the English anchor in `am` until the
// Merkato reviewer approves them — see docs/NEW_AMHARIC_STRINGS.md. Do not
// invent Amharic here.
const COPY = {
  telegram: {
    en: 'Code sent! Check Telegram',
    // Approved string, reused byte-for-byte from the sign-in screen (AuthGate).
    am: 'ኮድ ተላክ! ቴሌግራም ያረጋግጡ',
  },
  sms: {
    en: 'Code sent by SMS',
    am: 'Code sent by SMS',
  },
  none: {
    en: 'We could not send a code. Ask the shop owner to link Telegram or turn on SMS, or use Gebya without cloud.',
    am: 'We could not send a code. Ask the shop owner to link Telegram or turn on SMS, or use Gebya without cloud.',
  },
};

export const OTP_DELIVERY = { TELEGRAM: 'telegram', SMS: 'sms', NONE: 'none' };

// Anything the server does not explicitly report as delivered counts as not
// delivered: an API that cannot name the channel has not proved anything.
export function normalizeDelivery(data) {
  const delivery = data?.delivery;
  if (delivery === OTP_DELIVERY.TELEGRAM || delivery === OTP_DELIVERY.SMS) return delivery;
  return OTP_DELIVERY.NONE;
}

/**
 * Map an /auth/otp response to the UI state it justifies.
 * Returns { delivery, step, toast, error }:
 *   delivered  → step 'otp',  toast shown, no error
 *   not delivered → step 'phone' (the "use without cloud" button is there),
 *                   error shown, no toast
 */
export function otpDeliveryOutcome(data, lang = 'en') {
  const delivery = normalizeDelivery(data);
  const copy = COPY[delivery];
  // `am` carries the English anchor for the strings the Merkato reviewer has
  // not approved yet (docs/NEW_AMHARIC_STRINGS.md §5), so the fallback is the
  // same text, never invented Amharic.
  const text = copy[lang] ?? copy.en;
  if (delivery === OTP_DELIVERY.NONE) {
    return { delivery, step: 'phone', toast: null, error: text };
  }
  return { delivery, step: 'otp', toast: text, error: null };
}