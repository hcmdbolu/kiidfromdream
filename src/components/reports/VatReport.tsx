/**
 * VatReport.tsx
 * Dedicated Inclusive VAT Summary & Audit Report for SmartSales POS.
 *
 * Features:
 *   - Date presets (Today, Yesterday, 7 Days, This Month, Quarter Q1–Q4, Custom Range, All Time)
 *   - 5 KPI Cards: VATable Sales (Incl. & Ex-VAT), VAT-Exempt Sales, Output VAT Collected,
 *     VAT Reversed (Refunds & Credit Returns), and Net VAT Payable
 *   - Automatic Rate-Tier Breakdown table splitting rows by snapshotted `vat_rate`
 *     (e.g., 7.5%, 10%, Exempt/Pre-VAT 0%) when the VAT rate changes mid-period
 *   - Paginated VAT Transaction Audit Ledger (50 rows/page) with search & type filter
 *   - Print Report, Download PDF, and Export Excel (both Rate Summary and Detail Ledger)
 */
import React, { useState, useMemo, useDeferredValue, useEffect } from 'react';
import {
  Percent,
  Printer,
  Download,
  FileSpreadsheet,
  Search,
  Calendar,
  AlertCircle,
} from 'lucide-react';
import { usePos } from '../../context/PosContext';
import { getCurrencySymbol } from '../../utils/currency';
import { triggerPrintSection, triggerDownloadPdf } from '../../utils/printAndPdf';
import { exportRowsToExcel } from '../../utils/spreadsheet';
import { round2 } from '../../utils/vat';

type VatDateRange = 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'custom' | 'all';

interface RateTierRow {
  rateKey: string;
  rate: number;
  label: string;
  salesGross: number;
  salesNet: number;
  vatCollected: number;
  refundsGross: number;
  refundsNet: number;
  vatReversed: number;
  netSalesGross: number;
  netSalesExVat: number;
  netVatPayable: number;
  saleLineCount: number;
  refundLineCount: number;
}

interface VatLedgerRow {
  id: string;
  date_time: string;
  date_key: string;
  reference_no: string;
  type: 'Sale' | 'Refund';
  payment_method: string;
  customer_id: string;
  customer_name: string;
  rate: number;
  is_vatable: boolean;
  gross: number;
  net_ex_vat: number;
  exempt_amount: number;
  vat_impact: number; // positive for collected, negative for reversed
}

