/**
 * Customer financial ledger, FIFO debt aging, and balance reconciliation utilities.
 * Combines paid sales, credit invoices, counter deposits, debt repayments, return credits,
 * and audited adjustments into a single chronological customer statement and discrepancy auditor.
 */
import {
  Customer,
  CustomerBalanceAdjustment,
  CustomerDebtRepayment,
  RefundRecord,
  SaleTransaction,
} from '../types';

import { getCurrencySymbol } from './currency';
/** Aging bucket classification and UI badge metadata for a customer's unpaid debt balance. */
export interface DebtAgingInfo {
  category: 'Current' | '31-60 Days' | '61-90 Days' | '90+ Days';
  days: number;
  label: string;
  badgeClass: string;
  dotColor: string;
  riskLevel: 'Normal' | 'Overdue' | 'Delinquent' | 'High Risk';
  earliestUnpaidDate?: string;
  earliestUnpaidTxnId?: string;
}

/** Standardized product line item displayed inside expandable ledger statement rows. */
export interface UnifiedLedgerLineItem {
  item_name: string;
  quantity_sold: number;
  unit: string;
  unit_price: number;
  total_amount: number;
}

/** Single chronological row in a customer's unified Statement of Account with running debt balance. */
export interface UnifiedCustomerLedgerEntry {
  id: string;
  date_time: string;
  raw_date_time?: string;
  timestamp: number;
  type:
    | 'OPENING_BALANCE'
    | 'PAID_SALE'
    | 'CREDIT_INVOICE'
    | 'DOWN_PAYMENT'
    | 'DEBT_REPAYMENT'
    | 'RETURN_CREDIT'
    | 'SALE_REFUND'
    | 'BALANCE_ADJUSTMENT';
  ref_number: string;
  description: string;
  channel: string;
  channel_details?: string;
  staff_name?: string;
  debit: number;
  credit: number;
  running_balance: number;
  items?: UnifiedLedgerLineItem[];
  subtotal?: number;
  discount_applied?: number;
  discount_reason?: string;
  amount_billed?: number;
  amount_paid?: number;
  refund_amount?: number;
  is_credit_related?: boolean;
  is_legacy_return?: boolean;
  sale_raw?: SaleTransaction;
  repayment_raw?: CustomerDebtRepayment;
  refund_raw?: RefundRecord;
  adjustment_raw?: CustomerBalanceAdjustment;
}

/** Diagnostic finding identifying an unexplained jump between expected and stored customer balances. */
export interface BalanceJumpFinding {
  id: string;
  fromDate: string;
  toDate: string;
  expectedBalance: number;
  recordedBalance: number;
  delta: number; // recorded - expected (+ means stored balance jumped UP unexpectedly; - means dropped)
  suspectReceipt?: {
    repayment_id: string;
    date_time: string;
    amount_paid: number;
    payment_method: string;
    channel_details: string;
    previous_balance: number;
    remaining_balance: number;
  };
  explanation: string;
}

/** Complete reconciliation audit comparing a customer's stored balance against their reconstructed ledger. */
export interface CustomerReconciliationAudit {
  customer: Customer;
  storedBalance: number;
  ledgerBalance: number;
  gap: number; // storedBalance - ledgerBalance
  hasDiscrepancy: boolean;
  legacyCreditReturnsCount: number;
  legacyCreditReturnsTotal: number;
  jumps: BalanceJumpFinding[];
  repaymentChainCount: number;
  adjustmentsCount: number;
}

/**
 * Parses ISO, local slash-formatted, or human-readable POS timestamps into Unix milliseconds.
 * Returns 0 if the input is empty or cannot be parsed.
 */
export const parseLedgerTimestamp = (rawDate?: string | null): number => {
  if (!rawDate || typeof rawDate !== 'string') return 0;
  const trimmed = rawDate.trim();
  if (!trimmed) return 0;

  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?(?:\s*(AM|PM))?)?/i
  );
  if (isoMatch) {
    // Pure date without time (YYYY-MM-DD): parse as local midnight to avoid UTC off-by-one shifts
    if (!isoMatch[4]) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10);
      const d = parseInt(isoMatch[3], 10);
      return new Date(y, m - 1, d, 0, 0, 0).getTime() || 0;
    }
    const nativeParsed = Date.parse(trimmed);
    if (!isNaN(nativeParsed)) return nativeParsed;
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    let h = parseInt(isoMatch[4], 10);
    const min = isoMatch[5] ? parseInt(isoMatch[5], 10) : 0;
    const sec = isoMatch[6] ? parseInt(isoMatch[6], 10) : 0;
    const ampm = isoMatch[7]?.toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return new Date(y, m - 1, d, h, min, sec).getTime() || 0;
  }

  const slashMatch = trimmed.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i
  );
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const y = parseInt(slashMatch[3], 10);
    const m = p1 > 12 ? p2 : p1;
    const d = p1 > 12 ? p1 : p2;
    let h = slashMatch[4] ? parseInt(slashMatch[4], 10) : 0;
    const min = slashMatch[5] ? parseInt(slashMatch[5], 10) : 0;
    const sec = slashMatch[6] ? parseInt(slashMatch[6], 10) : 0;
    const ampm = slashMatch[7]?.toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return new Date(y, m - 1, d, h, min, sec).getTime() || 0;
  }

  const parsed = Date.parse(trimmed);
  return isNaN(parsed) ? 0 : parsed;
};

