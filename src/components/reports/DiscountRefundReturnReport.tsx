/**
 * DiscountRefundReturnReport.tsx
 * Detailed Transaction-Level Report for every Discount allowed, Refund, and
 * Product Return processed in SmartSales POS.
 *
 * Supports filtering by date range, transaction type (Discount / Refund / Return),
 * customer, product, and staff member; calculates all summary totals strictly from
 * the individual filtered transaction records; and supports Print, PDF, and Excel export.
 */
import React, { useState, useMemo, useEffect } from 'react';
import {
  Tag,
  RotateCcw,
  Printer,
  Download,
  FileSpreadsheet,
  Filter,
  Search,
  Calendar,
} from 'lucide-react';
import { usePos } from '../../context/PosContext';
import { getCurrencySymbol } from '../../utils/currency';
import { triggerPrintSection, triggerDownloadPdf } from '../../utils/printAndPdf';
import { exportRowsToExcel } from '../../utils/spreadsheet';

type EventType = 'Discount' | 'Refund' | 'Return';

interface UnifiedAdjustmentRow {
  id: string;
  date_time: string;
  date_key: string;
  reference_no: string;
  type: EventType;
  customer_id: string;
  customer_name: string;
  product_code: string;
  product_name: string;
  quantity: number;
  unit: string;
  original_price: number;
  discount_amount: number;
  final_amount: number;
  refund_amount: number;
  refund_method: string;
  staff_id: string;
  staff_name: string;
  reason: string;
}

const toDateKey = (raw?: string): string => {
  if (!raw) return '';
  const m = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return '';
};

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

