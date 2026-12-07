import { CUSTOMER_TRANSACTION_TYPES, isValidCustomerTransactionType } from './customerTransactionTypes.js';
import { normalizeEthiopianPhone } from './phoneNumber';

function normalizeOptionalText(value) {
  const text = String(value || '').trim();
  return text || null;
}

function normalizeTimestamp(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// Money is allocated in integer cents so a payment split across many credits
// sums back to the cent. Float subtraction (0.3 - 0.1) leaves
// 0.19999999999999998, and the error compounds across a ledger; cents cannot
// drift. Values cross the boundary as 2-dp numbers (toCents/fromCents).
function toCents(value) {
  return Math.round((Number(value) || 0) * 100);
}
function fromCents(cents) {
  return cents / 100;
}

export function normalizeCustomerDraft(payload = {}) {
  const displayName = String(payload.display_name || '').trim();
  if (!displayName) return null;

  const telegramUsername = normalizeOptionalText(payload.telegram_username);

  return {
    display_name: displayName,
    note: normalizeOptionalText(payload.note),
    phone_number: payload.phone_number ? normalizeEthiopianPhone(payload.phone_number) : null,
    telegram_username: telegramUsername,
    telegram_notify_enabled: Boolean(payload.telegram_notify_enabled && telegramUsername),
  };
}

export function normalizeCustomerTransactionDraft(payload = {}) {
  if (!isValidCustomerTransactionType(payload.type)) return null;

  const customerId = Number(payload.customer_id);
  const amount = Number(payload.amount);
  if (!Number.isFinite(customerId) || customerId <= 0) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;

  return {
    customer_id: customerId,
    type: payload.type,
    amount,
    item_note: normalizeOptionalText(payload.item_note),
    due_date: payload.type === CUSTOMER_TRANSACTION_TYPES.CREDIT_ADD
      ? normalizeTimestamp(payload.due_date)
      : null,
    payment_method: normalizeOptionalText(payload.payment_method) || 'cash',
    payment_provider: normalizeOptionalText(payload.payment_provider),
  };
}

/**
 * FIFO allocate a payment amount across open credit_add records (oldest first).
 * Returns { allocation, creditsToUpdate } where:
 *   allocation       — [{ credit_id, amount }] describing how the payment was distributed
 *   creditsToUpdate  — [{ id, paid_amount, status }] for each touched credit
 *
 * Open credits are those whose cumulative paid_amount is less than their amount.
 * Status values: 'paid' | 'partial' | 'open'.
 * Excess payment (payment > total open credit) is kept as overpayment and does NOT
 * appear in the allocation list.
 */
export function fifoAllocatePayment(paymentAmount, openCredits = []) {
  let remaining = toCents(paymentAmount);
  const allocation = [];
  const creditsToUpdate = [];

  for (const credit of openCredits) {
    const creditId = credit.id;
    const creditCents = toCents(credit.amount);
    const alreadyPaidCents = toCents(credit.paid_amount);
    const creditRemainingCents = creditCents - alreadyPaidCents;

    if (creditRemainingCents <= 0) continue;

    const usedCents = Math.min(remaining, creditRemainingCents);
    const newPaidCents = alreadyPaidCents + usedCents;
    const status = creditRemainingCents <= usedCents ? 'paid' : 'partial';

    creditsToUpdate.push({ id: creditId, paid_amount: fromCents(newPaidCents), status });
    allocation.push({ credit_id: creditId, amount: fromCents(usedCents) });
    remaining -= usedCents;
  }

  return { allocation, creditsToUpdate };
}

/**
 * Derive a settlement status string for a single credit_add based on its own
 * paid_amount + amount fields (no need to examine payment records).
 *
 * Returns:
 *   'paid'    — paid_amount >= amount (fully settled)
 *   'partial' — 0 < paid_amount < amount
 *   'open'    — otherwise (no allocation touch)
 */
export function getCreditAllocationStatus(credit) {
  const creditCents = toCents(credit.amount);
  const paidCents = toCents(credit.paid_amount);
  if (paidCents >= creditCents) return 'paid';
  if (paidCents > 0) return 'partial';
  return 'open';
}

/**
 * Count how many credits were settled by a given payment transaction,
 * using its `allocation` array.
 * Returns { settledCount, totalAllocatedAmount }.
 */
export function getPaymentSettlementCount(payment) {
  const allocation = Array.isArray(payment.allocation) ? payment.allocation : [];
  const totalAllocatedCents = allocation.reduce((s, a) => s + toCents(a.amount), 0);
  return { settledCount: allocation.length, totalAllocatedAmount: fromCents(totalAllocatedCents) };
}
