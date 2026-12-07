/**
 * @vitest-environment node
 *
 * M1 client money exactness. FIFO payment allocation must sum back to the cent
 * no matter how many credits it is split across. Float subtraction drifts
 * (0.3 - 0.1 = 0.19999999999999998), so the allocation total misses the
 * payment by a fraction of a cent and the error compounds over a ledger. The
 * allocator now works in integer cents, so these table-driven cases hold with
 * exact (===) equality.
 */
import { describe, it, expect } from 'vitest';
import {
  fifoAllocatePayment,
  getPaymentSettlementCount,
  getCreditAllocationStatus,
} from '../src/utils/customerLedgerMutations.js';

function sumCents(arr) {
  return arr.reduce((s, x) => s + Math.round(x * 100), 0);
}

describe('fifoAllocatePayment — exact to the cent (M1)', () => {
  // Each case: payment, open credits (amount / already paid), expected total
  // allocated, and the expected paid_amount per touched credit.
  const cases = [
    {
      name: '0.1 + 0.2 split of 0.3',
      payment: 0.3,
      credits: [{ id: 1, amount: 0.1, paid_amount: 0 }, { id: 2, amount: 0.2, paid_amount: 0 }],
      expectedAllocated: 0.3,
      expectedPaid: [0.1, 0.2],
    },
    {
      name: '0.1 + 0.2 + 0.3 split of 0.6',
      payment: 0.6,
      credits: [
        { id: 1, amount: 0.1, paid_amount: 0 },
        { id: 2, amount: 0.2, paid_amount: 0 },
        { id: 3, amount: 0.3, paid_amount: 0 },
      ],
      expectedAllocated: 0.6,
      expectedPaid: [0.1, 0.2, 0.3],
    },
    {
      name: 'partial payment 0.15 across 0.1 + 0.2',
      payment: 0.15,
      credits: [{ id: 1, amount: 0.1, paid_amount: 0 }, { id: 2, amount: 0.2, paid_amount: 0 }],
      expectedAllocated: 0.15,
      expectedPaid: [0.1, 0.05],
    },
    {
      name: '100 credits of 0.01 paid by 1.00',
      payment: 1.0,
      credits: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, amount: 0.01, paid_amount: 0 })),
      expectedAllocated: 1.0,
      expectedPaid: Array(100).fill(0.01),
    },
    {
      name: 'overpayment 1.0 across 0.1 + 0.2 (0.7 kept out)',
      payment: 1.0,
      credits: [{ id: 1, amount: 0.1, paid_amount: 0 }, { id: 2, amount: 0.2, paid_amount: 0 }],
      expectedAllocated: 0.3,
      expectedPaid: [0.1, 0.2],
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const { allocation, creditsToUpdate } = fifoAllocatePayment(c.payment, c.credits);

      // The allocation sums to the expected amount in cents (no float drift).
      expect(sumCents(allocation.map((a) => a.amount))).toBe(Math.round(c.expectedAllocated * 100));
      // getPaymentSettlementCount sums in cents too and agrees, exactly. This
      // is the assertion that fails with float allocation (0.29999999999999993).
      expect(getPaymentSettlementCount({ allocation }).totalAllocatedAmount).toBe(c.expectedAllocated);
      // Each touched credit's new paid_amount is exact (float leaves
      // 0.19999999999999998 where 0.2 is expected).
      expect(creditsToUpdate.map((u) => u.paid_amount)).toEqual(c.expectedPaid);
      // The allocated cents never exceed the payment.
      expect(sumCents(allocation.map((a) => a.amount))).toBeLessThanOrEqual(
        Math.round(c.payment * 100),
      );
    });
  }

  it('leaves no residual when a payment exactly settles the open credits', () => {
    const credits = [
      { id: 1, amount: 0.1, paid_amount: 0 },
      { id: 2, amount: 0.2, paid_amount: 0 },
    ];
    const { allocation, creditsToUpdate } = fifoAllocatePayment(0.3, credits);
    // Total paid, in cents, equals the payment exactly.
    expect(sumCents(creditsToUpdate.map((u) => u.paid_amount))).toBe(30);
    // Both credits are fully settled (float leaves the second 'partial').
    expect(creditsToUpdate.every((u) => u.status === 'paid')).toBe(true);
    expect(allocation).toHaveLength(2);
  });
});

describe('getCreditAllocationStatus — exact thresholds (M1)', () => {
  it('classifies open / partial / paid without float error', () => {
    expect(getCreditAllocationStatus({ amount: 0.3, paid_amount: 0 })).toBe('open');
    expect(getCreditAllocationStatus({ amount: 0.3, paid_amount: 0.1 })).toBe('partial');
    expect(getCreditAllocationStatus({ amount: 0.3, paid_amount: 0.1 + 0.2 })).toBe('paid');
  });
});