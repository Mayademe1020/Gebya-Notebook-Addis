// Progressive rendering for in-memory UI lists.
//
// The full data set stays loaded so totals, filter counts, search and CSV export
// are unchanged. Only the rendered DOM rows are capped, and the user reveals
// another page on demand. A `key` describing the active query/filter/range
// resets the cap whenever the user changes criteria, so a fresh result set
// always starts at its first page.

export const INITIAL_ROW_LIMIT = 50;
export const ROW_PAGE_SIZE = 50;

export function activePageFor(key, page) {
  return page && page.key === key ? page : null;
}

export function effectiveLimit(key, page) {
  return activePageFor(key, page)?.limit ?? INITIAL_ROW_LIMIT;
}

export function nextPage(key, page) {
  return { key, limit: effectiveLimit(key, page) + ROW_PAGE_SIZE };
}

export function visibleRows(rows, limit) {
  return rows.slice(0, limit);
}

export function hiddenRowCount(rows, limit) {
  return Math.max(0, rows.length - limit);
}
