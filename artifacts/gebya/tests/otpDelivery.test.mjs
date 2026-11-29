/**
 * @vitest-environment node
 *
 * H2 — the sign-in screen must not say "code sent" unless a code was really
 * sent. These tests pin the mapping from the server's delivery result to what
 * the user sees.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeDelivery, otpDeliveryOutcome } from '../src/utils/otpDelivery.js';

describe('sign-in wiring', () => {
  // The helper is useless if the screens do not use it. These guards are what
  // fail when someone puts back the old "always go to the code step" path.
  const surfaces = [
    '../src/components/AuthGate.jsx',
    '../src/components/JoinPage.jsx',
    '../src/components/shell/AuthRequiredPrompt.jsx',
  ];

  for (const file of surfaces) {
    it(`${file} sends the /auth/otp answer through otpDeliveryOutcome`, () => {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(source).toContain('otpDeliveryOutcome');
      expect(source).toContain('await requestOtp');
      // The classification must actually gate what the screen does next.
      expect(source).toContain('outcome.error');
    });
  }

  it('AuthGate no longer jumps to the code step before checking delivery', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/components/AuthGate.jsx', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/await requestOtp\([^)]*\);\s*\n\s*setStep\('otp'\)/);
  });
});

describe('normalizeDelivery', () => {
  it('keeps telegram and sms', () => {
    expect(normalizeDelivery({ delivery: 'telegram' })).toBe('telegram');
    expect(normalizeDelivery({ delivery: 'sms' })).toBe('sms');
  });

  it('treats anything unproven as none', () => {
    expect(normalizeDelivery({ delivery: 'none' })).toBe('none');
    expect(normalizeDelivery({})).toBe('none');
    expect(normalizeDelivery({ sent: true })).toBe('none');
    expect(normalizeDelivery(undefined)).toBe('none');
  });
});

describe('otpDeliveryOutcome', () => {
  it('moves to the code step and confirms only when Telegram delivered', () => {
    const out = otpDeliveryOutcome({ delivery: 'telegram' }, 'en');
    expect(out.step).toBe('otp');
    expect(out.error).toBeNull();
    expect(out.toast).toMatch(/Telegram/);
  });

  it('moves to the code step when SMS delivered', () => {
    const out = otpDeliveryOutcome({ delivery: 'sms' }, 'en');
    expect(out.step).toBe('otp');
    expect(out.error).toBeNull();
    expect(out.toast).toMatch(/SMS/);
  });

  it('stays on the phone step and explains when nothing was sent', () => {
    const out = otpDeliveryOutcome({ delivery: 'none', reason: 'sms_not_configured' }, 'en');
    expect(out.step).toBe('phone');
    expect(out.toast).toBeNull();
    expect(out.error).toMatch(/could not send a code/i);
    expect(out.error).toMatch(/without cloud/i);
  });

  it('does not show a success toast for an old server that only says sent:true', () => {
    const out = otpDeliveryOutcome({ ok: true, sent: true }, 'en');
    expect(out.step).toBe('phone');
    expect(out.toast).toBeNull();
    expect(out.error).toBeTruthy();
  });

  it('gives the Amharic line when the app is in Amharic', () => {
    const out = otpDeliveryOutcome({ delivery: 'telegram' }, 'am');
    expect(out.step).toBe('otp');
    expect(out.toast).toContain('ቴሌግራም');
  });
});
