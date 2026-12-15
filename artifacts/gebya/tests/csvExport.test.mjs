// L3 — CSV export result.
//
// Before this, ExportPanel swallowed every export error with `catch { }`, so a
// blocked download, a quota error or an IndexedDB failure left the spinner
// stopped and the owner believing a file was saved. These tests pin the helper
// that turns the attempt into an outcome the panel can report.
//
// Run: ./node_modules/.bin/vitest run tests/csvExport.test.mjs
import { describe, expect, it, vi } from 'vitest';
import { runCsvExport } from '../src/utils/csvExport.js';

describe('runCsvExport', () => {
  it('reports ok when the export resolves', async () => {
    const exportFn = vi.fn().mockResolvedValue(undefined);
    const result = await runCsvExport(exportFn, [{ id: 1 }], 'am');
    expect(result).toEqual({ ok: true, error: null });
    expect(exportFn).toHaveBeenCalledWith([{ id: 1 }], 'am');
  });

  it('reports the error instead of swallowing it', async () => {
    const boom = new Error('QuotaExceededError');
    const result = await runCsvExport(() => Promise.reject(boom), [], 'en');
    expect(result.ok).toBe(false);
    expect(result.error).toBe(boom);
  });

  it('wraps a non-Error throw', async () => {
    const result = await runCsvExport(() => Promise.reject('nope'), [], 'en');
    expect(result.ok).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error.message).toBe('nope');
  });

  it('refuses to call the exporter without a transaction list', async () => {
    const exportFn = vi.fn();
    const result = await runCsvExport(exportFn, undefined, 'en');
    expect(result.ok).toBe(false);
    expect(exportFn).not.toHaveBeenCalled();
  });
});
