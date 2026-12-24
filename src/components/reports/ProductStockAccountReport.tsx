/**
 * ProductStockAccountReport.tsx
 * Product Stock Account Report — Daily Transaction Details.
 *
 * Displays every stock movement for a selected product on its own separate line
 * (never merging multiple same-day transactions into a single summary row):
 *   Opening Balance + Additions - Stock Sold - Other Deductions + Returns = Closing Balance
 *
 * Combines exact forward-recorded rows from SQLite (`stock_movements`) with
 * reconstructed pre-upgrade historical transactions (from sales, refunds, purchase
 * order receipts, and reconciled cycle counts) while strictly avoiding double-counting
 * and surfacing a clear disclaimer whenever pre-upgrade reconstructed rows are shown.
 */
import React, { useState, useEffect, useMemo } from 'react';
import {
  Package,
  Printer,
  Download,
  FileSpreadsheet,
  Search,
  AlertTriangle,
  Calendar,
  RefreshCw,
} from 'lucide-react';
import { usePos } from '../../context/PosContext';
import { StockMovementRecord } from '../../types';
import { triggerPrintSection, triggerDownloadPdf } from '../../utils/printAndPdf';
import { exportRowsToExcel } from '../../utils/spreadsheet';

const round3 = (n: number): number => Math.round((Number(n) || 0) * 1000) / 1000;

