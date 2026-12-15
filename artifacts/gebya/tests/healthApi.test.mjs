/**
 * Unit tests for api/health.js — frontend client for the integration health
 * endpoint (M5 — silent integrations).
 * Mocks fetch; no real network needed.
 *
 * Run: pnpm vitest run tests/healthApi.test.mjs
 */
/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.stubEnv('VITE_API_BASE', 'http://localhost:3000');

const { healthApi } = await import('../src/api/health.js');

describe('healthApi.getIntegrationStatus', () => {
  let mockFetch;

  beforeEach(() => {
    mockFetch = vi.fn();
    globalThis.fetch = mockFetch;
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete globalThis.fetch;
  });

  it('GETs /api/healthz and returns the integrations map', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 'ok',
        integrations: {
          sms: 'not_configured',
          telegram: 'not_configured',
          push: 'not_configured',
        },
      }),
    });

    await expect(healthApi.getIntegrationStatus()).resolves.toEqual({
      sms: 'not_configured',
      telegram: 'not_configured',
      push: 'not_configured',
    });
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:3000/healthz',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('throws a descriptive error on a non-ok response', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Service unavailable' }),
    });

    await expect(healthApi.getIntegrationStatus()).rejects.toThrow('Service unavailable');
  });
});
