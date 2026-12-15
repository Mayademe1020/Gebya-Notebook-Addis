// Frontend client for the integration health endpoint (M5 — silent integrations).
//
// GET /api/healthz answers with the API status plus per-integration readiness:
//   { status: "ok", integrations: { sms: "not_configured" | "configured", ... } }
//
// SMS, push and Telegram are optional pilot integrations that default OFF, so
// the owner must be able to tell "the service is up" from "this channel is not
// configured" before they tap a send button that will queue into nothing.
const BASE = (import.meta.env.VITE_API_BASE ?? '/api').replace(/\/$/, '');

export const healthApi = {
  async getIntegrationStatus({ fetchImpl = fetch } = {}) {
    const res = await fetchImpl(`${BASE}/healthz`, { credentials: 'include' });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data?.integrations ?? {};
  },
};

export default healthApi;