const parseTimestampMs = (raw?: string): number => {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return parsed;
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return Date.parse(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T00:00:00Z`) || 0;
  return 0;
};

const toDateKey = (raw?: string): string => {
  if (!raw) return '';
  const m = raw.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) {
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    return `${y}-${mo}-${da}`;
  }
  return '';
};

const formatDisplayDateTime = (raw?: string): string => {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const ProductStockAccountReport: React.FC = () => {
  const { products, sales, refunds, purchaseOrders, cycleCounts, receiptSettings, salesMeta, ensureFullSalesHistory } = usePos();

  const [productSearch, setProductSearch] = useState('');
  const [selectedItemSn, setSelectedItemSn] = useState<string>(() => products[0]?.item_sn || '');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [recordedMovements, setRecordedMovements] = useState<StockMovementRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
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

  // Keep a valid product selected when catalog hydrates
  useEffect(() => {
    if (!selectedItemSn && products.length > 0) {
      setSelectedItemSn(products[0].item_sn);
    }
  }, [products, selectedItemSn]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.item_name.toLowerCase().includes(q) ||
        p.item_sn.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q))
    );
  }, [products, productSearch]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.item_sn === selectedItemSn) || products[0] || null,
    [products, selectedItemSn]
  );

  // Fetch exact recorded movements from SQLite whenever the selected product changes
  useEffect(() => {
    if (!selectedProduct?.item_sn) {
      setRecordedMovements([]);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    fetch(`/api/stock-movements?item_sn=${encodeURIComponent(selectedProduct.item_sn)}`)
      .then((res) => (res.ok ? res.json() : { movements: [] }))
      .then((data) => {
        if (!cancelled) {
          setRecordedMovements(Array.isArray(data?.movements) ? data.movements : []);
        }
      })
      .catch(() => {
        if (!cancelled) setRecordedMovements([]);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProduct?.item_sn, sales.length, refunds.length, purchaseOrders.length, cycleCounts.length]);

  // Merge exact SQLite stock_movements with reconstructed pre-upgrade transactions (zero double-counting)
  const { allLedgerRows, hasReconstructedRows } = useMemo(() => {
    if (!selectedProduct) {
      return { allLedgerRows: [] as StockMovementRecord[], hasReconstructedRows: false };
    }

    const sn = selectedProduct.item_sn;
    const unit = selectedProduct.product_measure_unit || 'units';

    // 1. Index already-recorded exact rows by (movement_type + reference_id) so we never double-count
    const recordedKeys = new Set<string>();
    const exactRows: StockMovementRecord[] = recordedMovements.map((m) => {
      recordedKeys.add(`${m.movement_type}::${m.reference_id}`);
      return { ...m, is_reconstructed: false };
    });

    // 2. Reconstruct pre-upgrade historical movements that were posted before stock_movements existed
    const reconstructed: StockMovementRecord[] = [];

    // 2a. Sales deductions
    for (const sale of sales) {
      const ref = sale.transaction_id;
      if (recordedKeys.has(`SALE::${ref}`)) continue;
      const items = Array.isArray(sale.items) && sale.items.length > 0
        ? sale.items
        : sale.item_sn
        ? [{ item_sn: sale.item_sn, item_name: sale.item_name || sn, quantity_sold: sale.quantity_sold || 0, conversion_factor: 1 }]
        : [];
      for (const it of items) {
        if (it.item_sn !== sn) continue;
        const factor = Number((it as any).conversion_factor) || 1;
        const baseQty = round3(Number((it as any).base_quantity_deducted) || (Number(it.quantity_sold) || 0) * factor);
        if (baseQty <= 0) continue;
        reconstructed.push({
          movement_id: `REC-SALE-${ref}-${sn}`,
          timestamp: sale.date_time,
          item_sn: sn,
          item_name: selectedProduct.item_name,
          movement_type: 'SALE',
          reference_id: ref,
          opening_balance: 0,
          additions: 0,
          stock_sold: baseQty,
          other_deductions: 0,
          returns_added: 0,
          closing_balance: 0,
          unit,
          staff_id: sale.staff_id,
          notes: `POS Sale (${sale.payment_method || 'Cash'}) [Pre-upgrade]`,
          is_reconstructed: true,
        });
      }
    }

    // 2b. Refund/Return restocks (shown as returns_added — never double-counted)
    for (const refRec of refunds) {
      const refId = refRec.refund_id;
      if (recordedKeys.has(`REFUND_RETURN::${refId}`)) continue;
      const rItems =
        Array.isArray(refRec.items) && refRec.items.length > 0
          ? refRec.items
          : refRec.item_sn
          ? [{ item_sn: refRec.item_sn, item_name: refRec.item_name, quantity_refunded: refRec.quantity_refunded }]
          : [];
      for (const rit of rItems) {
        if (rit.item_sn !== sn) continue;
        const factor = Number((rit as any).conversion_factor) || 1;
        const baseQty = round3(Number((rit as any).base_quantity_refunded) || (Number(rit.quantity_refunded) || 0) * factor);
        if (baseQty <= 0) continue;
        reconstructed.push({
          movement_id: `REC-REF-${refId}-${sn}`,
          timestamp: refRec.date_time,
          item_sn: sn,
          item_name: selectedProduct.item_name,
          movement_type: 'REFUND_RETURN',
          reference_id: refId,
          opening_balance: 0,
          additions: 0,
          stock_sold: 0,
          other_deductions: 0,
          returns_added: baseQty,
          closing_balance: 0,
          unit,
          staff_id: refRec.authorized_by || refRec.staff_id,
          notes: `Refund/Return restock (Orig: ${refRec.original_transaction_id || 'N/A'}) [Pre-upgrade]`,
          is_reconstructed: true,
        });
      }
    }

    // 2c. Purchase Order receiving_history additions
    for (const po of purchaseOrders) {
      const poRef = po.po_id;
      if (recordedKeys.has(`PURCHASE_RECEIPT::${poRef}`)) continue;
      const history = Array.isArray(po.receiving_history) ? po.receiving_history : [];
      if (history.length > 0) {
        history.forEach((h: any, idx: number) => {
          const hItems = Array.isArray(h.items) ? h.items : [];
          for (const hi of hItems) {
            if (hi.item_sn !== sn) continue;
            const qty = round3(Number(hi.quantity_received) || 0);
            if (qty <= 0) continue;
            reconstructed.push({
              movement_id: `REC-PO-${poRef}-${idx}-${sn}`,
              timestamp: h.received_date || po.order_date,
              item_sn: sn,
              item_name: selectedProduct.item_name,
              movement_type: 'PURCHASE_RECEIPT',
              reference_id: poRef,
              opening_balance: 0,
              additions: qty,
              stock_sold: 0,
              other_deductions: 0,
              returns_added: 0,
              closing_balance: 0,
              unit,
              staff_name: h.received_by || '',
              notes: `Goods received from PO ${poRef} [Pre-upgrade]`,
              is_reconstructed: true,
            });
          }
        });
      } else if (po.status === 'RECEIVED' || po.status === 'PARTIALLY_RECEIVED') {
        const poItems = Array.isArray(po.items) ? po.items : [];
        for (const pi of poItems) {
          if (pi.item_sn !== sn) continue;
          const qty = round3(Number(pi.received_qty ?? pi.ordered_qty) || 0);
          if (qty <= 0) continue;
          reconstructed.push({
            movement_id: `REC-PO-${poRef}-${sn}`,
            timestamp: po.order_date,
            item_sn: sn,
            item_name: selectedProduct.item_name,
            movement_type: 'PURCHASE_RECEIPT',
            reference_id: poRef,
            opening_balance: 0,
            additions: qty,
            stock_sold: 0,
            other_deductions: 0,
            returns_added: 0,
            closing_balance: 0,
            unit,
            notes: `Purchase Order ${poRef} [Pre-upgrade]`,
            is_reconstructed: true,
          });
        }
      }
    }

    // 2d. Reconciled Cycle Count adjustments
    for (const cc of cycleCounts) {
      if (cc.item_sn !== sn || !cc.adjusted) continue;
      if (recordedKeys.has(`CYCLE_COUNT_ADJUSTMENT::${cc.count_id}`)) continue;
      const diff = round3(Number(cc.discrepancy) || 0);
      if (Math.abs(diff) <= 0.0001) continue;
      reconstructed.push({
        movement_id: `REC-CC-${cc.count_id}-${sn}`,
        timestamp: cc.date_time,
        item_sn: sn,
        item_name: selectedProduct.item_name,
        movement_type: 'CYCLE_COUNT_ADJUSTMENT',
        reference_id: cc.count_id,
        opening_balance: 0,
        additions: diff > 0 ? diff : 0,
        stock_sold: 0,
        other_deductions: diff < 0 ? Math.abs(diff) : 0,
        returns_added: 0,
        closing_balance: 0,
        unit,
        staff_id: cc.staff_id,
        staff_name: cc.staff_name,
        notes: `${cc.reason || 'Cycle count adjustment'} [Pre-upgrade]`,
        is_reconstructed: true,
      });
    }

    // 3. Sort both lists chronologically
    reconstructed.sort((a, b) => parseTimestampMs(a.timestamp) - parseTimestampMs(b.timestamp));
    exactRows.sort((a, b) => parseTimestampMs(a.timestamp) - parseTimestampMs(b.timestamp));

    // 4. Back-calculate exact chained Opening & Closing balances for reconstructed rows so that
    //    the last reconstructed row's Closing Balance equals the first exact row's Opening Balance
    //    (or the product's current stock quantity if no exact rows exist yet).
    const anchorAfterReconstructed =
      exactRows.length > 0
        ? round3(exactRows[0].opening_balance)
        : round3(Number(selectedProduct.quantity) || 0);

    let runningEnd = anchorAfterReconstructed;
    for (let i = reconstructed.length - 1; i >= 0; i--) {
      const row = reconstructed[i];
      const netDelta = round3(row.additions - row.stock_sold - row.other_deductions + row.returns_added);
      const closing = round3(runningEnd);
      const opening = round3(closing - netDelta);
      row.opening_balance = opening;
      row.closing_balance = closing;
      runningEnd = opening;
    }

    // 5. Combine reconstructed (pre-upgrade) + exact forward-recorded rows chronologically
    const combined = [...reconstructed, ...exactRows];
    return {
      allLedgerRows: combined,
      hasReconstructedRows: reconstructed.length > 0,
    };
  }, [selectedProduct, recordedMovements, sales, refunds, purchaseOrders, cycleCounts]);

  // Apply date-range filter without breaking per-transaction opening/closing balances
  const visibleRows = useMemo(() => {
    if (!startDate && !endDate) return allLedgerRows;
    return allLedgerRows.filter((row) => {
      const key = toDateKey(row.timestamp);
      if (!key) return true;
      if (startDate && key < startDate) return false;
      if (endDate && key > endDate) return false;
      return true;
    });
  }, [allLedgerRows, startDate, endDate]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedItemSn, startDate, endDate]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return visibleRows.slice(start, start + PAGE_SIZE);
  }, [visibleRows, safePage]);
  const renderedRows = isPrintingAll ? visibleRows : paginatedRows;

  const handlePrintAll = async () => {
    setIsPrintingAll(true);
    try {
      await new Promise((r) => setTimeout(r, 80));
      triggerPrintSection('printing-product-stock-account');
    } finally {
      setIsPrintingAll(false);
    }
  };

  const handleDownloadPdfAll = async () => {
    setIsPrintingAll(true);
    try {
      await new Promise((r) => setTimeout(r, 80));
      await triggerDownloadPdf(
        'printing-product-stock-account',
        `smartsales_stock_account_${selectedProduct?.item_sn || 'product'}_${new Date().toISOString().slice(0, 10)}.pdf`,
        true
      );
    } finally {
      setIsPrintingAll(false);
    }
  };

  const totals = useMemo(() => {
    const opening = visibleRows.length > 0 ? visibleRows[0].opening_balance : round3(Number(selectedProduct?.quantity) || 0);
    const closing = visibleRows.length > 0 ? visibleRows[visibleRows.length - 1].closing_balance : round3(Number(selectedProduct?.quantity) || 0);
    let additions = 0;
    let stockSold = 0;
    let otherDeductions = 0;
    let returnsAdded = 0;
    for (const r of visibleRows) {
      additions += r.additions;
      stockSold += r.stock_sold;
      otherDeductions += r.other_deductions;
      returnsAdded += r.returns_added;
    }
    return {
      opening: round3(opening),
      additions: round3(additions),
      stockSold: round3(stockSold),
      otherDeductions: round3(otherDeductions),
      returnsAdded: round3(returnsAdded),
      closing: round3(closing),
    };
  }, [visibleRows, selectedProduct]);

  const handleExportExcel = () => {
    if (!selectedProduct) return;
    const rows = visibleRows.map((r) => ({
      'Date & Time': formatDisplayDateTime(r.timestamp),
      'Transaction / Reference #': r.reference_id || r.movement_id,
      'Movement Type': r.movement_type.replace(/_/g, ' '),
      'Opening Balance': r.opening_balance,
      'Additions': r.additions,
      'Less: Stock Sold': r.stock_sold,
      'Other Deductions': r.other_deductions,
      'Refunds / Returns (+Stock)': r.returns_added,
      'Closing Balance': r.closing_balance,
      'Unit': r.unit || selectedProduct.product_measure_unit || 'units',
      'Notes': r.notes || '',
      'Source': r.is_reconstructed ? 'Reconstructed (Pre-Upgrade)' : 'Exact Ledger',
    }));
    rows.push({
      'Date & Time': 'PERIOD TOTALS',
      'Transaction / Reference #': `${visibleRows.length} Transactions`,
      'Movement Type': selectedProduct.item_name,
      'Opening Balance': totals.opening,
      'Additions': totals.additions,
      'Less: Stock Sold': totals.stockSold,
      'Other Deductions': totals.otherDeductions,
      'Refunds / Returns (+Stock)': totals.returnsAdded,
      'Closing Balance': totals.closing,
      'Unit': selectedProduct.product_measure_unit || 'units',
      'Notes': 'Opening + Additions - Stock Sold - Other Deductions + Returns = Closing',
      'Source': '',
    });
    exportRowsToExcel(
      rows,
      `Stock_Account_${selectedProduct.item_sn}_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'Product Stock Account'
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Package className="w-5 h-5 text-emerald-600" />
              <span>Product Stock Account Report — Daily Transaction Details</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every individual stock transaction is listed separately with chained Opening and Closing balances.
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

        {/* Product & Date Filters */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2 border-t border-slate-100 no-print">
          <div className="md:col-span-3 relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder="Filter products..."
              className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            />
          </div>

          <div className="md:col-span-5">
            <select
              value={selectedProduct?.item_sn || ''}
              onChange={(e) => setSelectedItemSn(e.target.value)}
              className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {filteredProducts.map((p) => (
                <option key={p.item_sn} value={p.item_sn}>
                  {p.item_name} ({p.item_sn}) — Current Stock: {round3(p.quantity)} {p.product_measure_unit || 'units'}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <div className="flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                title="Start Date"
                className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white font-mono"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              title="End Date"
              className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-xl bg-white font-mono"
            />
          </div>
        </div>

        {/* Pre-Upgrade Historical Reconstruction Disclaimer */}
        {hasReconstructedRows && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>Historical Pre-Upgrade Reconstruction Note:</strong> Rows marked <em>Pre-upgrade</em> were reconstructed from historical sales, refunds, purchase order receipts, and reconciled cycle counts recorded prior to enabling the live per-transaction stock ledger. Any manual stock edits made before the upgrade were not individually logged; all transactions from this version onward are captured with exact real-time opening and closing balances.
            </div>
          </div>
        )}
      </div>

      {/* Printable & On-Screen Stock Account Table */}
      <div
        id="printable-product-stock-account"
        className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden"
      >
        {/* Print-Visible Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {receiptSettings?.business_name || 'SMARTSALES LTD'} — PRODUCT STOCK ACCOUNT LEDGER
            </div>
            <h4 className="text-sm font-black text-slate-900 mt-0.5">
              {selectedProduct ? `${selectedProduct.item_name} (${selectedProduct.item_sn})` : 'Select a product'}
            </h4>
            <p className="text-[11px] text-slate-500">
              Period: {startDate || 'Beginning'} to {endDate || 'Present'} • {visibleRows.length} Individual Transaction(s)
            </p>
          </div>
          {selectedProduct && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
              <div className="px-3 py-1.5 rounded-xl bg-white border border-slate-200">
                <span className="text-slate-500">Opening: </span>
                <strong className="text-slate-900">{totals.opening}</strong>
              </div>
              <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-emerald-700">Closing: </span>
                <strong className="text-emerald-900">
                  {totals.closing} {selectedProduct.product_measure_unit || 'units'}
                </strong>
              </div>
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-emerald-600" />
            <span>Loading stock movement ledger...</span>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500">
            No stock transactions found for this product in the selected date range.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-bold tracking-wider border-b border-slate-200">
                <tr>
                  <th className="py-3 px-3">Date &amp; Time</th>
                  <th className="py-3 px-3">Transaction / Ref #</th>
                  <th className="py-3 px-3 text-right">Opening Balance</th>
                  <th className="py-3 px-3 text-right">Additions</th>
                  <th className="py-3 px-3 text-right">Less: Stock Sold</th>
                  <th className="py-3 px-3 text-right">Refunds / Returns</th>
                  <th className="py-3 px-3 text-right">Closing Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {renderedRows.map((row) => (
                  <tr key={row.movement_id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                      {formatDisplayDateTime(row.timestamp)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-bold text-slate-900">{row.reference_id || row.movement_id}</div>
                      <div className="text-[10px] text-slate-500 flex items-center gap-1.5 flex-wrap">
                        <span>{row.movement_type.replace(/_/g, ' ')}</span>
                        {row.notes && <span>• {row.notes}</span>}
                        {row.is_reconstructed && (
                          <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-semibold">
                            Pre-upgrade
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                      {row.opening_balance}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700">
                      {row.additions > 0 ? `+${row.additions}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-rose-700">
                      {row.stock_sold > 0
                        ? `-${row.stock_sold}`
                        : row.other_deductions > 0
                        ? `-${row.other_deductions} (Adj)`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-blue-700">
                      {row.returns_added > 0 ? `+${row.returns_added}` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-black text-slate-950">
                      {row.closing_balance}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-xs">
                <tr>
                  <td colSpan={2} className="py-3 px-3 text-slate-800">
                    TOTALS ({visibleRows.length} Transactions)
                  </td>
                  <td className="py-3 px-3 text-right text-slate-800">{totals.opening}</td>
                  <td className="py-3 px-3 text-right text-emerald-800">+{totals.additions}</td>
                  <td className="py-3 px-3 text-right text-rose-800">
                    -{round3(totals.stockSold + totals.otherDeductions)}
                  </td>
                  <td className="py-3 px-3 text-right text-blue-800">+{totals.returnsAdded}</td>
                  <td className="py-3 px-3 text-right text-slate-950">{totals.closing}</td>
                </tr>
              </tfoot>
            </table>
            {visibleRows.length > PAGE_SIZE && (
              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 no-print">
                <span>
                  Showing <strong>{(safePage - 1) * PAGE_SIZE + 1}</strong>–
                  <strong>{Math.min(safePage * PAGE_SIZE, visibleRows.length)}</strong> of{' '}
                  <strong>{visibleRows.length}</strong> transactions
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
