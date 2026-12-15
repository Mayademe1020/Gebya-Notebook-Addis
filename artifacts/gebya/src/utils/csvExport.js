// L3 — CSV export result, honestly reported.
//
// ExportPanel used to wrap exportToCSV in try/catch with an empty body, so a
// blocked download, a quota error or an IndexedDB failure left the spinner
// stopped and the owner believing a file was saved. This helper keeps the
// outcome (ok / error) so the panel can say what happened; it never throws.
//
// Kept pure so it is testable without a DOM: the caller supplies the export
// function (the real one creates a Blob and clicks an anchor).
export async function runCsvExport(exportFn, transactions, lang) {
  if (!Array.isArray(transactions)) {
    return { ok: false, error: new Error('CSV export needs a list of transactions') };
  }
  try {
    await exportFn(transactions, lang);
    return { ok: true, error: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }
}