const getLocalDateString = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const extractDateKey = (raw?: string | null): string => {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const y = slashMatch[3];
    if (p1 > 12) return `${y}-${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`;
    return `${y}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) return getLocalDateString(parsed);
  return trimmed.split(/[\s,T]+/)[0] || '';
};

export const VatReport: React.FC = () => {
  const { sales, refunds, customers, receiptSettings, salesMeta, ensureFullSalesHistory } = usePos();

  const [dateRange, setDateRange] = useState<VatDateRange>('month');
  const [selectedQuarter, setSelectedQuarter] = useState<number>(
    () => Math.floor(new Date().getMonth() / 3) + 1
  );
  const [selectedQuarterYear, setSelectedQuarterYear] = useState<number>(
    () => new Date().getFullYear()
  );
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => getLocalDateString(new Date()));

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'Sale' | 'Refund'>('ALL');
  const [rateFilter, setRateFilter] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 50;

  useEffect(() => {
    if (!salesMeta?.hasMore) return;
    const cutoff = salesMeta.cutoffDate;
    if (dateRange === 'all') {
      void ensureFullSalesHistory();
    } else if (dateRange === 'custom' && customStartDate && cutoff && customStartDate < cutoff) {
      void ensureFullSalesHistory();
    } else if (dateRange === 'quarter' && cutoff) {
      const qStartMonth = (selectedQuarter - 1) * 3;
      const qStart = getLocalDateString(new Date(selectedQuarterYear, qStartMonth, 1));
      if (qStart < cutoff) void ensureFullSalesHistory();
    }
  }, [dateRange, customStartDate, selectedQuarter, selectedQuarterYear, salesMeta?.hasMore, salesMeta?.cutoffDate, ensureFullSalesHistory]);

  const customerMap = useMemo(() => {
    const map = new Map<string, string>();
    customers.forEach((c) => map.set(c.customer_id, c.full_name));
    return map;
  }, [customers]);

  const saleByIdMap = useMemo(() => {
    const map = new Map(sales.map((s) => [s.transaction_id, s]));
    return map;
  }, [sales]);

  const dateBounds = useMemo(() => {
    if (dateRange === 'all') return { startKey: null as string | null, endKey: null as string | null, label: 'All Time' };
    const now = new Date();
    const todayKey = getLocalDateString(now);
    if (dateRange === 'today') return { startKey: todayKey, endKey: todayKey, label: `Today (${todayKey})` };
    if (dateRange === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yKey = getLocalDateString(y);
      return { startKey: yKey, endKey: yKey, label: `Yesterday (${yKey})` };
    }
    if (dateRange === 'week') {
      const w = new Date(now);
      w.setDate(w.getDate() - 6);
      const wKey = getLocalDateString(w);
      return { startKey: wKey, endKey: todayKey, label: `Last 7 Days (${wKey} – ${todayKey})` };
    }
    if (dateRange === 'month') {
      const prefix = todayKey.slice(0, 7);
      return { startKey: `${prefix}-01`, endKey: `${prefix}-31`, label: `This Month (${prefix})` };
    }
    if (dateRange === 'quarter') {
      const qStartMonth = (selectedQuarter - 1) * 3;
      const qStart = getLocalDateString(new Date(selectedQuarterYear, qStartMonth, 1));
      const qEnd = getLocalDateString(new Date(selectedQuarterYear, qStartMonth + 3, 0));
      return { startKey: qStart, endKey: qEnd, label: `Q${selectedQuarter} ${selectedQuarterYear} (${qStart} – ${qEnd})` };
    }
    return {
      startKey: customStartDate || null,
      endKey: customEndDate || null,
      label: `${customStartDate || 'Start'} to ${customEndDate || 'End'}`,
    };
  }, [dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  const matchesRange = (raw?: string | null): boolean => {
    if (dateRange === 'all') return true;
    const key = extractDateKey(raw);
    if (!key) return false;
    if (dateBounds.startKey && key < dateBounds.startKey) return false;
    if (dateBounds.endKey && key > dateBounds.endKey) return false;
    return true;
  };

  // Compute rate-tier summary + transaction ledger strictly from snapshotted SaleItem/RefundItem values
  const { rateTiers, ledgerRows, summary } = useMemo(() => {
    const tierMap = new Map<string, RateTierRow>();
    const ledger: VatLedgerRow[] = [];

    const ensureTier = (rate: number, isVatable: boolean): RateTierRow => {
      const normalizedRate = isVatable && rate > 0 ? round2(rate) : 0;
      const key = normalizedRate > 0 ? `VAT_${normalizedRate}` : 'EXEMPT_0';
      let existing = tierMap.get(key);
      if (!existing) {
        existing = {
          rateKey: key,
          rate: normalizedRate,
          label: normalizedRate > 0 ? `VAT ${normalizedRate}%` : 'Exempt / Pre-VAT (0%)',
          salesGross: 0,
          salesNet: 0,
          vatCollected: 0,
          refundsGross: 0,
          refundsNet: 0,
          vatReversed: 0,
          netSalesGross: 0,
          netSalesExVat: 0,
          netVatPayable: 0,
          saleLineCount: 0,
          refundLineCount: 0,
        };
        tierMap.set(key, existing);
      }
      return existing;
    };

    // 1. Process sales in range
    for (let i = 0; i < sales.length; i++) {
      const sale = sales[i];
      if (!matchesRange(sale.date_time)) continue;
      const dateKey = extractDateKey(sale.date_time);
      const custName =
        sale.customer_id && sale.customer_id !== 'Walk-in'
          ? customerMap.get(sale.customer_id) || sale.customer_id
          : 'Walk-in Customer';

      const items = Array.isArray(sale.items) && sale.items.length > 0 ? sale.items : [];
      // Track per-rate rollups for this single invoice so the ledger shows clean invoice/rate rows
      const invoiceRateBuckets = new Map<string, { rate: number; isVatable: boolean; gross: number; net: number; vat: number }>();

      if (items.length > 0) {
        const rawLineNets = items.map((it) =>
          it.net_amount !== undefined
            ? Math.max(0, Number(it.net_amount) || 0)
            : Math.max(0, (Number(it.total_amount) || 0) - (Number(it.discount_amount) || 0))
        );
        const sumRawLineNets = rawLineNets.reduce((a, b) => a + b, 0);
        const saleFinal = Math.max(0, Number(sale.final_amount) || 0);

        for (let idx = 0; idx < items.length; idx++) {
          const it = items[idx];
          const snapRate = Number(it.vat_rate) || 0;
          const isVatable = Boolean(it.is_vatable) && snapRate > 0;
          const lineGross =
            it.vat_exclusive_amount !== undefined && it.vat_amount !== undefined
              ? round2((Number(it.vat_exclusive_amount) || 0) + (Number(it.vat_amount) || 0))
              : sumRawLineNets > 0
              ? round2((rawLineNets[idx] / sumRawLineNets) * saleFinal)
              : 0;
          const lineVat = isVatable ? round2(Number(it.vat_amount) || 0) : 0;
          const lineNet = isVatable
            ? round2(it.vat_exclusive_amount !== undefined ? Number(it.vat_exclusive_amount) : lineGross - lineVat)
            : lineGross;

          const tier = ensureTier(snapRate, isVatable);
          tier.salesGross = round2(tier.salesGross + lineGross);
          tier.salesNet = round2(tier.salesNet + lineNet);
          tier.vatCollected = round2(tier.vatCollected + lineVat);
          tier.saleLineCount += 1;

          const bKey = tier.rateKey;
          const b = invoiceRateBuckets.get(bKey) || { rate: tier.rate, isVatable, gross: 0, net: 0, vat: 0 };
          b.gross = round2(b.gross + lineGross);
          b.net = round2(b.net + lineNet);
          b.vat = round2(b.vat + lineVat);
          invoiceRateBuckets.set(bKey, b);
        }
      } else {
        const saleFinal = Math.max(0, Number(sale.final_amount) || 0);
        const snapRate = Number(sale.vat_rate_applied) || 0;
        const saleVat = round2(Number(sale.total_vat_amount) || 0);
        const isVatable = saleVat > 0 && snapRate > 0;
        const tier = ensureTier(snapRate, isVatable);
        tier.salesGross = round2(tier.salesGross + saleFinal);
        tier.salesNet = round2(tier.salesNet + (saleFinal - saleVat));
        tier.vatCollected = round2(tier.vatCollected + saleVat);
        tier.saleLineCount += 1;
        invoiceRateBuckets.set(tier.rateKey, {
          rate: tier.rate,
          isVatable,
          gross: saleFinal,
          net: round2(saleFinal - saleVat),
          vat: saleVat,
        });
      }

      invoiceRateBuckets.forEach((b, bKey) => {
        ledger.push({
          id: `SALE-${sale.transaction_id}-${bKey}`,
          date_time: sale.date_time,
          date_key: dateKey,
          reference_no: sale.transaction_id,
          type: 'Sale',
          payment_method: sale.payment_method,
          customer_id: sale.customer_id || 'Walk-in',
          customer_name: custName,
          rate: b.rate,
          is_vatable: b.isVatable,
          gross: b.gross,
          net_ex_vat: b.isVatable ? b.net : 0,
          exempt_amount: b.isVatable ? 0 : b.gross,
          vat_impact: b.vat,
        });
      });
    }

    // 2. Process refunds in range (including credit-sale returns — VAT reversed strictly from snapshot)
    for (let i = 0; i < refunds.length; i++) {
      const ref = refunds[i];
      if (!matchesRange(ref.date_time)) continue;
      const dateKey = extractDateKey(ref.date_time);
      const origSale = saleByIdMap.get(ref.original_transaction_id);
      const custName =
        ref.customer_id && ref.customer_id !== 'Walk-in'
          ? customerMap.get(ref.customer_id) || ref.customer_id
          : 'Walk-in Customer';

      const rItems = Array.isArray(ref.items) && ref.items.length > 0 ? ref.items : [];
      const refRateBuckets = new Map<string, { rate: number; isVatable: boolean; gross: number; net: number; vat: number }>();

      if (rItems.length > 0) {
        for (const rit of rItems) {
          const lineRefGross = Math.max(0, round2(Number(rit.refund_amount) || 0));
          const origLine = origSale?.items?.find((li) => li.item_sn === rit.item_sn);
          const snapRate = Number(rit.vat_rate ?? origLine?.vat_rate) || 0;
          const isVatable = Boolean(rit.is_vatable ?? origLine?.is_vatable) && snapRate > 0 && (Number(rit.vat_reversed_amount) || 0) > 0;
          const vatRev = isVatable ? round2(Number(rit.vat_reversed_amount) || 0) : 0;
          const netRef = isVatable
            ? round2(rit.vat_exclusive_refund !== undefined ? Number(rit.vat_exclusive_refund) : lineRefGross - vatRev)
            : lineRefGross;

          const tier = ensureTier(snapRate, isVatable);
          tier.refundsGross = round2(tier.refundsGross + lineRefGross);
          tier.refundsNet = round2(tier.refundsNet + netRef);
          tier.vatReversed = round2(tier.vatReversed + vatRev);
          tier.refundLineCount += 1;

          const b = refRateBuckets.get(tier.rateKey) || { rate: tier.rate, isVatable, gross: 0, net: 0, vat: 0 };
          b.gross = round2(b.gross + lineRefGross);
          b.net = round2(b.net + netRef);
          b.vat = round2(b.vat + vatRev);
          refRateBuckets.set(tier.rateKey, b);
        }
      } else {
        const refGross = Math.max(0, round2(Number(ref.refund_amount) || 0));
        const vatRev = round2(Number(ref.total_vat_reversed) || 0);
        const snapRate = Number(origSale?.vat_rate_applied) || 0;
        const isVatable = vatRev > 0 && snapRate > 0;
        const tier = ensureTier(snapRate, isVatable);
        tier.refundsGross = round2(tier.refundsGross + refGross);
        tier.refundsNet = round2(tier.refundsNet + (refGross - vatRev));
        tier.vatReversed = round2(tier.vatReversed + vatRev);
        tier.refundLineCount += 1;
        refRateBuckets.set(tier.rateKey, {
          rate: tier.rate,
          isVatable,
          gross: refGross,
          net: round2(refGross - vatRev),
          vat: vatRev,
        });
      }

      refRateBuckets.forEach((b, bKey) => {
        ledger.push({
          id: `REF-${ref.refund_id}-${bKey}`,
          date_time: ref.date_time,
          date_key: dateKey,
          reference_no: `${ref.refund_id} (Orig: ${ref.original_transaction_id})`,
          type: 'Refund',
          payment_method: ref.payment_method || origSale?.payment_method || 'Cash',
          customer_id: ref.customer_id || 'Walk-in',
          customer_name: custName,
          rate: b.rate,
          is_vatable: b.isVatable,
          gross: -b.gross,
          net_ex_vat: b.isVatable ? -b.net : 0,
          exempt_amount: b.isVatable ? 0 : -b.gross,
          vat_impact: -b.vat,
        });
      });
    }

    // Finalize net columns per rate tier (sort VAT rates descending, Exempt 0% last)
    const tiers = Array.from(tierMap.values())
      .map((t) => ({
        ...t,
        netSalesGross: round2(t.salesGross - t.refundsGross),
        netSalesExVat: round2(t.salesNet - t.refundsNet),
        netVatPayable: round2(t.vatCollected - t.vatReversed),
      }))
      .sort((a, b) => {
        if (a.rate > 0 && b.rate > 0) return b.rate - a.rate;
        if (a.rate > 0) return -1;
        if (b.rate > 0) return 1;
        return 0;
      });

    let vatableSalesGross = 0;
    let vatableSalesNet = 0;
    let exemptSalesGross = 0;
    let vatCollected = 0;
    let vatReversed = 0;

    for (const t of tiers) {
      if (t.rate > 0) {
        vatableSalesGross = round2(vatableSalesGross + t.netSalesGross);
        vatableSalesNet = round2(vatableSalesNet + t.netSalesExVat);
        vatCollected = round2(vatCollected + t.vatCollected);
        vatReversed = round2(vatReversed + t.vatReversed);
      } else {
        exemptSalesGross = round2(exemptSalesGross + t.netSalesGross);
      }
    }

    const netVatPayable = round2(vatCollected - vatReversed);

    // Sort ledger newest first
    ledger.sort((a, b) => (Date.parse(b.date_time) || 0) - (Date.parse(a.date_time) || 0));

    return {
      rateTiers: tiers,
      ledgerRows: ledger,
      summary: {
        vatableSalesGross,
        vatableSalesNet,
        exemptSalesGross,
        vatCollected,
        vatReversed,
        netVatPayable,
      },
    };
  }, [sales, refunds, customerMap, saleByIdMap, dateRange, dateBounds]);

  const filteredLedger = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return ledgerRows.filter((row) => {
      if (typeFilter !== 'ALL' && row.type !== typeFilter) return false;
      if (rateFilter !== 'ALL') {
        if (rateFilter === 'EXEMPT' && row.is_vatable) return false;
        if (rateFilter !== 'EXEMPT' && String(row.rate) !== rateFilter) return false;
      }
      if (q) {
        const hay = `${row.reference_no} ${row.customer_name} ${row.payment_method} ${row.type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledgerRows, deferredSearch, typeFilter, rateFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [deferredSearch, typeFilter, rateFilter, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  const totalPages = Math.max(1, Math.ceil(filteredLedger.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedLedger = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredLedger.slice(start, start + PAGE_SIZE);
  }, [filteredLedger, safePage]);

  const handleExportExcel = () => {
    const sym = getCurrencySymbol();
    const rows: Record<string, any>[] = [];

    rows.push({ Section: 'RATE TIER SUMMARY', Period: dateBounds.label });
    rateTiers.forEach((t) => {
      rows.push({
        Section: 'RATE SUMMARY',
        'Rate Tier': t.label,
        [`Gross Sales (${sym})`]: t.salesGross,
        [`Net Ex-VAT Sales (${sym})`]: t.salesNet,
        [`VAT Collected (${sym})`]: t.vatCollected,
        [`Refunds Gross (${sym})`]: t.refundsGross,
        [`VAT Reversed (${sym})`]: t.vatReversed,
        [`Net VAT Payable (${sym})`]: t.netVatPayable,
      });
    });
    rows.push({
      Section: 'GRAND TOTALS',
      'Rate Tier': 'ALL RATES',
      [`Gross Sales (${sym})`]: round2(summary.vatableSalesGross + summary.exemptSalesGross),
      [`Net Ex-VAT Sales (${sym})`]: summary.vatableSalesNet,
      [`VAT Collected (${sym})`]: summary.vatCollected,
      [`Refunds Gross (${sym})`]: '',
      [`VAT Reversed (${sym})`]: summary.vatReversed,
      [`Net VAT Payable (${sym})`]: summary.netVatPayable,
    });
    rows.push({});
    rows.push({ Section: 'TRANSACTION DETAIL LEDGER', Period: dateBounds.label });
    filteredLedger.forEach((r) => {
      rows.push({
        Section: r.type,
        'Date & Time': r.date_time,
        'Reference #': r.reference_no,
        Customer: r.customer_name,
        'Payment Method': r.payment_method,
        'VAT Rate (%)': r.is_vatable ? r.rate : 0,
        [`Gross (${sym})`]: r.gross,
        [`Net Ex-VAT (${sym})`]: r.net_ex_vat,
        [`Exempt (${sym})`]: r.exempt_amount,
        [`VAT Impact (${sym})`]: r.vat_impact,
      });
    });

    exportRowsToExcel(
      rows,
      `SmartSales_VAT_Report_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'VAT Report'
    );
  };

  return (
    <div id="printable-vat-report" className="space-y-5">
      {/* Header & Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 flex-wrap">
              <Percent className="w-5 h-5 text-sky-600" />
              <span>Inclusive VAT &amp; Tax Filing Report</span>
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200">
                {dateBounds.label}
              </span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Snapshotted per item at checkout. Automatically splits rate tiers if the VAT percentage changes mid-period.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={() => triggerPrintSection('printing-vat-report')}
              className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Report</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void triggerDownloadPdf(
                  'printing-vat-report',
                  `smartsales_vat_report_${new Date().toISOString().slice(0, 10)}.pdf`,
                  true
                )
              }
              className="h-9 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Export Excel</span>
            </button>
          </div>
        </div>

        {/* Date Preset Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 no-print">
          {(
            [
              ['today', 'Today'],
              ['yesterday', 'Yesterday'],
              ['week', 'Last 7 Days'],
              ['month', 'This Month'],
              ['quarter', 'Quarterly'],
              ['custom', 'Custom'],
              ['all', 'All Time'],
            ] as Array<[VatDateRange, string]>
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setDateRange(val)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                dateRange === val
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}

          {dateRange === 'quarter' && (
            <div className="flex items-center gap-1.5 ml-1">
              <select
                value={selectedQuarter}
                onChange={(e) => setSelectedQuarter(Number(e.target.value))}
                className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-semibold"
              >
                <option value={1}>Q1 (Jan–Mar)</option>
                <option value={2}>Q2 (Apr–Jun)</option>
                <option value={3}>Q3 (Jul–Sep)</option>
                <option value={4}>Q4 (Oct–Dec)</option>
              </select>
              <input
                type="number"
                value={selectedQuarterYear}
                onChange={(e) => setSelectedQuarterYear(Number(e.target.value) || new Date().getFullYear())}
                className="w-20 px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              />
            </div>
          )}

          {dateRange === 'custom' && (
            <div className="flex items-center gap-1.5 ml-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              />
              <span className="text-xs text-slate-500">to</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              />
            </div>
          )}
        </div>
      </div>

      {/* Print-Only Store Heading */}
      <div className="hidden print:block border-b-2 border-slate-900 pb-2">
        <div className="text-base font-black uppercase">
          {receiptSettings?.business_name || 'SMARTSALES LTD'} — INCLUSIVE VAT REPORT
        </div>
        <div className="text-[11px] text-slate-700">
          Period: {dateBounds.label} • Generated: {new Date().toLocaleString()}
        </div>
      </div>

      {/* 5 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-1">
          <div className="text-[11px] font-bold text-slate-500 uppercase">VATable Sales (Net)</div>
          <div className="text-xl font-black font-mono text-slate-950">
            {getCurrencySymbol()}{summary.vatableSalesGross.toLocaleString()}
          </div>
          <div className="text-[11px] font-mono text-slate-500">
            Ex-VAT: {getCurrencySymbol()}{summary.vatableSalesNet.toLocaleString()}
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-1">
          <div className="text-[11px] font-bold text-slate-500 uppercase">VAT-Exempt Sales</div>
          <div className="text-xl font-black font-mono text-slate-800">
            {getCurrencySymbol()}{summary.exemptSalesGross.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500">Incl. pre-VAT &amp; 0% items</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-sky-200 bg-sky-50/30 shadow-xs space-y-1">
          <div className="text-[11px] font-bold text-sky-800 uppercase">Output VAT Collected</div>
          <div className="text-xl font-black font-mono text-sky-900">
            {getCurrencySymbol()}{summary.vatCollected.toLocaleString()}
          </div>
          <div className="text-[11px] text-sky-700">From VATable sales</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-rose-200 bg-rose-50/20 shadow-xs space-y-1">
          <div className="text-[11px] font-bold text-rose-800 uppercase">VAT Reversed</div>
          <div className="text-xl font-black font-mono text-rose-700">
            -{getCurrencySymbol()}{summary.vatReversed.toLocaleString()}
          </div>
          <div className="text-[11px] text-rose-600">Refunds &amp; credit returns</div>
        </div>

        <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 shadow-xs space-y-1 text-white">
          <div className="text-[11px] font-bold text-emerald-300 uppercase">Net VAT Payable</div>
          <div className="text-xl font-black font-mono text-white">
            {getCurrencySymbol()}{summary.netVatPayable.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400">Collected minus Reversed</div>
        </div>
      </div>

      {/* Breakdown by Snapshotted VAT Rate Tier */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h4 className="text-sm font-bold text-slate-900">Breakdown by VAT Rate Tier</h4>
            <p className="text-[11px] text-slate-500">
              Automatically separates transactions if the store VAT rate was changed during the selected period.
            </p>
          </div>
          <span className="text-[11px] font-mono font-bold text-slate-600">
            {rateTiers.length} Tier(s)
          </span>
        </div>

        {rateTiers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <AlertCircle className="w-4 h-4 text-slate-400" />
            <span>No sales or refunds recorded in the selected date range.</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-4">VAT Rate Tier</th>
                  <th className="py-2.5 px-3 text-right">Sales Gross</th>
                  <th className="py-2.5 px-3 text-right">Net Ex-VAT</th>
                  <th className="py-2.5 px-3 text-right">VAT Collected</th>
                  <th className="py-2.5 px-3 text-right">Refunds Gross</th>
                  <th className="py-2.5 px-3 text-right">VAT Reversed</th>
                  <th className="py-2.5 px-4 text-right">Net VAT Payable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {rateTiers.map((t) => (
                  <tr key={t.rateKey} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-sans font-bold text-slate-900">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          t.rate > 0
                            ? 'bg-sky-50 text-sky-800 border-sky-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {t.label}
                      </span>
                      <span className="ml-2 text-[10px] font-normal text-slate-400">
                        {t.saleLineCount} sale / {t.refundLineCount} refund line(s)
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-800">
                      {getCurrencySymbol()}{t.salesGross.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-700">
                      {getCurrencySymbol()}{t.salesNet.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-sky-800">
                      {getCurrencySymbol()}{t.vatCollected.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right text-rose-700">
                      {t.refundsGross > 0 ? `-${getCurrencySymbol()}${t.refundsGross.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-rose-700">
                      {t.vatReversed > 0 ? `-${getCurrencySymbol()}${t.vatReversed.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-black text-slate-950">
                      {getCurrencySymbol()}{t.netVatPayable.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-mono text-xs font-bold">
                <tr>
                  <td className="py-3 px-4">GRAND TOTALS</td>
                  <td className="py-3 px-3 text-right">
                    {getCurrencySymbol()}{round2(rateTiers.reduce((s, t) => s + t.salesGross, 0)).toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right">
                    {getCurrencySymbol()}{round2(rateTiers.reduce((s, t) => s + t.salesNet, 0)).toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-sky-300">
                    {getCurrencySymbol()}{summary.vatCollected.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-rose-300">
                    -{getCurrencySymbol()}{round2(rateTiers.reduce((s, t) => s + t.refundsGross, 0)).toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-rose-300">
                    -{getCurrencySymbol()}{summary.vatReversed.toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-right text-emerald-300">
                    {getCurrencySymbol()}{summary.netVatPayable.toLocaleString()}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Paginated Transaction Detail Ledger */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h4 className="text-sm font-bold text-slate-900">
            VAT Transaction Audit Ledger ({filteredLedger.length})
          </h4>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ref or customer..."
                className="pl-8 pr-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as any)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-semibold"
            >
              <option value="ALL">All Types</option>
              <option value="Sale">Sales Only</option>
              <option value="Refund">Refunds Only</option>
            </select>
            <select
              value={rateFilter}
              onChange={(e) => setRateFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-semibold"
            >
              <option value="ALL">All Rates</option>
              {rateTiers
                .filter((t) => t.rate > 0)
                .map((t) => (
                  <option key={t.rateKey} value={String(t.rate)}>
                    {t.label}
                  </option>
                ))}
              <option value="EXEMPT">Exempt / 0%</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3">Date &amp; Time</th>
                <th className="py-2.5 px-3">Reference #</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3">Customer / Mode</th>
                <th className="py-2.5 px-3 text-center">Rate</th>
                <th className="py-2.5 px-3 text-right">Gross</th>
                <th className="py-2.5 px-3 text-right">Net Ex-VAT</th>
                <th className="py-2.5 px-3 text-right">Exempt</th>
                <th className="py-2.5 px-3 text-right">VAT Impact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedLedger.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    No VAT transactions match the selected filters.
                  </td>
                </tr>
              ) : (
                paginatedLedger.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      {r.date_time}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] font-bold text-slate-900">
                      {r.reference_no}
                    </td>
                    <td className="py-2 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          r.type === 'Sale'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                        }`}
                      >
                        {r.type}
                      </span>
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-semibold text-slate-900">{r.customer_name}</div>
                      <div className="text-[10px] text-slate-500">{r.payment_method}</div>
                    </td>
                    <td className="py-2 px-3 text-center font-mono text-[11px]">
                      {r.is_vatable ? `${r.rate}%` : 'Exempt'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900">
                      {r.gross < 0 ? '-' : ''}{getCurrencySymbol()}{Math.abs(r.gross).toLocaleString()}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-700">
                      {r.is_vatable
                        ? `${r.net_ex_vat < 0 ? '-' : ''}${getCurrencySymbol()}${Math.abs(r.net_ex_vat).toLocaleString()}`
                        : '—'}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-600">
                      {!r.is_vatable
                        ? `${r.exempt_amount < 0 ? '-' : ''}${getCurrencySymbol()}${Math.abs(r.exempt_amount).toLocaleString()}`
                        : '—'}
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono font-bold ${
                        r.vat_impact > 0
                          ? 'text-sky-800'
                          : r.vat_impact < 0
                          ? 'text-rose-700'
                          : 'text-slate-400'
                      }`}
                    >
                      {r.vat_impact === 0
                        ? '—'
                        : `${r.vat_impact > 0 ? '+' : '-'}${getCurrencySymbol()}${Math.abs(r.vat_impact).toLocaleString()}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs no-print">
          <div className="text-slate-600">
            Showing <strong>{filteredLedger.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}</strong>–
            <strong>{Math.min(safePage * PAGE_SIZE, filteredLedger.length)}</strong> of{' '}
            <strong>{filteredLedger.length}</strong> record(s)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded-lg bg-white border border-slate-300 font-semibold disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <span className="font-mono text-slate-700">
              Page {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1 rounded-lg bg-white border border-slate-300 font-semibold disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
