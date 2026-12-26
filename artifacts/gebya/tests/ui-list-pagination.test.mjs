// Progressive rendering guard for the two live unpaginated UI lists:
// CustomerList (Credit tab) and TimelineView (History/Report tab).
//
// Proves the initial render caps DOM rows while totals, filter counts and
// search stay computed over the full set, and that the pure paging helper
// reveals additional pages on demand and resets when criteria change.
//
// Run: ./node_modules/.bin/vitest run tests/ui-list-pagination.test.mjs
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LangContext } from '../src/context/LangContext.jsx';
import { ENGLISH_T } from '../src/context/dictionaries.js';
import {
  INITIAL_ROW_LIMIT,
  activePageFor,
  effectiveLimit,
  hiddenRowCount,
  nextPage,
  visibleRows,
} from '../src/utils/listPagination.js';
import CustomerList from '../src/components/CustomerList.jsx';
import TimelineView from '../src/components/TimelineView.jsx';

const langValue = { lang: 'en', t: ENGLISH_T, toggleLang: () => {} };

function renderWithLang(element) {
  return renderToStaticMarkup(
    React.createElement(LangContext.Provider, { value: langValue }, element),
  );
}

function customers(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    display_name: `Customer ${String(i).padStart(3, '0')}`,
    balance: 10,
    overdue_amount: 0,
    overdue_days: 0,
    has_overdue: false,
  }));
}

function reportRows(count) {
  return Array.from({ length: count }, (_, i) => ({
    report_id: `row-${i}`,
    report_kind: i % 2 === 0 ? 'sale' : 'expense',
    title: `Entry ${String(i).padStart(3, '0')}`,
    amount: 25,
    created_at: 1763700000000 + i * 1000,
  }));
}

function occurrences(html, pattern) {
  return (html.match(pattern) || []).length;
}

describe('list pagination helper', () => {
  it('caps the first page and reveals additional pages on demand', () => {
    const rows = customers(120);
    const key = 'all||overdue';
    let page = null;

    expect(effectiveLimit(key, page)).toBe(INITIAL_ROW_LIMIT);
    expect(visibleRows(rows, effectiveLimit(key, page))).toHaveLength(50);
    expect(hiddenRowCount(rows, effectiveLimit(key, page))).toBe(70);

    page = nextPage(key, page);
    expect(effectiveLimit(key, page)).toBe(100);
    expect(visibleRows(rows, effectiveLimit(key, page))).toHaveLength(100);
    expect(hiddenRowCount(rows, effectiveLimit(key, page))).toBe(20);

    page = nextPage(key, page);
    expect(effectiveLimit(key, page)).toBe(150);
    expect(visibleRows(rows, effectiveLimit(key, page))).toHaveLength(120);
    expect(hiddenRowCount(rows, effectiveLimit(key, page))).toBe(0);
  });

  it('resets the cap when the filter key changes, including on return to an earlier key', () => {
    const page = nextPage('all||overdue', nextPage('all||overdue', null));
    // A stale page from another criteria must be discarded, not merely ignored
    // for that render: returning to the original criteria starts at page one.
    expect(activePageFor('overdue||overdue', page)).toBeNull();
    expect(activePageFor('all||name', page)).toBeNull();
    expect(activePageFor('all||overdue', page)).toEqual(page);
    expect(effectiveLimit('overdue||overdue', page)).toBe(INITIAL_ROW_LIMIT);
    expect(effectiveLimit('all||name', page)).toBe(INITIAL_ROW_LIMIT);
  });
});

describe('CustomerList rendered cap', () => {
  it('renders only the first page of customers, with full totals and a load-more control', () => {
    const html = renderWithLang(React.createElement(CustomerList, {
      customers: customers(120),
    }));

    expect(occurrences(html, /Customer \d{3}/g)).toBe(INITIAL_ROW_LIMIT);
    expect(html).toContain('Showing 50 of 120 customers');
    expect(html).toContain('Load more · 70');
    // Hero totals and chip counts still cover all 120 customers.
    expect(html).toContain('120 customers · 0 overdue');
    expect(html).toContain('1,200');
  });

  it('shows no load-more control when every customer fits on one page', () => {
    const html = renderWithLang(React.createElement(CustomerList, {
      customers: customers(12),
    }));

    expect(occurrences(html, /Customer \d{3}/g)).toBe(12);
    expect(html).not.toContain('Load more');
  });
});

describe('TimelineView rendered cap', () => {
  it('renders only the first page of entries, with full filter counts and a load-more control', () => {
    const html = renderWithLang(React.createElement(TimelineView, {
      reportRows: reportRows(120),
      lang: 'en',
      handleExport: () => {},
      onEdit: () => {},
      listKey: 'today|all|1|2',
    }));

    expect(occurrences(html, /Entry \d{3}/g)).toBe(INITIAL_ROW_LIMIT);
    expect(html).toContain('Load more · 70');
    // Filter chips still count the whole data set.
    expect(html).toContain('All · 120');
    expect(html).toContain('Sales · 60');
    expect(html).toContain('Expenses · 60');
  });

  it('shows no load-more control when every entry fits on one page', () => {
    const html = renderWithLang(React.createElement(TimelineView, {
      reportRows: reportRows(20),
      lang: 'en',
      handleExport: () => {},
      onEdit: () => {},
      listKey: 'today|all|1|2',
    }));

    expect(occurrences(html, /Entry \d{3}/g)).toBe(20);
    expect(html).not.toContain('Load more');
  });
});