/**
 * Formats any POS timestamp (US locale, UK locale, SQLite local string, or UTC ISO Z)
 * into clean, consistent local Nigerian time (e.g. "09 Oct 2026, 07:06 PM").
 */
export const formatLedgerDateTime = (rawDate?: string | null): string => {
  if (!rawDate || typeof rawDate !== 'string') return '';
  const trimmed = rawDate.trim();
  if (!trimmed) return '';

  // Pure YYYY-MM-DD date string without time
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(trimmed)) {
    const ms = parseLedgerTimestamp(trimmed);
    if (ms > 0) {
      return new Date(ms).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
    return trimmed;
  }

  const ms = parseLedgerTimestamp(trimmed);
  if (ms <= 0) return trimmed;

  const d = new Date(ms);
  const datePart = d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = d
    .toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    })
    .toUpperCase();
  return `${datePart}, ${timePart}`;
};

// Extract normalized line items from a multi-item or legacy single-item sale transaction
const extractSaleLineItems = (sale: SaleTransaction): UnifiedLedgerLineItem[] => {
  if (Array.isArray(sale.items) && sale.items.length > 0) {
    return sale.items.map(it => {
      const qty = Number(it.quantity_sold) || 0;
      const unitPrice = Number(it.unit_price) || 0;
      const lineTotal = Number(it.total_amount) || Math.round(qty * unitPrice * 100) / 100;
      return {
        item_name: it.item_name || 'Item',
        quantity_sold: qty,
        unit: String(it.unit || 'PCS'),
        unit_price: unitPrice,
        total_amount: lineTotal,
      };
    });
  }
  if (sale.item_name) {
    const qty = Number(sale.quantity_sold) || 1;
    const total = Number(sale.final_amount) || Number(sale.total_amount) || 0;
    const unitPrice = Number(sale.unit_price) || (qty > 0 ? Math.round((total / qty) * 100) / 100 : total);
    return [
      {
        item_name: sale.item_name,
        quantity_sold: qty,
        unit: 'PCS',
        unit_price: unitPrice,
        total_amount: total,
      },
    ];
  }
  return [];
};

// Extract normalized returned line items from a multi-item or legacy single-item refund record
const extractRefundLineItems = (ref: RefundRecord): UnifiedLedgerLineItem[] => {
  if (Array.isArray(ref.items) && ref.items.length > 0) {
    return ref.items.map(it => {
      const qty = Number(it.quantity_refunded) || 0;
      const unitPrice = Number(it.unit_price) || 0;
      const lineTotal = Number(it.refund_amount) || Math.round(qty * unitPrice * 100) / 100;
      return {
        item_name: it.item_name || 'Returned Item',
        quantity_sold: qty,
        unit: String(it.unit || 'PCS'),
        unit_price: unitPrice,
        total_amount: lineTotal,
      };
    });
  }
  if (ref.item_name) {
    const qty = Number(ref.quantity_refunded) || 1;
    const total = Number(ref.refund_amount) || 0;
    return [
      {
        item_name: ref.item_name,
        quantity_sold: qty,
        unit: 'PCS',
        unit_price: qty > 0 ? Math.round((total / qty) * 100) / 100 : total,
        total_amount: total,
      },
    ];
  }
  return [];
};

// Format a human-readable settlement description (splits, POS terminal, bank details, or cash change) for a paid sale
const formatPaidSaleChannel = (s: SaleTransaction): string => {
  if (s.payment_method === 'Split Payment' && Array.isArray(s.payment_splits) && s.payment_splits.length > 0) {
    return `Split: ${s.payment_splits.map(sp => `${sp.method} ${getCurrencySymbol()}${(Number(sp.amount) || 0).toLocaleString()}`).join(' + ')}`;
  }
  if (s.payment_method === 'POS' || s.payment_method === 'Debit/Credit Card') {
    let details = s.pos_terminal_name ? `POS: ${s.pos_terminal_name}` : 'POS Terminal';
    if (s.payment_reference) details += ` (RRN: ${s.payment_reference})`;
    return details;
  }
  if (s.payment_method === 'Bank Transfer') {
    let details = s.bank_name ? `Bank: ${s.bank_name}` : 'Bank Transfer';
    if (s.bank_account_number) details += ` (${s.bank_account_number})`;
    if (s.payment_reference) details += ` (Ref: ${s.payment_reference})`;
    return details;
  }
  if (s.payment_method === 'Cash') {
    const tendered = Number(s.amount_paid) || 0;
    const finalAmt = Number(s.final_amount) || 0;
    const change = Number(s.change_due) || Math.max(0, tendered - finalAmt);
    if (tendered > finalAmt && change > 0) {
      return `Cash Drawer (Tendered ${getCurrencySymbol()}${tendered.toLocaleString()}, Change ${getCurrencySymbol()}${change.toLocaleString()})`;
    }
    return 'Cash Drawer (Paid in Full)';
  }
  return `${s.payment_method || 'Paid in Full'}${s.payment_reference ? ` (Ref: ${s.payment_reference})` : ''}`;
};