export const DiscountRefundReturnReport: React.FC = () => {
  const { sales, refunds, customers, employees, products, receiptSettings, salesMeta, ensureFullSalesHistory } = usePos();

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | EventType>('ALL');
  const [customerFilter, setCustomerFilter] = useState<string>('ALL');
  const [productFilter, setProductFilter] = useState<string>('ALL');
  const [staffFilter, setStaffFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [currentPage, setCurrentPage] = useState(1);
  const [isPrintingAll, setIsPrintingAll] = useState(false);
  const PAGE_SIZE = 50;

  // Load full sales archive when filter includes dates older than the 180-day startup window
  useEffect(() => {
    if (!salesMeta?.hasMore) return;
    const cutoff = salesMeta.cutoffDate;
    if (!startDate || (cutoff && startDate < cutoff)) {
      void ensureFullSalesHistory();
    }
  }, [startDate, salesMeta?.hasMore, salesMeta?.cutoffDate, ensureFullSalesHistory]);

  const customerMap = useMemo(() => {
    const map = new Map<string, string>();
    customers.forEach((c) => map.set(c.customer_id, c.full_name));
    return map;
  }, [customers]);

  const staffMap = useMemo(() => {
    const map = new Map<string, string>();
    employees.forEach((e) => map.set(e.staff_id, e.staff_name));
    return map;
  }, [employees]);

  // Build individual transaction rows for every Discount, Refund, and Product Return
  const allRows = useMemo<UnifiedAdjustmentRow[]>(() => {
    const list: UnifiedAdjustmentRow[] = [];

    // 1. Discount rows (per discounted line item, or order-level discount when no per-item discount is recorded)
    for (const sale of sales) {
      const orderDiscount = Number(sale.discount_applied) || 0;
      const items = Array.isArray(sale.items) ? sale.items : [];
      const lineDiscountSum = items.reduce((sum, it) => sum + (Number(it.discount_amount) || 0), 0);
      const custName =
        sale.customer_id && sale.customer_id !== 'Walk-in'
          ? customerMap.get(sale.customer_id) || sale.customer_id
          : 'Walk-in Customer';
      const staffName = staffMap.get(sale.staff_id) || sale.staff_id || 'Staff';

      if (lineDiscountSum > 0.001) {
        items.forEach((it, idx) => {
          const lineDisc = round2(Number(it.discount_amount) || 0);
          if (lineDisc <= 0) return;
          const origTotal = round2(Number(it.total_amount) || (Number(it.unit_price) || 0) * (Number(it.quantity_sold) || 0));
          const finalTotal = round2(it.net_amount !== undefined ? Number(it.net_amount) : Math.max(0, origTotal - lineDisc));
          list.push({
            id: `DISC-${sale.transaction_id}-${it.item_sn}-${idx}`,
            date_time: sale.date_time,
            date_key: toDateKey(sale.date_time),
            reference_no: sale.transaction_id,
            type: 'Discount',
            customer_id: sale.customer_id || 'Walk-in',
            customer_name: custName,
            product_code: it.item_sn,
            product_name: it.item_name,
            quantity: Number(it.quantity_sold) || 0,
            unit: it.unit || 'units',
            original_price: origTotal,
            discount_amount: lineDisc,
            final_amount: finalTotal,
            refund_amount: 0,
            refund_method: '—',
            staff_id: sale.staff_id,
            staff_name: staffName,
            reason: sale.discount_reason || 'Line item discount applied',
          });
        });
      } else if (orderDiscount > 0.001) {
        list.push({
          id: `DISC-${sale.transaction_id}-ORDER`,
          date_time: sale.date_time,
          date_key: toDateKey(sale.date_time),
          reference_no: sale.transaction_id,
          type: 'Discount',
          customer_id: sale.customer_id || 'Walk-in',
          customer_name: custName,
          product_code: items.length === 1 ? items[0].item_sn : 'MULTI',
          product_name:
            items.length === 1
              ? items[0].item_name
              : `Order Discount (${items.length || 1} items)`,
          quantity: items.reduce((s, it) => s + (Number(it.quantity_sold) || 0), 0) || Number(sale.quantity_sold) || 1,
          unit: items.length === 1 ? items[0].unit || 'units' : 'items',
          original_price: round2(Number(sale.total_amount) || 0),
          discount_amount: round2(orderDiscount),
          final_amount: round2(Number(sale.final_amount) || 0),
          refund_amount: 0,
          refund_method: '—',
          staff_id: sale.staff_id,
          staff_name: staffName,
          reason: sale.discount_reason || 'Transaction discount applied',
        });
      }
    }

    // 2. Refund & Product Return rows (expanded per returned item so product/SKU/qty are always visible)
    for (const ref of refunds) {
      const custName =
        ref.customer_id && ref.customer_id !== 'Walk-in'
          ? customerMap.get(ref.customer_id) || ref.customer_id
          : 'Walk-in Customer';
      const actorId = ref.authorized_by || ref.staff_id;
      const staffName = staffMap.get(actorId) || actorId || 'Manager';
      const channelLabel =
        ref.disbursement_channel === 'BANK_REVERSAL'
          ? 'Bank Transfer'
          : ref.disbursement_channel === 'CASH_OVERRIDE'
          ? 'Cash'
          : ref.payment_method || 'Cash';
      const isReturn = (Number(ref.quantity_refunded) || 0) > 0 && !ref.is_full_refund;
      const eventType: EventType = isReturn ? 'Return' : 'Refund';

      const rItems =
        Array.isArray(ref.items) && ref.items.length > 0
          ? ref.items
          : [
              {
                item_sn: ref.item_sn,
                item_name: ref.item_name,
                quantity_refunded: ref.quantity_refunded,
                unit: 'units',
                unit_price: ref.quantity_refunded > 0 ? round2(ref.refund_amount / ref.quantity_refunded) : ref.refund_amount,
                refund_amount: ref.refund_amount,
              },
            ];

      rItems.forEach((rit, idx) => {
        const lineRefund = round2(
          rit.refund_amount !== undefined
            ? Number(rit.refund_amount)
            : rItems.length === 1
            ? Number(ref.refund_amount) || 0
            : (Number(rit.unit_price) || 0) * (Number(rit.quantity_refunded) || 0)
        );
        list.push({
          id: `REF-${ref.refund_id}-${rit.item_sn}-${idx}`,
          date_time: ref.date_time,
          date_key: toDateKey(ref.date_time),
          reference_no: `${ref.refund_id} (Orig: ${ref.original_transaction_id})`,
          type: eventType,
          customer_id: ref.customer_id || 'Walk-in',
          customer_name: custName,
          product_code: rit.item_sn || ref.item_sn || '—',
          product_name: rit.item_name || ref.item_name || 'Returned Item',
          quantity: Number(rit.quantity_refunded) || 0,
          unit: rit.unit || 'units',
          original_price: round2((Number(rit.unit_price) || 0) * (Number(rit.quantity_refunded) || 0)),
          discount_amount: 0,
          final_amount: 0,
          refund_amount: lineRefund,
          refund_method: channelLabel,
          staff_id: actorId,
          staff_name: staffName,
          reason: ref.reason || 'Customer return / refund',
        });
      });
    }

    // Sort newest first
    list.sort((a, b) => (Date.parse(b.date_time) || 0) - (Date.parse(a.date_time) || 0));
    return list;
  }, [sales, refunds, customerMap, staffMap]);

  // Apply interactive filters
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((row) => {
      if (startDate && row.date_key && row.date_key < startDate) return false;
      if (endDate && row.date_key && row.date_key > endDate) return false;
      if (typeFilter !== 'ALL' && row.type !== typeFilter) return false;
      if (customerFilter !== 'ALL' && row.customer_id !== customerFilter) return false;
      if (productFilter !== 'ALL' && row.product_code !== productFilter) return false;
      if (staffFilter !== 'ALL' && row.staff_id !== staffFilter) return false;
      if (q) {
        const hay = `${row.reference_no} ${row.customer_name} ${row.product_name} ${row.product_code} ${row.staff_name} ${row.reason} ${row.refund_method}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, startDate, endDate, typeFilter, customerFilter, productFilter, staffFilter, searchQuery]);

  // Reset pagination to page 1 whenever any filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [startDate, endDate, typeFilter, customerFilter, productFilter, staffFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safePage]);
  const renderedRows = isPrintingAll ? filteredRows : paginatedRows;

  const handlePrintAll = async () => {
    setIsPrintingAll(true);
    try {
      await new Promise((r) => setTimeout(r, 80));
      triggerPrintSection('printing-discount-refund-return');
    } finally {
      setIsPrintingAll(false);
    }
  };

  const handleDownloadPdfAll = async () => {
    setIsPrintingAll(true);
    try {
      await new Promise((r) => setTimeout(r, 80));
      await triggerDownloadPdf(
        'printing-discount-refund-return',
        `smartsales_discounts_refunds_returns_${new Date().toISOString().slice(0, 10)}.pdf`,
        true
      );
    } finally {
      setIsPrintingAll(false);
    }
  };

  // Totals calculated strictly from individual filtered transaction rows
  const totals = useMemo(() => {
    let totalDiscounts = 0;
    let totalRefunds = 0;
    let totalOriginal = 0;
    let totalFinal = 0;
    let totalQty = 0;
    let discountCount = 0;
    let refundReturnCount = 0;

    for (const r of filteredRows) {
      totalDiscounts += r.discount_amount;
      totalRefunds += r.refund_amount;
      totalOriginal += r.original_price;
      totalFinal += r.final_amount;
      totalQty += r.quantity;
      if (r.type === 'Discount') discountCount++;
      else refundReturnCount++;
    }

    return {
      totalDiscounts: round2(totalDiscounts),
      totalRefunds: round2(totalRefunds),
      totalOriginal: round2(totalOriginal),
      totalFinal: round2(totalFinal),
      totalQty: Math.round(totalQty * 1000) / 1000,
      discountCount,
      refundReturnCount,
    };
  }, [filteredRows]);

  const handleExportExcel = () => {
    const sym = getCurrencySymbol();
    const rows: Record<string, any>[] = filteredRows.map((r) => ({
      'Date & Time': r.date_time,
      'Receipt / Ref #': r.reference_no,
      'Type': r.type,
      'Customer ID': r.customer_id,
      'Customer Name': r.customer_name,
      'Product SKU': r.product_code,
      'Product Name': r.product_name,
      'Quantity': r.quantity,
      'Unit': r.unit,
      [`Original Amount (${sym})`]: r.original_price,
      [`Discount Allowed (${sym})`]: r.discount_amount,
      [`Final Amount (${sym})`]: r.final_amount,
      [`Refund Amount (${sym})`]: r.refund_amount,
      'Refund Method': r.refund_method,
      'Processed By': r.staff_name,
      'Reason / Remarks': r.reason,
    }));
    rows.push({
      'Date & Time': 'GRAND TOTALS',
      'Receipt / Ref #': `${filteredRows.length} Records`,
      'Type': `${totals.discountCount} Discounts / ${totals.refundReturnCount} Refunds-Returns`,
      'Customer ID': '',
      'Customer Name': '',
      'Product SKU': '',
      'Product Name': '',
      'Quantity': totals.totalQty,
      'Unit': '',
      [`Original Amount (${sym})`]: totals.totalOriginal,
      [`Discount Allowed (${sym})`]: totals.totalDiscounts,
      [`Final Amount (${sym})`]: totals.totalFinal,
      [`Refund Amount (${sym})`]: totals.totalRefunds,
      'Refund Method': '',
      'Processed By': '',
      'Reason / Remarks': '',
    });
    exportRowsToExcel(
      rows,
      `Discount_Refund_Return_Report_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'Discounts Refunds Returns'
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & Actions */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Tag className="w-5 h-5 text-amber-600" />
              <span>Discount, Refund &amp; Return Transaction Report</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Full transaction-level audit of every discount allowed, refund disbursed, and product returned.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 no-print">
            <button
              type="button"
              onClick={() => void handlePrintAll()}
              className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Report</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdfAll()}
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

        {/* Multi-Dimensional Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 no-print">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search receipt, reason..."
              className="w-full pl-8 pr-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:outline-none"
            />
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="px-2.5 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white text-slate-800"
          >
            <option value="ALL">All Types ({allRows.length})</option>
            <option value="Discount">Discounts Only</option>
            <option value="Refund">Full Refunds Only</option>
            <option value="Return">Partial Returns Only</option>
          </select>

          <select
            value={customerFilter}
            onChange={(e) => setCustomerFilter(e.target.value)}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white text-slate-800"
          >
            <option value="ALL">All Customers</option>
            <option value="Walk-in">Walk-in Customers</option>
            {customers.map((c) => (
              <option key={c.customer_id} value={c.customer_id}>
                {c.full_name} ({c.customer_id})
              </option>
            ))}
          </select>

          <select
            value={productFilter}
            onChange={(e) => setProductFilter(e.target.value)}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white text-slate-800"
          >
            <option value="ALL">All Products</option>
            {products.map((p) => (
              <option key={p.item_sn} value={p.item_sn}>
                {p.item_name} ({p.item_sn})
              </option>
            ))}
          </select>

          <select
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white text-slate-800"
          >
            <option value="ALL">All Staff</option>
            {employees.map((emp) => (
              <option key={emp.staff_id} value={emp.staff_id}>
                {emp.staff_name} ({emp.role})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              title="From Date"
              className="w-1/2 px-2 py-2 text-[11px] border border-slate-300 rounded-xl bg-white font-mono"
            />
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              title="To Date"
              className="w-1/2 px-2 py-2 text-[11px] border border-slate-300 rounded-xl bg-white font-mono"
            />
          </div>
        </div>
      </div>

      {/* Printable & On-Screen Table */}
      <div
        id="printable-discount-refund-return"
        className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {receiptSettings?.business_name || 'SMARTSALES LTD'} — DISCOUNT, REFUND &amp; RETURN LEDGER
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              Showing <strong>{filteredRows.length}</strong> individual transaction(s) • Period: {startDate || 'All Time'} to {endDate || 'Present'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
            <div className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
              Discounts: <strong>{getCurrencySymbol()}{totals.totalDiscounts.toLocaleString()}</strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900">
              Refunds/Returns: <strong>{getCurrencySymbol()}{totals.totalRefunds.toLocaleString()}</strong>
            </div>
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No discount, refund, or return transactions match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                <tr>
                  <th className="py-3 px-3">Date &amp; Time</th>
                  <th className="py-3 px-3">Receipt / Ref #</th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Customer</th>
                  <th className="py-3 px-3">Product &amp; Qty</th>
                  <th className="py-3 px-3 text-right">Orig / Final</th>
                  <th className="py-3 px-3 text-right">Discount</th>
                  <th className="py-3 px-3 text-right">Refund &amp; Channel</th>
                  <th className="py-3 px-3">Staff &amp; Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {renderedRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                      {row.date_time}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] font-bold text-slate-900">
                      {row.reference_no}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          row.type === 'Discount'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : row.type === 'Return'
                            ? 'bg-blue-50 text-blue-800 border-blue-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                        }`}
                      >
                        {row.type}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{row.customer_name}</div>
                      <div className="text-[10px] font-mono text-slate-400">{row.customer_id}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{row.product_name}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {row.product_code} • Qty: {row.quantity} {row.unit}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[11px]">
                      <div className="text-slate-500">
                        {getCurrencySymbol()}{row.original_price.toLocaleString()}
                      </div>
                      {row.type === 'Discount' && (
                        <div className="font-bold text-slate-900">
                          → {getCurrencySymbol()}{row.final_amount.toLocaleString()}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-700">
                      {row.discount_amount > 0 ? `${getCurrencySymbol()}${row.discount_amount.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono">
                      {row.refund_amount > 0 ? (
                        <>
                          <div className="font-bold text-rose-700">
                            {getCurrencySymbol()}{row.refund_amount.toLocaleString()}
                          </div>
                          <div className="text-[10px] text-slate-500">{row.refund_method}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-3 max-w-[200px]">
                      <div className="font-semibold text-slate-800">{row.staff_name}</div>
                      <div className="text-[10px] text-slate-500 truncate" title={row.reason}>
                        {row.reason}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-xs">
                <tr>
                  <td colSpan={5} className="py-3 px-3 text-slate-800">
                    TOTALS ({filteredRows.length} Transactions • Qty: {totals.totalQty})
                  </td>
                  <td className="py-3 px-3 text-right text-slate-800">
                    {getCurrencySymbol()}{totals.totalOriginal.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-amber-800">
                    {getCurrencySymbol()}{totals.totalDiscounts.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-rose-800">
                    {getCurrencySymbol()}{totals.totalRefunds.toLocaleString()}
                  </td>
                  <td className="py-3 px-3" />
                </tr>
              </tfoot>
            </table>
            {filteredRows.length > PAGE_SIZE && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 no-print">
                <span>
                  Showing <strong>{(safePage - 1) * PAGE_SIZE + 1}</strong>–
                  <strong>{Math.min(safePage * PAGE_SIZE, filteredRows.length)}</strong> of{' '}
                  <strong>{filteredRows.length}</strong> records
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="h-8 px-3 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-slate-100"
                  >
                    Previous
                  </button>
                  <span className="px-2 font-mono text-[11px]">
                    Page {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 px-3 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-slate-100"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
