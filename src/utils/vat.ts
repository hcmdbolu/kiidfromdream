/**
 * vat.ts
 * Shared tax-inclusive VAT extraction, checkout snapshot calculation, and
 * proportional refund VAT reversal utilities for SmartSales POS.
 *
 * Tax-inclusive formula (applied strictly after line and order discounts):
 *   net = round2(gross / (1 + rate / 100))
 *   vat = round2(gross - net)
 *
 * Historical safety:
 *   - Existing products default to `is_vatable = false` (Exempt) until marked.
 *   - Sales snapshot `is_vatable`, `vat_rate`, `vat_exclusive_amount`, and
 *     `vat_amount` on every line item at checkout time.
 *   - Refunds strictly use the original sale line's snapshotted `vat_rate`
 *     (never the current product flag or current store setting) and snap the
 *     final remaining partial return to avoid ±0.01 rounding drift.
 */

export const round2 = (value: number | string | null | undefined): number => {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
};

export interface ExtractedVat {
  gross: number;
  net: number;
  vat: number;
  rate: number;
}

/**
 * Extracts tax-inclusive VAT from a post-discount gross line amount.
 */
export function extractInclusiveVat(
  grossAmount: number,
  isVatable: boolean,
  vatRate: number
): ExtractedVat {
  const gross = Math.max(0, round2(grossAmount));
  const rate = isVatable ? Math.max(0, Math.min(100, Number(vatRate) || 0)) : 0;

  if (!isVatable || rate <= 0 || gross <= 0) {
    return { gross, net: gross, vat: 0, rate: 0 };
  }

  const net = round2(gross / (1 + rate / 100));
  const vat = Math.max(0, round2(gross - net));
  return { gross, net, vat, rate };
}

export interface CartVatLineInput {
  item_sn: string;
  total_amount: number;
  discount_amount?: number;
  net_amount?: number;
  is_vatable?: boolean;
}

export interface CartVatLineSnapshot {
  is_vatable: boolean;
  vat_rate: number;
  line_gross: number;
  vat_exclusive_amount: number;
  vat_amount: number;
}

export interface CartVatBreakdown {
  lines: CartVatLineSnapshot[];
  vatableGross: number;
  vatableNet: number;
  exemptSales: number;
  totalVat: number;
  vatRateApplied: number;
}

/**
 * Computes per-line inclusive VAT snapshots and invoice-level rollups for a cart
 * or transaction, prorating any order-level `customDiscount` proportionally across
 * lines so `sum(line_gross) === final_amount`.
 */
export function computeCartVatBreakdown(
  items: CartVatLineInput[],
  productLookup: (itemSn: string) => { is_vatable?: boolean } | undefined,
  orderLevelDiscount: number,
  vatEnabled: boolean,
  vatRate: number
): CartVatBreakdown {
  const safeRate = vatEnabled ? Math.max(0, Math.min(100, Number(vatRate) || 0)) : 0;
  const afterLineDiscounts = items.map((item) => {
    if (item.net_amount !== undefined && item.net_amount !== null) {
      return Math.max(0, round2(Number(item.net_amount) || 0));
    }
    return Math.max(
      0,
      round2((Number(item.total_amount) || 0) - (Number(item.discount_amount) || 0))
    );
  });

  const sumAfterLineDisc = round2(afterLineDiscounts.reduce((acc, v) => acc + v, 0));
  const extraDiscount = Math.max(0, round2(Number(orderLevelDiscount) || 0));
  const targetTotal = Math.max(0, round2(sumAfterLineDisc - extraDiscount));

  // Prorate order-level discount across positive lines with penny reconciliation on the last positive line
  let lineGrosses: number[];
  if (extraDiscount > 0 && sumAfterLineDisc > 0) {
    let lastPositiveIdx = -1;
    afterLineDiscounts.forEach((v, i) => {
      if (v > 0) lastPositiveIdx = i;
    });
    let allocated = 0;
    lineGrosses = afterLineDiscounts.map((v, i) => {
      if (v <= 0) return 0;
      if (i === lastPositiveIdx) {
        return Math.max(0, round2(targetTotal - allocated));
      }
      const share = Math.max(0, round2((v / sumAfterLineDisc) * targetTotal));
      allocated = round2(allocated + share);
      return share;
    });
  } else {
    lineGrosses = afterLineDiscounts;
  }

  let vatableGross = 0;
  let vatableNet = 0;
  let exemptSales = 0;
  let totalVat = 0;

  const lines: CartVatLineSnapshot[] = items.map((item, idx) => {
    const prod = productLookup(item.item_sn);
    const isVatable = Boolean(vatEnabled) && safeRate > 0 && Boolean(prod?.is_vatable ?? item.is_vatable);
    const extracted = extractInclusiveVat(lineGrosses[idx], isVatable, safeRate);

    if (extracted.rate > 0) {
      vatableGross = round2(vatableGross + extracted.gross);
      vatableNet = round2(vatableNet + extracted.net);
      totalVat = round2(totalVat + extracted.vat);
    } else {
      exemptSales = round2(exemptSales + extracted.gross);
    }

    return {
      is_vatable: isVatable,
      vat_rate: extracted.rate,
      line_gross: extracted.gross,
      vat_exclusive_amount: extracted.net,
      vat_amount: extracted.vat,
    };
  });

  return {
    lines,
    vatableGross,
    vatableNet,
    exemptSales,
    totalVat,
    vatRateApplied: totalVat > 0 ? safeRate : 0,
  };
}

export interface RefundLineVatSnapshot {
  is_vatable: boolean;
  vat_rate: number;
  vat_exclusive_refund: number;
  vat_reversed_amount: number;
}

/**
 * Computes proportional inclusive VAT reversal for a refunded line item using
 * strictly the original `SaleItem`'s snapshotted `is_vatable`, `vat_rate`, and
 * `vat_amount`. On the final remaining return for a line item, snaps the
 * reversal to `origLine.vat_amount - priorVatReversedOnLine` to guarantee zero
 * rounding drift across multi-part partial refunds.
 */
export function computeRefundLineVat(
  origSaleLine: { is_vatable?: boolean; vat_rate?: number; vat_amount?: number } | undefined,
  itemRefundAmount: number,
  priorVatReversedOnLine: number,
  isFinalRemainingReturnOnLine: boolean
): RefundLineVatSnapshot {
  const refundGross = Math.max(0, round2(itemRefundAmount));
  const rate = Number(origSaleLine?.vat_rate) || 0;
  const wasVatable = Boolean(origSaleLine?.is_vatable) && rate > 0;

  if (!wasVatable || refundGross <= 0) {
    return {
      is_vatable: false,
      vat_rate: 0,
      vat_exclusive_refund: refundGross,
      vat_reversed_amount: 0,
    };
  }

  const extracted = extractInclusiveVat(refundGross, true, rate);
  const origLineVat = Number(origSaleLine?.vat_amount) || 0;
  let vatReversed = extracted.vat;
  let netRefund = extracted.net;

  if (origLineVat > 0) {
    const remainingVat = Math.max(0, round2(origLineVat - Math.max(0, Number(priorVatReversedOnLine) || 0)));
    if (
      isFinalRemainingReturnOnLine ||
      vatReversed > remainingVat ||
      Math.abs(remainingVat - vatReversed) <= 0.02
    ) {
      vatReversed = remainingVat;
      netRefund = Math.max(0, round2(refundGross - vatReversed));
    }
  }

  return {
    is_vatable: true,
    vat_rate: rate,
    vat_exclusive_refund: netRefund,
    vat_reversed_amount: vatReversed,
  };
}
