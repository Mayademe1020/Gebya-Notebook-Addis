import { expect, test } from '@playwright/test';

const TOTAL = 120;
const INITIAL = 50;
const PAGE = 50;

async function seedLists(page: import('@playwright/test').Page) {
  await page.evaluate(async (count) => {
    const request = indexedDB.open('GebyaDB');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const now = Date.now();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const todayStart = startOfDay.getTime();

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['settings', 'customers', 'transactions'], 'readwrite');
      const settings = tx.objectStore('settings');
      settings.put({ key: 'intro_seen', value: 'yes' });
      settings.put({ key: 'shop_name', value: 'Test Shop' });
      settings.put({ key: 'recovery_nudge_dismissed', value: true });
      settings.put({
        key: 'cached_permissions',
        value: {
          permissions: {
            can_manage_team: true,
            can_delete_records: true,
            can_edit_settings: true,
            can_add_records: true,
            can_view_reports: true,
          },
          role: 'owner',
          cached_at: now,
        },
      });

      const customers = tx.objectStore('customers');
      const transactions = tx.objectStore('transactions');
      for (let i = 1; i <= count; i += 1) {
        customers.put({
          id: i,
          display_name: `Customer ${String(i).padStart(3, '0')}`,
          balance: 10,
          has_overdue: false,
          overdue_amount: 0,
          overdue_days: 0,
          created_at: now - (count - i) * 1000,
          updated_at: now - (count - i) * 1000,
        });
        transactions.put({
          id: i,
          type: i <= 80 ? 'sale' : 'expense',
          amount: 25,
          item_name: `Entry ${String(i).padStart(3, '0')}`,
          payment_type: 'cash',
          created_at: todayStart + 1000 + i * 1000,
          updated_at: todayStart + 1000 + i * 1000,
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, TOTAL);
}

test.describe('Unpaginated UI lists — progressive rendering', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem('gebya_lang', 'en');
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    // Let the app's Dexie create the v30 schema before seeding raw IDB.
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase('GebyaDB');
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => resolve();
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await seedLists(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    // Dismiss the first-run phone-recovery nudge if it appears.
    const closeNudge = page.getByRole('button', { name: 'Close' });
    if (await closeNudge.count()) await closeNudge.first().click();
  });

  test('CustomerList caps rows and loads more on demand without changing totals or search', async ({ page }) => {
    await page.locator('nav').getByRole('button', { name: 'Credit' }).click();

    const customerRows = page.locator('button').filter({ hasText: /Customer \d{3}/ });
    const loadMore = page.getByRole('button', { name: /^Load more/ });

    await expect(customerRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL}`);
    // Totals and chip counts cover all customers, not just the rendered page.
    await expect(page.getByText('120 customers · 0 overdue')).toBeVisible();
    await expect(page.getByText('Showing 50 of 120 customers')).toBeVisible();

    await loadMore.click();
    await expect(customerRows).toHaveCount(INITIAL + PAGE);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL - PAGE}`);

    await loadMore.click();
    await expect(customerRows).toHaveCount(TOTAL);
    await expect(loadMore).toHaveCount(0);

    // Searching resets the cap to the first page of matching customers.
    await page.getByPlaceholder('Search customer or note...').fill('Customer');
    await expect(customerRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL}`);

    // Returning to the original criteria must also start at page one, not
    // resurrect the 120-row page loaded before the search.
    await page.getByPlaceholder('Search customer or note...').fill('');
    await expect(customerRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL}`);
  });

  test('ReportView entries cap rows and load more on demand without changing filter counts', async ({ page }) => {
    await page.locator('nav').getByRole('button', { name: 'Report' }).click();

    const entryRows = page.getByText(/^Entry \d{3}$/);
    const loadMore = page.getByRole('button', { name: /^Load more/ });

    await expect(entryRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL}`);
    await expect(page.getByRole('button', { name: /All · 120/ })).toBeVisible();

    await loadMore.click();
    await expect(entryRows).toHaveCount(INITIAL + PAGE);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL - PAGE}`);

    await loadMore.click();
    await expect(entryRows).toHaveCount(TOTAL);
    await expect(loadMore).toHaveCount(0);

    // Changing the entry filter resets the cap to the first page of that filter.
    await expect(page.getByRole('button', { name: /Sales · 80/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Expenses · 40/ })).toBeVisible();
    await page.getByRole('button', { name: /Sales · 80/ }).click();
    await expect(entryRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText('Load more · 30');

    // Returning to All must start at page one, not restore the earlier 120-row page.
    await page.getByRole('button', { name: /All · 120/ }).click();
    await expect(entryRows).toHaveCount(INITIAL);
    await expect(loadMore).toHaveText(`Load more · ${TOTAL - INITIAL}`);
  });
});