// Format the payment destination description for a customer debt repayment receipt
const formatRepaymentChannel = (r: CustomerDebtRepayment): string => {
  if (r.payment_method === 'POS') {
    let details = r.pos_terminal_name ? `POS: ${r.pos_terminal_name}` : 'POS Terminal';
    if (r.reference_number) details += ` (RRN: ${r.reference_number})`;
    return details;
  }
  if (r.payment_method === 'Bank Transfer') {
    let details = r.bank_name ? `Bank: ${r.bank_name}` : 'Bank Transfer';
    if (r.bank_account_number) details += ` (${r.bank_account_number})`;
    if (r.reference_number) details += ` (Ref: ${r.reference_number})`;
    return details;
  }
  return 'Cash Drawer';
};

/**
 * Maps a ledger entry type to its display label and Tailwind badge classes for Statement of Account UI.
 */
export const getLedgerEntryTypeMeta = (
  type: UnifiedCustomerLedgerEntry['type']
): { label: string; badgeClass: string } => {
  switch (type) {
    case 'PAID_SALE':
      return { label: 'Paid Sale', badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    case 'CREDIT_INVOICE':
      return { label: 'Credit Sale', badgeClass: 'bg-blue-100 text-blue-800 border border-blue-200' };
    case 'DOWN_PAYMENT':
      return { label: 'Deposit', badgeClass: 'bg-purple-100 text-purple-800 border border-purple-200' };
    case 'DEBT_REPAYMENT':
      return { label: 'Repayment', badgeClass: 'bg-teal-100 text-teal-800 border border-teal-200' };
    case 'RETURN_CREDIT':
      return { label: 'Return Credit', badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200' };
    case 'SALE_REFUND':
      return { label: 'Refund', badgeClass: 'bg-rose-100 text-rose-800 border border-rose-200' };
    case 'BALANCE_ADJUSTMENT':
      return { label: 'Adjustment', badgeClass: 'bg-indigo-100 text-indigo-800 border border-indigo-200' };
    case 'OPENING_BALANCE':
    default:
      return { label: 'Opening', badgeClass: 'bg-slate-200 text-slate-800 border border-slate-300' };
  }
};

/**
 * Computes accurate FIFO debt aging aligned with the customer's actual stored balance.
 * Walks newest-to-oldest credit sales until the current outstanding balance is covered,
 * identifying the exact oldest unsettled invoice (immune to historical return/repayment drift).
 */
export const getCustomerDebtAging = (
  customer: Customer,
  allSales: SaleTransaction[],
  _allRepayments: CustomerDebtRepayment[] = []
): DebtAgingInfo | null => {
  const balance = Number(customer.balance) || 0;
  if (balance <= 0) return null;

  const creditSalesDesc = allSales
    .filter(
      s =>
        s.customer_id === customer.customer_id &&
        (s.payment_method === 'Credit / Pay Later' || Number(s.credit_amount || 0) > 0)
    )
    .sort((a, b) => parseLedgerTimestamp(b.date_time) - parseLedgerTimestamp(a.date_time));

  let remainingToCover = balance;
  let earliestUnpaidDate: string | undefined;
  let earliestUnpaidTxnId: string | undefined;

  for (const sale of creditSalesDesc) {
    const netDebtIncurred = Math.max(0, (Number(sale.final_amount) || 0) - (Number(sale.deposit_amount) || 0));
    if (netDebtIncurred <= 0) continue;

    earliestUnpaidDate = sale.date_time;
    earliestUnpaidTxnId = sale.transaction_id;
    remainingToCover -= netDebtIncurred;

    if (remainingToCover <= 0.01) {
      break;
    }
  }

  let diffDays = 0;
  if (earliestUnpaidDate) {
    const invoiceTime = parseLedgerTimestamp(earliestUnpaidDate);
    if (invoiceTime > 0) {
      diffDays = Math.max(0, Math.floor((Date.now() - invoiceTime) / (1000 * 60 * 60 * 24)));
    }
  } else if (customer.last_purchase_date) {
    const lastTime = parseLedgerTimestamp(customer.last_purchase_date);
    if (lastTime > 0) {
      diffDays = Math.max(0, Math.floor((Date.now() - lastTime) / (1000 * 60 * 60 * 24)));
    }
  }

  const formattedUnpaidDate = earliestUnpaidDate ? formatLedgerDateTime(earliestUnpaidDate) : undefined;

  if (diffDays > 90) {
    return {
      category: '90+ Days',
      days: diffDays,
      label: `${diffDays}d Overdue (90d+)`,
      badgeClass: 'bg-rose-100 text-rose-800 border-rose-300 font-extrabold',
      dotColor: 'bg-rose-600 animate-pulse',
      riskLevel: 'High Risk',
      earliestUnpaidDate: formattedUnpaidDate,
      earliestUnpaidTxnId,
    };
  } else if (diffDays > 60) {
    return {
      category: '61-90 Days',
      days: diffDays,
      label: `${diffDays}d Delinquent (61-90d)`,
      badgeClass: 'bg-orange-100 text-orange-800 border-orange-300',
      dotColor: 'bg-orange-500',
      riskLevel: 'Delinquent',
      earliestUnpaidDate: formattedUnpaidDate,
      earliestUnpaidTxnId,
    };
  } else if (diffDays > 30) {
    return {
      category: '31-60 Days',
      days: diffDays,
      label: `${diffDays}d Overdue (31-60d)`,
      badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
      dotColor: 'bg-amber-500',
      riskLevel: 'Overdue',
      earliestUnpaidDate: formattedUnpaidDate,
      earliestUnpaidTxnId,
    };
  } else {
    return {
      category: 'Current',
      days: diffDays,
      label: `${diffDays}d (Current <30d)`,
      badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
      dotColor: 'bg-blue-600',
      riskLevel: 'Normal',
      earliestUnpaidDate: formattedUnpaidDate,
      earliestUnpaidTxnId,
    };
  }
};

/**
 * Builds a complete chronological financial ledger for a customer by merging sales,
 * counter deposits, debt repayments, return credits/refunds, audited balance adjustments,
 * and legacy opening balances, then computing the running debt balance on every row.
 */
export const buildCustomerUnifiedLedger = (
  customer: Customer,
  allSales: SaleTransaction[],
  allRepayments: CustomerDebtRepayment[],
  allRefunds: RefundRecord[] = [],
  options?: { creditOnly?: boolean; staffNameMap?: Map<string, string> }
): UnifiedCustomerLedgerEntry[] => {
  const creditOnly = Boolean(options?.creditOnly);
  const resolveStaff = (id?: string) => (id && options?.staffNameMap?.get(id)) || id || '';

  const customerAllSales = allSales.filter(s => s.customer_id === customer.customer_id);
  const isCreditSaleFn = (s: SaleTransaction) =>
    s.payment_method === 'Credit / Pay Later' || Number(s.credit_amount || 0) > 0;

  const repayments = allRepayments.filter(r => r.customer_id === customer.customer_id);

  // Build lookup of explicitly recorded v3.1.1+ credit-return reversals from customer.credit_history
  const creditHistoryReturnMap = new Map<string, number>();
  if (Array.isArray(customer.credit_history)) {
    customer.credit_history.forEach((ch: any) => {
      if (ch && ch.type === 'RETURN_CREDIT' && ch.refund_id) {
        creditHistoryReturnMap.set(String(ch.refund_id), Number(ch.credit_reversed) || 0);
      }
    });
  }

  interface RawEvent extends Omit<UnifiedCustomerLedgerEntry, 'running_balance'> {
    requested_return_credit?: number;
  }

  const events: RawEvent[] = [];

  customerAllSales.forEach(s => {
    const isCredit = isCreditSaleFn(s);
    if (creditOnly && !isCredit) return;

    const rawDt = s.date_time || (s as any).timestamp || '';
    const baseTime = parseLedgerTimestamp(rawDt);
    const displayDt = formatLedgerDateTime(rawDt);
    const items = extractSaleLineItems(s);
    const itemCount = items.length || 1;
    const finalAmt = Number(s.final_amount) || 0;
    const subAmt = Number(s.total_amount) || finalAmt;
    const discAmt = Number(s.discount_applied) || 0;
    const staffLabel = resolveStaff(s.staff_id);

    if (isCredit) {
      events.push({
        id: `INV-${s.transaction_id}`,
        date_time: displayDt,
        raw_date_time: rawDt,
        timestamp: baseTime,
        type: 'CREDIT_INVOICE',
        ref_number: s.transaction_id,
        description: `Credit Sale (${itemCount} item${itemCount === 1 ? '' : 's'})`,
        channel: 'Credit / Pay Later',
        channel_details: `Agreed Due: ${s.payment_due_date || 'Prompt'}${Number(s.deposit_amount) > 0 ? ` • Deposit ${getCurrencySymbol()}${Number(s.deposit_amount).toLocaleString()} paid` : ` • ${getCurrencySymbol()}0 deposit`}`,
        staff_name: staffLabel,
        debit: finalAmt,
        credit: 0,
        items,
        subtotal: subAmt,
        discount_applied: discAmt,
        discount_reason: s.discount_reason,
        amount_billed: finalAmt,
        amount_paid: Number(s.deposit_amount) || 0,
        is_credit_related: true,
        sale_raw: s,
      });

      const depAmt = Number(s.deposit_amount) || 0;
      if (depAmt > 0) {
        let channelDetails = 'Cash Drawer';
        if (s.deposit_payment_method === 'POS') {
          channelDetails = s.pos_terminal_name ? `POS: ${s.pos_terminal_name}` : 'POS Terminal';
          if (s.payment_reference) channelDetails += ` (RRN: ${s.payment_reference})`;
        } else if (s.deposit_payment_method === 'Bank Transfer') {
          channelDetails = s.bank_name ? `Bank: ${s.bank_name}` : 'Bank Transfer';
          if (s.bank_account_number) channelDetails += ` (${s.bank_account_number})`;
          if (s.payment_reference) channelDetails += ` (Ref: ${s.payment_reference})`;
        }

        events.push({
          id: `DEP-${s.transaction_id}`,
          date_time: displayDt,
          raw_date_time: rawDt,
          timestamp: baseTime + 1,
          type: 'DOWN_PAYMENT',
          ref_number: s.payment_reference || `DEP-${s.transaction_id}`,
          description: `Counter Down Payment on ${s.transaction_id}`,
          channel: String(s.deposit_payment_method || 'Cash'),
          channel_details: channelDetails,
          staff_name: staffLabel,
          debit: 0,
          credit: depAmt,
          amount_billed: 0,
          amount_paid: depAmt,
          is_credit_related: true,
          sale_raw: s,
        });
      }
    } else {
      events.push({
        id: `SALE-${s.transaction_id}`,
        date_time: displayDt,
        raw_date_time: rawDt,
        timestamp: baseTime,
        type: 'PAID_SALE',
        ref_number: s.transaction_id,
        description: `${s.payment_method} Sale (${itemCount} item${itemCount === 1 ? '' : 's'})`,
        channel: s.payment_method,
        channel_details: formatPaidSaleChannel(s),
        staff_name: staffLabel,
        debit: finalAmt,
        credit: finalAmt,
        items,
        subtotal: subAmt,
        discount_applied: discAmt,
        discount_reason: s.discount_reason,
        amount_billed: finalAmt,
        amount_paid: finalAmt,
        is_credit_related: false,
        sale_raw: s,
      });
    }
  });

  repayments.forEach(r => {
    const rawDt = r.date_time || '';
    const repTime = parseLedgerTimestamp(rawDt);
    const paid = Number(r.amount_paid) || 0;

    events.push({
      id: `REP-${r.repayment_id}`,
      date_time: formatLedgerDateTime(rawDt),
      raw_date_time: rawDt,
      timestamp: repTime,
      type: 'DEBT_REPAYMENT',
      ref_number: r.reference_number || r.repayment_id,
      description: `Debt Settlement Receipt ${r.repayment_id}${r.notes ? ` (${r.notes})` : ''}`,
      channel: r.payment_method,
      channel_details: formatRepaymentChannel(r),
      staff_name: r.staff_name || resolveStaff(r.staff_id),
      debit: 0,
      credit: paid,
      amount_billed: 0,
      amount_paid: paid,
      is_credit_related: true,
      repayment_raw: r,
    });
  });

  // Refunds & Credit Sale Return Reversals (Choice A + pre-v3.1.1 legacy protection)
  const customerSaleMap = new Map(customerAllSales.map(s => [s.transaction_id, s]));
  const customerRefunds = allRefunds.filter(
    r => r.customer_id === customer.customer_id || customerSaleMap.has(r.original_transaction_id)
  );

  customerRefunds.forEach(ref => {
    const rawDt = ref.date_time || (ref as any).timestamp || '';
    const refTime = parseLedgerTimestamp(rawDt);
    const displayDt = formatLedgerDateTime(rawDt);
    const origSale = customerSaleMap.get(ref.original_transaction_id);
    const isOrigCredit = Boolean(origSale && isCreditSaleFn(origSale));
    const refItems = extractRefundLineItems(ref);
    const refundAmt = Number(ref.refund_amount) || 0;
    if (refundAmt <= 0) return;

    const hasExplicitCreditField =
      ref.credit_reversed_amount !== undefined && ref.credit_reversed_amount !== null;
    const hasCreditHistoryEntry = creditHistoryReturnMap.has(ref.refund_id);

    let recordedCreditReversed: number | null = null;
    if (hasExplicitCreditField) {
      recordedCreditReversed = Number(ref.credit_reversed_amount) || 0;
    } else if (hasCreditHistoryEntry) {
      recordedCreditReversed = creditHistoryReturnMap.get(ref.refund_id) || 0;
    }

    if (recordedCreditReversed !== null && recordedCreditReversed > 0) {
      // Verified v3.1.1+ / v3.6.1 credit return reversal (capped dynamically at positive running balance under Choice A)
      events.push({
        id: `RET-${ref.refund_id}`,
        date_time: displayDt,
        raw_date_time: rawDt,
        timestamp: refTime,
        type: 'RETURN_CREDIT',
        ref_number: ref.refund_id,
        description: `Goods Returned Credit (${ref.original_transaction_id}): ${ref.reason || 'Return'}`,
        channel: 'Credit Return Reversal',
        channel_details: `Restocked: ${ref.item_name} • Netted off customer debt`,
        staff_name: resolveStaff(ref.authorized_by || ref.staff_id),
        debit: 0,
        credit: recordedCreditReversed,
        requested_return_credit: recordedCreditReversed,
        items: refItems,
        refund_amount: refundAmt,
        is_credit_related: true,
        refund_raw: ref,
      });
    } else if (!creditOnly) {
      // Either:
      // (a) Cash/Bank/POS sale refund,
      // (b) Return on an already-paid credit sale (recordedCreditReversed === 0, Choice A direct refund), OR
      // (c) Pre-v3.1.1 legacy credit return that never auto-deducted customer.balance
      const isLegacyPreFixCreditReturn = isOrigCredit && recordedCreditReversed === null;
      const isPaidOffCreditReturn = isOrigCredit && recordedCreditReversed === 0;
      const targetChannel =
        ref.payment_method === 'Cash'
          ? 'Cash Drawer Float'
          : ref.pos_terminal_name || ref.bank_name || ref.payment_method || 'Settlement Account';

      events.push({
        id: `REF-${ref.refund_id}`,
        date_time: displayDt,
        raw_date_time: rawDt,
        timestamp: refTime,
        type: 'SALE_REFUND',
        ref_number: ref.refund_id,
        description: `Goods Returned / Refund (${ref.original_transaction_id}): ${ref.reason || 'Return'}`,
        channel: isLegacyPreFixCreditReturn
          ? 'Direct / Pre-v3.1.1 Return'
          : isPaidOffCreditReturn
            ? 'Direct Refund (Bill Paid)'
            : ref.payment_method || 'Refund',
        channel_details: isLegacyPreFixCreditReturn
          ? `Restocked: ${ref.item_name} • Pre-v3.1.1 return (did not auto-deduct debt)`
          : isPaidOffCreditReturn
            ? `Restocked: ${ref.item_name} • Debt was ${getCurrencySymbol()}0 — Cash/Direct refund`
            : `Refunded via ${targetChannel} • Stock restored`,
        staff_name: resolveStaff(ref.authorized_by || ref.staff_id),
        debit: 0,
        credit: 0,
        items: refItems,
        refund_amount: refundAmt,
        is_credit_related: false,
        is_legacy_return: isLegacyPreFixCreditReturn,
        refund_raw: ref,
      });
    }
  });

  // Audited Manager/Admin Balance Adjustments
  if (Array.isArray(customer.balance_adjustments)) {
    customer.balance_adjustments.forEach(adj => {
      const rawDt = adj.date_time || '';
      const adjTime = parseLedgerTimestamp(rawDt);
      const displayDt = formatLedgerDateTime(rawDt);
      const amt = Math.max(0, Number(adj.amount) || 0);

      if (adj.mode === 'DEBIT_ADJUSTMENT' && amt > 0) {
        events.push({
          id: `ADJ-${adj.adjustment_id}`,
          date_time: displayDt,
          raw_date_time: rawDt,
          timestamp: adjTime,
          type: 'BALANCE_ADJUSTMENT',
          ref_number: adj.adjustment_id,
          description: `Audited Balance Reconciliation (+Debit): ${adj.reason}`,
          channel: 'Audited Reconciliation',
          channel_details: `Authorized by ${adj.authorized_by || adj.staff_name}`,
          staff_name: adj.authorized_by || adj.staff_name,
          debit: amt,
          credit: 0,
          amount_billed: amt,
          amount_paid: 0,
          is_credit_related: true,
          adjustment_raw: adj,
        });
      } else if (adj.mode === 'CREDIT_ADJUSTMENT' && amt > 0) {
        events.push({
          id: `ADJ-${adj.adjustment_id}`,
          date_time: displayDt,
          raw_date_time: rawDt,
          timestamp: adjTime,
          type: 'BALANCE_ADJUSTMENT',
          ref_number: adj.adjustment_id,
          description: `Audited Balance Reconciliation (-Credit): ${adj.reason}`,
          channel: 'Audited Reconciliation',
          channel_details: `Authorized by ${adj.authorized_by || adj.staff_name}`,
          staff_name: adj.authorized_by || adj.staff_name,
          debit: 0,
          credit: amt,
          amount_billed: 0,
          amount_paid: amt,
          is_credit_related: true,
          adjustment_raw: adj,
        });
      } else if (adj.mode === 'SYNC_TO_LEDGER' && !creditOnly) {
        events.push({
          id: `ADJ-${adj.adjustment_id}`,
          date_time: displayDt,
          raw_date_time: rawDt,
          timestamp: adjTime,
          type: 'BALANCE_ADJUSTMENT',
          ref_number: adj.adjustment_id,
          description: `Balance Synced to Receipts (${getCurrencySymbol()}${(Number(adj.previous_balance) || 0).toLocaleString()} → ${getCurrencySymbol()}${(Number(adj.new_balance) || 0).toLocaleString()}): ${adj.reason}`,
          channel: 'Audited Sync',
          channel_details: `Authorized by ${adj.authorized_by || adj.staff_name} • Ledger unchanged`,
          staff_name: adj.authorized_by || adj.staff_name,
          debit: 0,
          credit: 0,
          is_credit_related: true,
          adjustment_raw: adj,
        });
      }
    });
  }

  // Migrated / legacy opening debt balance when no credit events exist yet
  const currentCustomerBalance = Number(customer.balance) || 0;
  const hasCreditEvents = events.some(e => e.is_credit_related);
  if (currentCustomerBalance > 0 && !hasCreditEvents) {
    events.push({
      id: `INIT-${customer.customer_id}`,
      date_time: formatLedgerDateTime(customer.registration_date) || 'Initial',
      raw_date_time: customer.registration_date || 'Initial',
      timestamp: 0,
      type: 'OPENING_BALANCE',
      ref_number: 'OPENING-BAL',
      description: 'Opening / Historical Debt Balance',
      channel: 'System Migration',
      channel_details: 'Migrated Account Balance',
      staff_name: 'System Admin',
      debit: currentCustomerBalance,
      credit: 0,
      amount_billed: currentCustomerBalance,
      amount_paid: 0,
      is_credit_related: true,
    });
  }

  // Sort chronologically ascending
  events.sort((a, b) => a.timestamp - b.timestamp);

  // Compute running debt balance with Choice A guard (returns never push credit debt negative)
  let running = 0;
  const ledger: UnifiedCustomerLedgerEntry[] = [];

  for (const rawEntry of events) {
    const entry: UnifiedCustomerLedgerEntry = { ...rawEntry, running_balance: running };

    if (entry.type === 'RETURN_CREDIT') {
      const requestedCredit = Number(rawEntry.requested_return_credit ?? entry.credit) || 0;
      const appliedCredit = Math.round(Math.min(Math.max(0, running), requestedCredit) * 100) / 100;
      const totalRefAmt = Number(entry.refund_amount) || requestedCredit;
      const cashRemainder = Math.max(0, Math.round((totalRefAmt - appliedCredit) * 100) / 100);

      if (appliedCredit <= 0) {
        // Under Choice A: debt was already ₦0, so treat as direct cash refund with ₦0 debt credit
        if (creditOnly) continue;
        entry.type = 'SALE_REFUND';
        entry.credit = 0;
        entry.channel = 'Direct Refund (Bill Paid)';
        entry.channel_details = `Restocked: ${entry.refund_raw?.item_name || 'Returned goods'} • Debt was ${getCurrencySymbol()}0 — Cash/Direct refund`;
      } else {
        entry.credit = appliedCredit;
        if (cashRemainder > 0) {
          entry.channel_details = `${entry.channel_details || ''} • ${getCurrencySymbol()}${appliedCredit.toLocaleString()} debt reversed, ${getCurrencySymbol()}${cashRemainder.toLocaleString()} direct refund`;
        }
      }
    }

    running = Math.round((running + (entry.debit - entry.credit)) * 100) / 100;
    entry.running_balance = running;
    ledger.push(entry);
  }

  return ledger;
};

/**
 * Audits a customer's stored balance against their full Unified Financial Ledger
 * and inspects every PAY-DEBT-* receipt's (previous_balance -> remaining_balance) chain
 * to pinpoint the exact date, receipt, and naira jump of any historical discrepancy.
 */
export const analyzeCustomerReconciliation = (
  customer: Customer,
  allSales: SaleTransaction[],
  allRepayments: CustomerDebtRepayment[],
  allRefunds: RefundRecord[] = [],
  staffNameMap?: Map<string, string>
): CustomerReconciliationAudit => {
  const fullLedger = buildCustomerUnifiedLedger(customer, allSales, allRepayments, allRefunds, {
    creditOnly: false,
    staffNameMap,
  });

  const storedBalance = Math.round((Number(customer.balance) || 0) * 100) / 100;
  const ledgerBalance =
    fullLedger.length > 0 ? Math.round((fullLedger[fullLedger.length - 1].running_balance || 0) * 100) / 100 : 0;
  const gap = Math.round((storedBalance - ledgerBalance) * 100) / 100;
  const hasDiscrepancy = Math.abs(gap) >= 1;

  const legacyReturns = fullLedger.filter(e => e.is_legacy_return);
  const legacyCreditReturnsCount = legacyReturns.length;
  const legacyCreditReturnsTotal = Math.round(
    legacyReturns.reduce((sum, e) => sum + (Number(e.refund_amount) || 0), 0) * 100
  ) / 100;

  // Inspect PAY-DEBT-* repayment chain to detect exact timestamp & receipt where stored balance jumped
  const jumps: BalanceJumpFinding[] = [];
  const custRepayments = allRepayments
    .filter(r => r.customer_id === customer.customer_id)
    .sort((a, b) => parseLedgerTimestamp(a.date_time) - parseLedgerTimestamp(b.date_time));

  // Build non-repayment debt-affecting events from the reconciled ledger
  const debtDeltaEvents = fullLedger.filter(
    e =>
      e.type === 'CREDIT_INVOICE' ||
      e.type === 'DOWN_PAYMENT' ||
      e.type === 'RETURN_CREDIT' ||
      e.type === 'BALANCE_ADJUSTMENT'
  );

  const sumDebtEventsInWindow = (afterMs: number, upToMs: number) =>
    Math.round(
      debtDeltaEvents
        .filter(e => e.timestamp > afterMs && e.timestamp <= upToMs)
        .reduce((sum, e) => sum + (e.debit - e.credit), 0) * 100
    ) / 100;

  if (custRepayments.length > 0) {
    // 1. Check before first repayment
    const firstRep = custRepayments[0];
    const firstTs = parseLedgerTimestamp(firstRep.date_time);
    const firstHasPrev = firstRep.previous_balance !== undefined && firstRep.previous_balance !== null;
    if (firstHasPrev) {
      const expectedFirstPrev = sumDebtEventsInWindow(-Infinity, firstTs);
      const recordedFirstPrev = Math.round((Number(firstRep.previous_balance) || 0) * 100) / 100;
      const firstDelta = Math.round((recordedFirstPrev - expectedFirstPrev) * 100) / 100;
      if (Math.abs(firstDelta) >= 1) {
        jumps.push({
          id: `JUMP-INIT-${firstRep.repayment_id}`,
          fromDate: 'Account Opening',
          toDate: formatLedgerDateTime(firstRep.date_time),
          expectedBalance: expectedFirstPrev,
          recordedBalance: recordedFirstPrev,
          delta: firstDelta,
          suspectReceipt: {
            repayment_id: firstRep.repayment_id,
            date_time: formatLedgerDateTime(firstRep.date_time),
            amount_paid: Number(firstRep.amount_paid) || 0,
            payment_method: firstRep.payment_method,
            channel_details: formatRepaymentChannel(firstRep),
            previous_balance: recordedFirstPrev,
            remaining_balance: Number(firstRep.remaining_balance) || 0,
          },
          explanation: `Before first repayment (${firstRep.repayment_id}), stored balance was ${getCurrencySymbol()}${recordedFirstPrev.toLocaleString()} instead of ${getCurrencySymbol()}${expectedFirstPrev.toLocaleString()} (${firstDelta > 0 ? '+' : ''}${getCurrencySymbol()}${firstDelta.toLocaleString()} difference — possible opening/migrated debt).`,
        });
      }
    }

    // 2. Check every consecutive repayment pair
    for (let i = 1; i < custRepayments.length; i++) {
      const prevRep = custRepayments[i - 1];
      const currRep = custRepayments[i];
      if (
        prevRep.remaining_balance === undefined ||
        prevRep.remaining_balance === null ||
        currRep.previous_balance === undefined ||
        currRep.previous_balance === null
      ) {
        continue;
      }

      const prevTs = parseLedgerTimestamp(prevRep.date_time);
      const currTs = parseLedgerTimestamp(currRep.date_time);
      const prevRem = Math.round((Number(prevRep.remaining_balance) || 0) * 100) / 100;
      const betweenDelta = sumDebtEventsInWindow(prevTs, currTs);
      const expectedCurrPrev = Math.round((prevRem + betweenDelta) * 100) / 100;
      const recordedCurrPrev = Math.round((Number(currRep.previous_balance) || 0) * 100) / 100;
      const jumpDelta = Math.round((recordedCurrPrev - expectedCurrPrev) * 100) / 100;

      if (Math.abs(jumpDelta) >= 1) {
        const prevAmt = Number(prevRep.amount_paid) || 0;
        const matchesPrevPayment = Math.abs(jumpDelta - prevAmt) < 1;
        jumps.push({
          id: `JUMP-${prevRep.repayment_id}-${currRep.repayment_id}`,
          fromDate: formatLedgerDateTime(prevRep.date_time),
          toDate: formatLedgerDateTime(currRep.date_time),
          expectedBalance: expectedCurrPrev,
          recordedBalance: recordedCurrPrev,
          delta: jumpDelta,
          suspectReceipt: {
            repayment_id: prevRep.repayment_id,
            date_time: formatLedgerDateTime(prevRep.date_time),
            amount_paid: prevAmt,
            payment_method: prevRep.payment_method,
            channel_details: formatRepaymentChannel(prevRep),
            previous_balance: Number(prevRep.previous_balance) || 0,
            remaining_balance: prevRem,
          },
          explanation: matchesPrevPayment
            ? `Stored balance jumped by +${getCurrencySymbol()}${jumpDelta.toLocaleString()} right after ${prevRep.repayment_id} (${getCurrencySymbol()}${prevAmt.toLocaleString()} via ${formatRepaymentChannel(prevRep)}). Verify your ${prevRep.payment_method} statement for ${formatLedgerDateTime(prevRep.date_time)} — if paid, sync balance to ledger.`
            : `Between ${formatLedgerDateTime(prevRep.date_time)} and ${formatLedgerDateTime(currRep.date_time)}, stored balance moved by ${jumpDelta > 0 ? '+' : ''}${getCurrencySymbol()}${jumpDelta.toLocaleString()} outside recorded sales/repayments (Expected ${getCurrencySymbol()}${expectedCurrPrev.toLocaleString()}, Recorded ${getCurrencySymbol()}${recordedCurrPrev.toLocaleString()}).`,
        });
      }
    }

    // 3. Check after last repayment up to current stored balance
    const lastRep = custRepayments[custRepayments.length - 1];
    if (lastRep.remaining_balance !== undefined && lastRep.remaining_balance !== null) {
      const lastTs = parseLedgerTimestamp(lastRep.date_time);
      const lastRem = Math.round((Number(lastRep.remaining_balance) || 0) * 100) / 100;
      const afterDelta = sumDebtEventsInWindow(lastTs, Infinity);
      const expectedNow = Math.round((lastRem + afterDelta) * 100) / 100;
      const tailDelta = Math.round((storedBalance - expectedNow) * 100) / 100;

      if (Math.abs(tailDelta) >= 1) {
        const lastAmt = Number(lastRep.amount_paid) || 0;
        const matchesLastPayment = Math.abs(tailDelta - lastAmt) < 1;
        jumps.push({
          id: `JUMP-TAIL-${lastRep.repayment_id}`,
          fromDate: formatLedgerDateTime(lastRep.date_time),
          toDate: 'Current Balance',
          expectedBalance: expectedNow,
          recordedBalance: storedBalance,
          delta: tailDelta,
          suspectReceipt: {
            repayment_id: lastRep.repayment_id,
            date_time: formatLedgerDateTime(lastRep.date_time),
            amount_paid: lastAmt,
            payment_method: lastRep.payment_method,
            channel_details: formatRepaymentChannel(lastRep),
            previous_balance: Number(lastRep.previous_balance) || 0,
            remaining_balance: lastRem,
          },
          explanation: matchesLastPayment
            ? `Stored balance jumped by +${getCurrencySymbol()}${tailDelta.toLocaleString()} after ${lastRep.repayment_id} (${getCurrencySymbol()}${lastAmt.toLocaleString()} via ${formatRepaymentChannel(lastRep)}). Verify your ${lastRep.payment_method} record for ${formatLedgerDateTime(lastRep.date_time)}.`
            : `After the last repayment on ${formatLedgerDateTime(lastRep.date_time)}, stored balance differs from expected ${getCurrencySymbol()}${expectedNow.toLocaleString()} by ${tailDelta > 0 ? '+' : ''}${getCurrencySymbol()}${tailDelta.toLocaleString()}.`,
        });
      }
    }
  }

  return {
    customer,
    storedBalance,
    ledgerBalance,
    gap,
    hasDiscrepancy,
    legacyCreditReturnsCount,
    legacyCreditReturnsTotal,
    jumps,
    repaymentChainCount: custRepayments.length,
    adjustmentsCount: Array.isArray(customer.balance_adjustments) ? customer.balance_adjustments.length : 0,
  };
};
