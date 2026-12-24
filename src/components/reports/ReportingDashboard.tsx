/**
 * ReportingDashboard.tsx
 *
 * Executive Report & Profit or Loss (P&L) dashboard for SmartSales POS.
 *
 * Provides period-scoped financial and operational intelligence including:
 * - Accrual P&L metrics (retail gross sales, discounts, refunds, net sales,
 *   historical COGS, gross profit, and conversion margin)
 * - Liquid payment channel reconciliation (Cash, Bank Transfer, POS Terminal,
 *   Split Tender, Credit/Pay Later down payments, and past debt recoveries)
 * - Live Accounts Receivable portfolio and periodic credit movement tracking
 * - Interactive visual analytics (revenue vs. profit trend line chart,
 *   category profit donut chart, and 6-step cash flow & margin waterfall)
 * - Product Profitability & Cost-Floor Risk Matrix with margin tier filtering
 * - Cashier performance leaderboard, shift handover balancing, and POS
 *   terminal / commercial bank account settlement audits
 * - Real-time inventory expiry and low-stock reorder alerts
 * - Searchable itemized sales ledger and physical stock count discrepancy audit
 * - Dedicated printable / PDF / Excel export sheets
 */
import React, { useState, useMemo, useDeferredValue, useEffect } from 'react';
import { usePos } from '../../context/PosContext';
import { exportRowsToExcel } from '../../utils/spreadsheet';
import { triggerPrintSection, triggerDownloadPdf } from '../../utils/printAndPdf';
import { ActionMenu } from '../common/ActionMenu';
import { 
  TrendingUp, 
  TrendingDown,
  DollarSign, 
  ShoppingBag, 
  AlertTriangle, 
  Award, 
  Printer,
  Download, 
  Calendar, 
  Users, 
  CreditCard,
  CheckCircle2,
  Package,
  Clock,
  Database,
  RefreshCw,
  Banknote,
  Building2,
  Split,
  Layers,
  FileSpreadsheet,
  ShieldCheck,
  RotateCcw,
  Tag,
  PieChart,
  BarChart3,
  ArrowUpRight,
  ArrowDownRight,
  Sparkles,
  Percent,
  ChevronRight,
  Activity
} from 'lucide-react';

import { getCurrencySymbol } from '../../utils/currency';
import { ProductStockAccountReport } from './ProductStockAccountReport';
import { DiscountRefundReturnReport } from './DiscountRefundReturnReport';
import { VatReport } from './VatReport';
/** Props accepted by the ReportingDashboard component. */
interface ReportingDashboardProps {
  /** Optional callback triggered from low-stock alerts to open a quick reorder PO for a supplier and SKU. */
  onQuickReorder?: (supplierId: string, itemSn: string) => void;
}

/** Supported reporting period presets used to filter dashboard metrics and print exports. */
export type ReportDateRange = 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'custom' | 'all';

/**
 * Renders the Executive Report & Profit or Loss (P&L) dashboard along with
 * dedicated print/PDF layouts for executive audits, profitability matrices,
 * and stock count discrepancy reports.
 */
export const ReportingDashboard: React.FC<ReportingDashboardProps> = ({ onQuickReorder }) => {
  // Pull transactional ledgers, inventory catalog, staff, terminals, receivables, and sync state from PosContext
  const { 
    products, 
    sales, 
    refunds,
    voidedOrders,
    cycleCounts,
    customers, 
    employees, 
    suppliers,
    posTerminals,
    cashTransfers,
    customerDebtRepayments,
    getCashierDrawerSummary,
    syncStatus,
    lastSyncTime,
    serverVersion,
    forceSync,
    salesMeta,
    isLoadingFullSalesHistory,
    ensureFullSalesHistory,
  } = usePos();

  /** Formats a Date instance as a local-timezone YYYY-MM-DD key to prevent UTC day-boundary drift. */
  const getLocalDateString = (d: Date = new Date()): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  // Active reporting view tab: Executive P&L (default), Discount/Refund/Return Ledger, or Product Stock Account Ledger
  const [activeReportView, setActiveReportView] = useState<'EXECUTIVE' | 'DISCOUNT_REFUND_RETURN' | 'PRODUCT_STOCK_ACCOUNT' | 'VAT_REPORT'>('EXECUTIVE');

  // Active reporting period filter state (defaults to Today; custom range defaults to month-to-date)
  const [dateRange, setDateRange] = useState<ReportDateRange>('today');
  const deferredDateRange = useDeferredValue(dateRange);
  const [selectedQuarter, setSelectedQuarter] = useState<number>(() => Math.floor(new Date().getMonth() / 3) + 1);
  const [selectedQuarterYear, setSelectedQuarterYear] = useState<number>(() => new Date().getFullYear());
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => {
    return getLocalDateString(new Date());
  });

  // Automatically load full historical sales archive when a filter reaches older than the 180-day startup window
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

  // Interactive chart hover states, profitability tier filter, and itemized sales ledger controls
  const [hoveredTrendIndex, setHoveredTrendIndex] = useState<number | null>(null);
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const [marginFilter, setMarginFilter] = useState<'all' | 'champions' | 'risks'>('all');
  const [salesSearchQuery, setSalesSearchQuery] = useState('');
  const deferredSalesSearch = useDeferredValue(salesSearchQuery);
  const [salesPaymentFilter, setSalesPaymentFilter] = useState<string>('All');
  const [salesSortOrder, setSalesSortOrder] = useState<'desc' | 'asc'>('desc');
  const [salesLedgerPage, setSalesLedgerPage] = useState<number>(1);
  const SALES_PAGE_SIZE = 50;
  // Dedicated Payment & Collection Reports (Bank / POS / Transfer / Statement) and Product Sales Report filters
  const [paymentReportTab, setPaymentReportTab] = useState<'Bank' | 'POS' | 'Transfer' | 'Statement'>('Bank');
  const [paymentReportSearch, setPaymentReportSearch] = useState('');
  const deferredPaymentSearch = useDeferredValue(paymentReportSearch);
  const [statementChannelFilter, setStatementChannelFilter] = useState<'All' | 'Cash' | 'POS' | 'Transfer' | 'Bank Deposit'>('All');
  const [selectedProductSalesSn, setSelectedProductSalesSn] = useState<string>('ALL');

  // Reset Itemized Sales Ledger to page 1 whenever date, payment, or search filters change
  useEffect(() => {
    setSalesLedgerPage(1);
  }, [dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate, salesPaymentFilter, deferredSalesSearch, salesSortOrder]);

  // O(1) Staff & Customer lookup maps (eliminates repeated O(N) .find() scans inside tables and filters)
  const employeeByIdMap = useMemo(() => new Map(employees.map(e => [e.staff_id, e])), [employees]);
  const customerByIdMap = useMemo(() => new Map(customers.map(c => [c.customer_id, c])), [customers]);

  // Robust helper to extract comparable YYYY-MM-DD from various date formats:
  // - ISO: "2026-10-02T00:41:44.123Z" or "2026-10-02 00:41:44"
  // - US format: "10/02/2026, 12:45 AM" or "10/02/2026"
  // - UK format: "02/10/2026 00:45"
  const extractDateKey = (dateTimeStr?: string | null): string => {
    if (!dateTimeStr || typeof dateTimeStr !== 'string') return '';
    const trimmed = dateTimeStr.trim();
    if (!trimmed) return '';

    // 1. ISO format (YYYY-MM-DD...)
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      const y = isoMatch[1];
      const m = isoMatch[2].padStart(2, '0');
      const d = isoMatch[3].padStart(2, '0');
      return `${y}-${m}-${d}`;
    }

    // 2. Slash format: "MM/DD/YYYY" or "DD/MM/YYYY"
    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (slashMatch) {
      const part1 = parseInt(slashMatch[1], 10);
      const part2 = parseInt(slashMatch[2], 10);
      const y = slashMatch[3];
      // If first part > 12, it must be DD/MM/YYYY
      if (part1 > 12) {
        const m = String(part2).padStart(2, '0');
        const d = String(part1).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
      // Standard US MM/DD/YYYY (generated by toLocaleString('en-US'))
      const m = String(part1).padStart(2, '0');
      const d = String(part2).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }

    // 3. Fallback: Parse via Date object
    try {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
      }
    } catch {}

    const cleanFirst = trimmed.split(/[\s,T]+/)[0];
    return cleanFirst || '';
  };

  // Precompute active date-range boundaries ONCE per filter change (eliminates 45,000+ `new Date()` calls)
  const activeDateBounds = useMemo(() => {
    const activeRange = deferredDateRange;
    if (activeRange === 'all') return { startKey: null as string | null, endKey: null as string | null };
    const todayDate = new Date();
    const todayKey = getLocalDateString(todayDate);
    if (activeRange === 'today') return { startKey: todayKey, endKey: todayKey };
    if (activeRange === 'yesterday') {
      const yDate = new Date(todayDate);
      yDate.setDate(yDate.getDate() - 1);
      const yKey = getLocalDateString(yDate);
      return { startKey: yKey, endKey: yKey };
    }
    if (activeRange === 'week') {
      const wDate = new Date(todayDate);
      wDate.setDate(wDate.getDate() - 6);
      return { startKey: getLocalDateString(wDate), endKey: todayKey };
    }
    if (activeRange === 'month') {
      const prefix = todayKey.slice(0, 7);
      return { startKey: `${prefix}-01`, endKey: `${prefix}-31` };
    }
    if (activeRange === 'quarter') {
      const qStartMonth = (selectedQuarter - 1) * 3;
      const qStart = new Date(selectedQuarterYear, qStartMonth, 1);
      const qEnd = new Date(selectedQuarterYear, qStartMonth + 3, 0);
      return { startKey: getLocalDateString(qStart), endKey: getLocalDateString(qEnd) };
    }
    if (activeRange === 'custom') {
      return { startKey: customStartDate || null, endKey: customEndDate || null };
    }
    return { startKey: null, endKey: null };
  }, [deferredDateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  /**
   * Fast O(1) date-range check using precomputed `activeDateBounds` (zero Date allocations per row).
   */
  const matchesDateRange = (dateStr?: string | null) => {
    if (deferredDateRange === 'all') return true;
    if (!dateStr) return false;
    const dateKey = extractDateKey(dateStr);
    if (!dateKey) return false;
    if (activeDateBounds.startKey && dateKey < activeDateBounds.startKey) return false;
    if (activeDateBounds.endKey && dateKey > activeDateBounds.endKey) return false;
    return true;
  };

  // Pre-index all sales ONCE when `sales` changes (precomputes dateKey, numeric sortTs, formattedDate, and names)
  // Eliminates ~760,000 `new Date()` calls during filter switching and sorting!
  const indexedSales = useMemo(() => {
    const dtFmt = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    const list = sales.map(sale => {
      const rawDate = sale.date_time || (sale as any).timestamp || '';
      const dateKey = (sale as any).date_key || extractDateKey(rawDate);
      const parsedMs = Number((sale as any).sort_ts) || (rawDate ? (new Date(rawDate).getTime() || 0) : 0);
      const formattedDate = parsedMs > 0 ? dtFmt.format(new Date(parsedMs)) : (rawDate || '—');
      const cashierName = (sale as any).staff_name || employeeByIdMap.get(sale.staff_id)?.staff_name || sale.staff_id || '—';
      const customerName = (sale as any).customer_name || (sale.customer_id && sale.customer_id !== 'Walk-in' ? customerByIdMap.get(sale.customer_id)?.full_name : undefined) || 'Walk-in Customer';
      const itemCount = Array.isArray(sale.items)
        ? sale.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_sold ?? it.quantity) || 1), 0)
        : 1;
      const searchBlob = `${(sale as any).invoice_number || ''} ${sale.transaction_id || ''} ${cashierName} ${customerName}`.toLowerCase();
      return { sale, dateKey, sortTs: parsedMs, formattedDate, cashierName, customerName, itemCount, searchBlob };
    });
    list.sort((a, b) => b.sortTs - a.sortTs);
    return list;
  }, [sales, employeeByIdMap, customerByIdMap]);

  const indexedSaleById = useMemo(
    () => new Map(indexedSales.map(item => [item.sale.transaction_id, item])),
    [indexedSales]
  );

  // Period-scoped sales filtered by the precomputed date bounds (already sorted newest-first in O(N) with zero Date parsing!)
  const relevantSales = useMemo(() => {
    if (deferredDateRange === 'all') return indexedSales.map(i => i.sale);
    const { startKey, endKey } = activeDateBounds;
    const out: typeof sales = [];
    for (let i = 0; i < indexedSales.length; i++) {
      const entry = indexedSales[i];
      if (!entry.dateKey) continue;
      if (startKey && entry.dateKey < startKey) continue;
      if (endKey && entry.dateKey > endKey) continue;
      out.push(entry.sale);
    }
    return out;
  }, [indexedSales, dateRange, activeDateBounds]);

  // Itemized Sales Ledger rows filtered by payment channel and deferred search query (zero Date parsing or re-sorting!)
  const sortedSalesReport = useMemo(() => {
    const q = deferredSalesSearch.trim().toLowerCase();
    const filtered = relevantSales.filter(sale => {
      if (salesPaymentFilter !== 'All') {
        if (salesPaymentFilter === 'Split') {
          if (!(Array.isArray(sale.payment_splits) && sale.payment_splits.length > 0)) {
            return false;
          }
        } else if (sale.payment_method !== salesPaymentFilter) {
          return false;
        }
      }
      if (!q) return true;
      const meta = indexedSaleById.get(sale.transaction_id);
      return meta ? meta.searchBlob.includes(q) : false;
    });
    return salesSortOrder === 'desc' ? filtered : [...filtered].reverse();
  }, [relevantSales, deferredSalesSearch, salesPaymentFilter, salesSortOrder, indexedSaleById]);

  // Filtered refunds based on selected date range
  const relevantRefunds = useMemo(() => {
    if (dateRange === 'all') return refunds;
    return refunds.filter(r => matchesDateRange(r.date_time || (r as any).timestamp));
  }, [refunds, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Stock Count Discrepancy & Shrinkage Audit (period-scoped physical vs. system inventory variances)
  // Computes per-item unit/cost variances (falling back to current catalog cost) and aggregates shortages vs. surpluses
  const stockDiscrepancyReport = useMemo(() => {
    const prodMap = new Map(products.map(p => [p.item_sn, p]));
    const periodAll = (cycleCounts || [])
      .filter(c => dateRange === 'all' || matchesDateRange(c.date_time))
      .map(c => {
        const prod = prodMap.get(c.item_sn);
        const sysQty = Math.round((Number(c.system_qty) || 0) * 1000) / 1000;
        const phyQty = Math.round((Number(c.counted_qty) || 0) * 1000) / 1000;
        const disc = Math.round((c.discrepancy !== undefined ? Number(c.discrepancy) : (phyQty - sysQty)) * 1000) / 1000;
        const unitCost = typeof c.unit_cost === 'number' && c.unit_cost > 0 ? c.unit_cost : (Number(prod?.item_cost) || 0);
        const varianceCost = typeof c.variance_cost === 'number' && (c.unit_cost ?? 0) > 0
          ? c.variance_cost
          : Math.round(disc * unitCost * 100) / 100;
        return {
          ...c,
          system_qty: sysQty,
          counted_qty: phyQty,
          discrepancy: disc,
          abs_discrepancy: Math.round(Math.abs(disc) * 1000) / 1000,
          unit_cost: unitCost,
          variance_cost: varianceCost,
          product_category: c.product_category || prod?.product_category || 'General',
        };
      });

    const discrepancies = periodAll.filter(r => r.discrepancy !== 0);
    const shortages = discrepancies.filter(r => r.discrepancy < 0);
    const surpluses = discrepancies.filter(r => r.discrepancy > 0);
    const totalShortageCost = Math.round(shortages.reduce((s, r) => s + Math.abs(r.variance_cost), 0));
    const totalSurplusCost = Math.round(surpluses.reduce((s, r) => s + Math.abs(r.variance_cost), 0));
    const netVarianceCost = Math.round(discrepancies.reduce((s, r) => s + r.variance_cost, 0));
    const totalSystem = Math.round(discrepancies.reduce((s, r) => s + r.system_qty, 0) * 1000) / 1000;
    const totalCounted = Math.round(discrepancies.reduce((s, r) => s + r.counted_qty, 0) * 1000) / 1000;
    const netQty = Math.round(discrepancies.reduce((s, r) => s + r.discrepancy, 0) * 1000) / 1000;
    const absQty = Math.round(discrepancies.reduce((s, r) => s + r.abs_discrepancy, 0) * 1000) / 1000;

    return {
      totalAudited: periodAll.length,
      discrepancies,
      shortageCount: shortages.length,
      surplusCount: surpluses.length,
      totalShortageCost,
      totalSurplusCost,
      netVarianceCost,
      totalSystem,
      totalCounted,
      netQty,
      absQty,
    };
  }, [cycleCounts, products, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Filtered voided orders based on selected date range
  const relevantVoidedOrders = useMemo(() => {
    if (dateRange === 'all') return voidedOrders;
    return voidedOrders.filter(v => matchesDateRange(v.date_time || (v as any).voided_at || (v as any).timestamp));
  }, [voidedOrders, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Filtered debt repayments based on selected date range
  const relevantDebtRepayments = useMemo(() => {
    if (dateRange === 'all') return customerDebtRepayments;
    return customerDebtRepayments.filter(r => matchesDateRange(r.date_time));
  }, [customerDebtRepayments, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Fast lookup maps for unified P&L, COGS, and bulk-to-base unit resolution across all report sections
  const productBySnMap = useMemo(() => new Map(products.map(p => [p.item_sn, p])), [products]);
  const saleByTxIdMap = useMemo(() => new Map(sales.map(s => [s.transaction_id, s])), [sales]);

  /**
   * Resolves a sold or refunded line item's quantity in BASE units (KG/PCS) so `Volume Sold`
   * always matches `Volume Available` and never mixes raw carton counts with loose weights.
   */
  const resolveBaseQuantity = (
    qty: number,
    item: any,
    prod: any
  ): number => {
    const rawQty = Number(qty) || 0;
    if (rawQty <= 0) return 0;
    const explicitBase = Number(item?.base_quantity_deducted ?? item?.base_quantity_refunded) || 0;
    if (explicitBase > 0) return explicitBase;
    const explicitFactor = Number(item?.conversion_factor) || 0;
    if (explicitFactor > 1) return rawQty * explicitFactor;
    // Detect historical bulk/carton lines where conversion_factor was not stored on the line item
    const prodFactor = Number(prod?.conversion_factor) || 1;
    if (prod && prodFactor > 1) {
      const bulkSell = Number(prod.bulk_selling_price) || ((Number(prod.selling_price) || 0) * prodFactor);
      const bulkCost = Number(prod.bulk_item_cost) || ((Number(prod.item_cost) || 0) * prodFactor);
      const linePrice = Number(item?.unit_price) || 0;
      const lineCost = Number(item?.cost_price ?? item?.item_cost) || 0;
      const looksLikeBulk =
        item?.unit_type === 'BULK' ||
        (bulkSell > 0 && linePrice >= bulkSell * 0.75) ||
        (bulkCost > 0 && lineCost >= bulkCost * 0.75);
      if (looksLikeBulk) {
        return rawQty * prodFactor;
      }
    }
    return rawQty;
  };

  /**
   * Resolves the authoritative unit cost for a sold line item (prioritizing the historical
   * sale-time `cost_price` snapshot over current catalog cost or 60% fallback).
   */
  const resolveSaleLineUnitCost = (item: any, prod: any): number => {
    if (typeof item?.cost_price === 'number' && item.cost_price > 0) return item.cost_price;
    if (prod && typeof prod.item_cost === 'number' && prod.item_cost > 0) {
      const prodFactor = Number(prod.conversion_factor) || 1;
      const bulkSell = Number(prod.bulk_selling_price) || ((Number(prod.selling_price) || 0) * prodFactor);
      if (prodFactor > 1 && (item?.unit_type === 'BULK' || (bulkSell > 0 && (Number(item?.unit_price) || 0) >= bulkSell * 0.75))) {
        return Number(prod.bulk_item_cost) || (prod.item_cost * prodFactor);
      }
      return prod.item_cost;
    }
    return (Number(item?.unit_price) || 0) * 0.6;
  };

  /**
   * Resolves the authoritative unit cost for a refunded line item.
   * Prioritizes the ORIGINAL sale line's `cost_price` snapshot so carton/bulk refunds
   * (including historical ones where `item_cost` fell back to 1-KG cost) reverse exact carton COGS.
   */
  const resolveRefundLineUnitCost = (refItem: any, origSale: any, prod: any): number => {
    const refUnitPrice = Number(refItem?.unit_price) || 0;
    if (origSale && Array.isArray(origSale.items) && origSale.items.length > 0) {
      const matchedOrig =
        origSale.items.find(
          (i: any) => i.item_sn === refItem.item_sn && refUnitPrice > 0 && Math.abs((Number(i.unit_price) || 0) - refUnitPrice) < Math.max(1, refUnitPrice * 0.05)
        ) || origSale.items.find((i: any) => i.item_sn === refItem.item_sn);
      if (matchedOrig && typeof matchedOrig.cost_price === 'number' && matchedOrig.cost_price > 0) {
        return matchedOrig.cost_price;
      }
    }
    // Fallback for standalone/bulk refund lines without an original sale match
    const prodFactor = Number(prod?.conversion_factor) || 1;
    const bulkSell = prod ? (Number(prod.bulk_selling_price) || ((Number(prod.selling_price) || 0) * prodFactor)) : 0;
    const isBulkRefund = Boolean(
      prod && prodFactor > 1 && (
        refItem?.unit_type === 'BULK' ||
        (Number(refItem?.conversion_factor) || 1) > 1 ||
        (bulkSell > 0 && refUnitPrice >= bulkSell * 0.75)
      )
    );
    if (isBulkRefund && prod) {
      const bulkCost = Number(prod.bulk_item_cost) || ((Number(prod.item_cost) || 0) * prodFactor);
      if (bulkCost > 0) return bulkCost;
    }
    if (typeof refItem?.item_cost === 'number' && refItem.item_cost > 0) return refItem.item_cost;
    if (prod && typeof prod.item_cost === 'number' && prod.item_cost > 0) return prod.item_cost;
    return refUnitPrice > 0 ? refUnitPrice * 0.6 : 2500;
  };

  /**
   * Resolves post-discount net revenue for every line item in a sale.
   * Uses exact line-level `net_amount` / `discount_amount` when recorded (manual per-product discounts),
   * and falls back to proportional allocation of `sale.final_amount` for historical order-level discounts.
   */
  const getSaleLineNetRevenues = (sale: any): number[] => {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const rawRevs = items.map((it: any) => Number(it.total_amount) || ((Number(it.unit_price) || 0) * (Number(it.quantity_sold) || 0)));
    const hasExplicitLineDiscounts = items.some((it: any) => (Number(it.discount_amount) || 0) > 0 || it.net_amount !== undefined);
    if (hasExplicitLineDiscounts) {
      const lineNets = items.map((it: any, idx: number) => {
        if (it.net_amount !== undefined) return Math.max(0, Number(it.net_amount) || 0);
        return Math.max(0, rawRevs[idx] - (Number(it.discount_amount) || 0));
      });
      const netSum = lineNets.reduce((s: number, v: number) => s + v, 0);
      const targetNet = Number(sale.final_amount) || 0;
      if (netSum > 0 && Math.abs(netSum - targetNet) > 0.01) {
        const extraScale = targetNet / netSum;
        return lineNets.map((v: number) => v * extraScale);
      }
      return lineNets;
    }
    const rawSum = rawRevs.reduce((s: number, v: number) => s + v, 0);
    const targetNet = Number(sale.final_amount) || 0;
    if (rawSum <= 0) return rawRevs;
    if (Math.abs(rawSum - targetNet) <= 0.01) return rawRevs;
    const factor = targetNet / rawSum;
    return rawRevs.map((v: number) => v * factor);
  };

  /**
   * Returns per-line inclusive VAT amounts snapshotted on a sale's items so Category,
   * Product Matrix, and Trend breakdowns match Top KPI Card 5 (Ex-VAT Gross Profit) 100%.
   */
  const getSaleLineVatAmounts = (sale: any): number[] => {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const lineVats = items.map((it: any) => Math.max(0, Number(it.vat_amount) || 0));
    const vatSum = lineVats.reduce((s: number, v: number) => s + v, 0);
    const headerVat = typeof sale.total_vat_amount === 'number' ? Math.max(0, Number(sale.total_vat_amount) || 0) : 0;
    if (vatSum <= 0 && headerVat > 0 && items.length > 0) {
      const lineNets = getSaleLineNetRevenues(sale);
      const netSum = lineNets.reduce((s: number, v: number) => s + v, 0);
      if (netSum > 0) {
        return lineNets.map((v: number) => (v / netSum) * headerVat);
      }
    }
    return lineVats;
  };

  /**
   * Returns per-line VAT reversed amounts for a refund's items (falling back to proportional
   * header allocation if only `refund.total_vat_reversed` is populated).
   */
  const getRefundLineVatReversed = (ref: any, refItems: any[]): number[] => {
    const lineVats = refItems.map((it: any) => Math.max(0, Number(it.vat_reversed_amount) || 0));
    const vatSum = lineVats.reduce((s: number, v: number) => s + v, 0);
    const headerVat = typeof ref.total_vat_reversed === 'number' ? Math.max(0, Number(ref.total_vat_reversed) || 0) : 0;
    if (vatSum <= 0 && headerVat > 0 && refItems.length > 0) {
      const lineAmts = refItems.map((it: any) => Math.max(0, Number(it.refund_amount) || 0));
      const amtSum = lineAmts.reduce((s: number, v: number) => s + v, 0);
      if (amtSum > 0) {
        return lineAmts.map((v: number) => (v / amtSum) * headerVat);
      }
      return refItems.map(() => headerVat / refItems.length);
    }
    return lineVats;
  };

  // Executive P&L Financial Calculations (accrual basis) with Dynamic Discount & Refund Deductions:
  // - Retail Gross Sales -> minus Discounts -> Gross Invoiced Sales -> minus Refunds -> Net Revenue
  // - Uses the exact same cost and base-unit resolvers as the Product Matrix & Category Breakdown
  const { 
    retailGrossSales,
    totalDiscountsGiven,
    discountedSalesCount,
    discountPercentageOfSales,
    totalGrossRevenue, 
    totalRefundAmount, 
    totalRefundCount, 
    netRevenue, 
    totalGrossCogs, 
    returnedCogs, 
    netCogs, 
    grossProfit, 
    profitMargin, 
    grossQuantitySold, 
    returnedQuantity, 
    netQuantitySold, 
    averageOrderValue,
    periodVatCollected,
    periodVatReversed,
    netVatPayable,
    netRevenueExVat,
  } = useMemo(() => {
    let retailGross = 0;
    let totalDiscounts = 0;
    let discountedCount = 0;
    let grossRev = 0;
    let grossCogs = 0;
    let grossQty = 0;
    let vatCollected = 0;

    // Step 1: Accumulate retail gross sales, discounts, invoiced turnover, gross COGS, and base-unit volume
    relevantSales.forEach(sale => {
      const disc = Number(sale.discount_applied) || 0;
      const finalAmt = Number(sale.final_amount) || 0;
      const totalAmt = Number(sale.total_amount) || (finalAmt + disc);

      retailGross += totalAmt;
      totalDiscounts += disc;
      if (disc > 0) discountedCount += 1;
      grossRev += finalAmt;
      if (typeof sale.total_vat_amount === 'number') {
        vatCollected += Number(sale.total_vat_amount) || 0;
      } else if (Array.isArray(sale.items)) {
        sale.items.forEach(it => { vatCollected += Number(it.vat_amount) || 0; });
      }
      
      if (sale.items && sale.items.length > 0) {
        sale.items.forEach(item => {
          const prod = productBySnMap.get(item.item_sn);
          grossQty += resolveBaseQuantity(item.quantity_sold, item, prod);
          const unitCost = resolveSaleLineUnitCost(item, prod);
          grossCogs += unitCost * item.quantity_sold;
        });
      } else {
        const itemQty = sale.quantity_sold ?? 0;
        const prod = sale.item_sn ? productBySnMap.get(sale.item_sn) : undefined;
        grossQty += resolveBaseQuantity(itemQty, sale, prod);
        const unitCost = prod && typeof prod.item_cost === 'number' && prod.item_cost > 0
          ? prod.item_cost
          : (sale.unit_price ? sale.unit_price * 0.6 : 2500);
        grossCogs += unitCost * itemQty;
      }
    });

    let refAmount = 0;
    let retCogs = 0;
    let retQty = 0;
    let vatReversed = 0;

    // Step 2: Accumulate refund amounts, restocked base quantities, and reversed COGS for returned items
    relevantRefunds.forEach(ref => {
      refAmount += Number(ref.refund_amount) || 0;
      if (typeof ref.total_vat_reversed === 'number') {
        vatReversed += Number(ref.total_vat_reversed) || 0;
      } else if (Array.isArray(ref.items)) {
        ref.items.forEach(it => { vatReversed += Number(it.vat_reversed_amount) || 0; });
      }
      const origSale = saleByTxIdMap.get(ref.original_transaction_id);
      if (ref.items && ref.items.length > 0) {
        ref.items.forEach(item => {
          const q = Number(item.quantity_refunded) || 0;
          const prod = productBySnMap.get(item.item_sn);
          retQty += resolveBaseQuantity(q, item, prod);
          const unitCost = resolveRefundLineUnitCost(item, origSale, prod);
          retCogs += unitCost * q;
        });
      } else {
        const q = Number(ref.quantity_refunded) || 0;
        const prod = ref.item_sn ? productBySnMap.get(ref.item_sn) : undefined;
        retQty += resolveBaseQuantity(q, ref, prod);
        const unitCost = resolveRefundLineUnitCost(ref, origSale, prod);
        retCogs += unitCost * q;
      }
    });

    // Step 3: Derive net accrual P&L totals, gross profit, margin %, average order value, and discount rate
    // Customer-facing Net Invoiced Sales (Incl. VAT) matches Cash/POS/Bank/Credit collections 1-to-1
    const netRev = Math.round((grossRev - refAmount) * 100) / 100;
    const cleanVatCollected = Math.round(vatCollected * 100) / 100;
    const cleanVatReversed = Math.round(vatReversed * 100) / 100;
    const cleanNetVatPayable = Math.round((cleanVatCollected - cleanVatReversed) * 100) / 100;
    // True Ex-VAT Revenue & Profit: avoids overstating margins by subtracting payable inclusive VAT
    const netRevExVat = Math.round((netRev - cleanNetVatPayable) * 100) / 100;
    const netCostOfGoods = Math.round((grossCogs - retCogs) * 100) / 100;
    const profit = Math.round(netRevExVat - netCostOfGoods);
    const margin = netRevExVat > 0 ? Math.round((profit / netRevExVat) * 100) : 0;
    const aov = relevantSales.length > 0 ? Math.round(netRev / relevantSales.length) : 0;
    const discountPct = retailGross > 0 ? Math.round((totalDiscounts / retailGross) * 1000) / 10 : 0;

    return {
      retailGrossSales: Math.round(retailGross),
      totalDiscountsGiven: Math.round(totalDiscounts),
      discountedSalesCount: discountedCount,
      discountPercentageOfSales: discountPct,
      totalGrossRevenue: grossRev,
      totalRefundAmount: refAmount,
      totalRefundCount: relevantRefunds.length,
      netRevenue: netRev,
      totalGrossCogs: Math.round(grossCogs),
      returnedCogs: Math.round(retCogs),
      netCogs: netCostOfGoods,
      grossProfit: profit,
      profitMargin: margin,
      grossQuantitySold: Math.round(grossQty * 1000) / 1000,
      returnedQuantity: Math.round(retQty * 1000) / 1000,
      netQuantitySold: Math.max(0, Math.round((grossQty - retQty) * 1000) / 1000),
      averageOrderValue: aov,
      periodVatCollected: cleanVatCollected,
      periodVatReversed: cleanVatReversed,
      netVatPayable: cleanNetVatPayable,
      netRevenueExVat: netRevExVat,
    };
  }, [relevantSales, relevantRefunds, productBySnMap, saleByTxIdMap]);

  // Backward compatibility alias for totalRevenue & totalCogs
  const totalRevenue = netRevenue;
  const totalCogs = netCogs;
  const totalQuantitySold = netQuantitySold;

  // Comprehensive Liquid Payment Mode Reconciliation (Cash, Bank Transfer, POS Terminal) & Credit Receivables:
  // - Routes single-tender sales, split-tender legs, credit down payments, and past debt recoveries into liquid channels
  // - Tracks unpaid Credit / Pay Later balances separately from cash/bank inflows
  // - Deducts refunds per channel (reversing unpaid credit first on credit returns; prorating split-payment refunds)
  const paymentReconciliation = useMemo(() => {
    let cashGross = 0;
    let cashCount = 0;

    let transferGross = 0;
    let transferCount = 0;

    let posGross = 0;
    let posCount = 0;

    let creditReceivablesIssued = 0;
    let creditSalesCount = 0;

    let directSalesCollections = 0;
    let creditDownPaymentsCollected = 0;
    let debtRecoveriesCollected = 0;

    let splitTxCount = 0;
    let splitTotalAmount = 0;

    // 1. Route direct sales, split-tender legs, and credit down payments into their respective channels
    relevantSales.forEach(s => {
      if (s.payment_splits && s.payment_splits.length > 0) {
        splitTxCount++;
        splitTotalAmount += s.final_amount;
        s.payment_splits.forEach(split => {
          if (split.method === 'Cash') {
            cashGross += split.amount;
            cashCount++;
            directSalesCollections += split.amount;
          } else if (split.method === 'Bank Transfer') {
            transferGross += split.amount;
            transferCount++;
            directSalesCollections += split.amount;
          } else if (split.method === 'POS' || split.method === 'Debit/Credit Card') {
            posGross += split.amount;
            posCount++;
            directSalesCollections += split.amount;
          }
        });
      } else if (s.payment_method === 'Credit / Pay Later') {
        creditSalesCount++;
        const depAmt = Number(s.deposit_amount) || 0;
        const unpaidDebt = Math.max(0, (Number(s.final_amount) || 0) - depAmt);
        creditReceivablesIssued += unpaidDebt;

        if (depAmt > 0) {
          creditDownPaymentsCollected += depAmt;
          if (s.deposit_payment_method === 'Cash') {
            cashGross += depAmt;
            cashCount++;
          } else if (s.deposit_payment_method === 'Bank Transfer') {
            transferGross += depAmt;
            transferCount++;
          } else if (s.deposit_payment_method === 'POS' || s.deposit_payment_method === 'Debit/Credit Card') {
            posGross += depAmt;
            posCount++;
          } else {
            cashGross += depAmt;
            cashCount++;
          }
        }
      } else {
        if (s.payment_method === 'Cash') {
          cashGross += s.final_amount;
          cashCount++;
          directSalesCollections += s.final_amount;
        } else if (s.payment_method === 'Bank Transfer') {
          transferGross += s.final_amount;
          transferCount++;
          directSalesCollections += s.final_amount;
        } else if (s.payment_method === 'POS' || s.payment_method === 'Debit/Credit Card') {
          posGross += s.final_amount;
          posCount++;
          directSalesCollections += s.final_amount;
        } else if (s.payment_method === 'Split Payment') {
          splitTxCount++;
          splitTotalAmount += s.final_amount;
          cashGross += s.final_amount;
          cashCount++;
          directSalesCollections += s.final_amount;
        }
      }
    });

    // 2. Include past-debt repayments collected during this reporting period into liquid channels
    let debtCashCollected = 0;
    let debtTransferCollected = 0;
    let debtPosCollected = 0;

    relevantDebtRepayments.forEach(r => {
      const amt = Number(r.amount_paid) || 0;
      debtRecoveriesCollected += amt;
      if (r.payment_method === 'Cash') {
        cashGross += amt;
        cashCount++;
        debtCashCollected += amt;
      } else if (r.payment_method === 'Bank Transfer') {
        transferGross += amt;
        transferCount++;
        debtTransferCollected += amt;
      } else if (r.payment_method === 'POS') {
        posGross += amt;
        posCount++;
        debtPosCollected += amt;
      } else {
        cashGross += amt;
        cashCount++;
        debtCashCollected += amt;
      }
    });

    // 3. Deduct refunds per payment channel (credit returns reverse unpaid debt before refunding deposits; split returns prorate)
    let cashRefundAmount = 0;
    let cashRefundCount = 0;
    let transferRefundAmount = 0;
    let transferRefundCount = 0;
    let posRefundAmount = 0;
    let posRefundCount = 0;
    let creditRefundAmount = 0;
    let creditRefundCount = 0;

    const creditSaleTxIds = new Set(
      relevantSales
        .filter(s => s.payment_method === 'Credit / Pay Later' || Number((s as any).credit_amount || 0) > 0)
        .map(s => s.transaction_id)
    );
    const saleByTxId = saleByTxIdMap;

    relevantRefunds.forEach(r => {
      const amt = Number(r.refund_amount) || 0;
      const origSale = saleByTxId.get(r.original_transaction_id);
      if (r.payment_method === 'Credit / Pay Later' || creditSaleTxIds.has(r.original_transaction_id) || origSale?.payment_method === 'Credit / Pay Later') {
        const creditRev = Math.min(amt, Number((r as any).credit_reversed_amount ?? amt) || 0);
        creditRefundAmount += creditRev;
        creditRefundCount++;
        const depositRefund = Math.max(0, amt - creditRev);
        if (depositRefund > 0) {
          const depMethod = origSale?.deposit_payment_method || 'Cash';
          if (depMethod === 'Bank Transfer') {
            transferRefundAmount += depositRefund;
            transferRefundCount++;
          } else if (depMethod === 'POS' || depMethod === 'Debit/Credit Card') {
            posRefundAmount += depositRefund;
            posRefundCount++;
          } else {
            cashRefundAmount += depositRefund;
            cashRefundCount++;
          }
        }
      } else if ((r.payment_method === 'Split Payment' || origSale?.payment_method === 'Split Payment') && origSale?.payment_splits && origSale.payment_splits.length > 0 && origSale.final_amount > 0) {
        origSale.payment_splits.forEach(split => {
          const splitRef = Math.round((split.amount / origSale.final_amount) * amt);
          if (split.method === 'Cash') {
            cashRefundAmount += splitRef;
            cashRefundCount++;
          } else if (split.method === 'Bank Transfer') {
            transferRefundAmount += splitRef;
            transferRefundCount++;
          } else if (split.method === 'POS' || split.method === 'Debit/Credit Card') {
            posRefundAmount += splitRef;
            posRefundCount++;
          }
        });
      } else if (r.payment_method === 'Cash') {
        cashRefundAmount += amt;
        cashRefundCount++;
      } else if (r.payment_method === 'Bank Transfer') {
        transferRefundAmount += amt;
        transferRefundCount++;
      } else if (r.payment_method === 'POS' || r.payment_method === 'Debit/Credit Card') {
        posRefundAmount += amt;
        posRefundCount++;
      }
    });

    // 4. Compute net reconciled collections, channel shares, and average ticket size per tender mode
    const netCash = Math.max(0, cashGross - cashRefundAmount);
    const netTransfer = Math.max(0, transferGross - transferRefundAmount);
    const netPos = Math.max(0, posGross - posRefundAmount);

    const totalReconciled = netCash + netTransfer + netPos;
    const totalGross = cashGross + transferGross + posGross;
    const totalRefunds = cashRefundAmount + transferRefundAmount + posRefundAmount;

    return {
      cash: {
        amount: netCash,
        gross: cashGross,
        refunds: cashRefundAmount,
        refundCount: cashRefundCount,
        count: cashCount,
        percentage: totalReconciled > 0 ? Math.round((netCash / totalReconciled) * 100) : 0,
        avgTicket: cashCount > 0 ? Math.round(netCash / cashCount) : 0,
        debtRepayments: debtCashCollected,
      },
      transfer: {
        amount: netTransfer,
        gross: transferGross,
        refunds: transferRefundAmount,
        refundCount: transferRefundCount,
        count: transferCount,
        percentage: totalReconciled > 0 ? Math.round((netTransfer / totalReconciled) * 100) : 0,
        avgTicket: transferCount > 0 ? Math.round(netTransfer / transferCount) : 0,
        debtRepayments: debtTransferCollected,
      },
      pos: {
        amount: netPos,
        gross: posGross,
        refunds: posRefundAmount,
        refundCount: posRefundCount,
        count: posCount,
        percentage: totalReconciled > 0 ? Math.round((netPos / totalReconciled) * 100) : 0,
        avgTicket: posCount > 0 ? Math.round(netPos / posCount) : 0,
        debtRepayments: debtPosCollected,
      },
      creditReceivables: {
        gross: creditReceivablesIssued,
        refunds: creditRefundAmount,
        refundCount: creditRefundCount,
        amount: Math.max(0, Math.round((creditReceivablesIssued - creditRefundAmount) * 100) / 100),
        count: creditSalesCount,
      },
      directSalesCollections,
      creditDownPaymentsCollected,
      debtRecoveriesCollected,
      splitTransactions: {
        count: splitTxCount,
        totalAmount: splitTotalAmount,
      },
      totalReconciled,
      totalGross,
      totalRefunds,
    };
  }, [relevantSales, relevantRefunds, relevantDebtRepayments, saleByTxIdMap]);

  // Executive Credit & Debt Receivables Summary:
  // Contrasts the all-time cumulative live customer debt balance against period-scoped
  // credit sales invoiced, upfront down payments, credit refunds, new debt created, and recoveries
  const creditDebtSummary = useMemo(() => {
    // 1. All-time Active Debt Portfolio (Cumulative Live Debt across all registered customer accounts)
    const activeDebtors = customers.filter(c => (Number(c.balance) || 0) > 0);
    const totalOutstandingReceivables = activeDebtors.reduce(
      (sum, c) => sum + (Number(c.balance) || 0), 
      0
    );

    // 2. Periodic Metrics (Scoped to the active date filter: relevantSales & relevantRefunds)
    const periodCreditSales = relevantSales.filter(s => s.payment_method === 'Credit / Pay Later');
    const periodCreditSalesCount = periodCreditSales.length;
    const periodCreditSaleIds = new Set(periodCreditSales.map(s => s.transaction_id));
    const periodCreditRefunds = relevantRefunds
      .filter(r => r.payment_method === 'Credit / Pay Later' || periodCreditSaleIds.has(r.original_transaction_id))
      .reduce((sum, r) => sum + (Number((r as any).credit_reversed_amount ?? r.refund_amount) || 0), 0);

    const rawGrossCreditInvoiced = periodCreditSales.reduce(
      (sum, s) => sum + (Number(s.final_amount) || 0), 
      0
    );
    const periodGrossCreditInvoiced = Math.max(0, Math.round((rawGrossCreditInvoiced - periodCreditRefunds) * 100) / 100);
    const periodCreditDownPayments = periodCreditSales.reduce(
      (sum, s) => sum + (Number(s.deposit_amount) || 0), 
      0
    );
    // Net new debt created during the selected period (after subtracting returned credit goods)
    const periodNewDebtIncurred = Math.max(0, Math.round((rawGrossCreditInvoiced - periodCreditDownPayments - periodCreditRefunds) * 100) / 100);

    // 3. Periodic Debt Recoveries (Settlements collected during the selected period: relevantDebtRepayments)
    const periodDebtSettlements = relevantDebtRepayments.reduce(
      (sum, r) => sum + (Number(r.amount_paid) || 0), 
      0
    );
    const periodSettlementCount = relevantDebtRepayments.length;

    // 4. Net Receivables Movement for the period (New Debt Incurred vs Debt Collected)
    const netDebtChange = periodNewDebtIncurred - periodDebtSettlements;

    // 5. Debt Recovery Efficiency Ratio
    const collectionRatio = (periodNewDebtIncurred + periodDebtSettlements) > 0
      ? Math.round((periodDebtSettlements / (periodNewDebtIncurred + periodDebtSettlements)) * 100)
      : 100;

    return {
      totalOutstandingReceivables,
      activeDebtorCount: activeDebtors.length,
      periodCreditSalesCount,
      rawGrossCreditInvoiced,
      periodCreditRefunds,
      periodGrossCreditInvoiced,
      periodCreditDownPayments,
      periodNewDebtIncurred,
      periodDebtSettlements,
      periodSettlementCount,
      netDebtChange,
      collectionRatio,
    };
  }, [customers, relevantSales, relevantRefunds, relevantDebtRepayments]);

  // Cashier Shift Payment Breakdown Matrix:
  // Aggregates gross Cash, Bank Transfer, and POS collections per employee (including split tenders,
  // credit down payments, and collected debt repayments) and deducts refunds attributed to their sales
  const cashierPaymentBreakdown = useMemo(() => {
    // Pre-group sales, debt repayments, and refunds by staff_id in ONE O(N) pass
    const salesByStaff = new Map<string, SaleTransaction[]>();
    for (let i = 0; i < relevantSales.length; i++) {
      const s = relevantSales[i];
      const list = salesByStaff.get(s.staff_id);
      if (list) list.push(s); else salesByStaff.set(s.staff_id, [s]);
    }
    const repaymentsByStaff = new Map<string, typeof relevantDebtRepayments>();
    for (let i = 0; i < relevantDebtRepayments.length; i++) {
      const r = relevantDebtRepayments[i];
      const list = repaymentsByStaff.get(r.staff_id);
      if (list) list.push(r); else repaymentsByStaff.set(r.staff_id, [r]);
    }
    const refundsByStaff = new Map<string, typeof relevantRefunds>();
    for (let i = 0; i < relevantRefunds.length; i++) {
      const r = relevantRefunds[i];
      const orig = saleByTxIdMap.get(r.original_transaction_id);
      const targetStaffId = r.cashier_staff_id || orig?.staff_id || r.staff_id;
      if (targetStaffId) {
        const list = refundsByStaff.get(targetStaffId);
        if (list) list.push(r); else refundsByStaff.set(targetStaffId, [r]);
      }
    }

    return employees.map(emp => {
      const empSales = salesByStaff.get(emp.staff_id) || [];
      let grossCash = 0;
      let cashCount = 0;
      let grossTransfer = 0;
      let transferCount = 0;
      let grossPos = 0;
      let posCount = 0;
      let grossTotalRev = 0;

      for (let i = 0; i < empSales.length; i++) {
        const s = empSales[i];
        if (s.payment_splits && s.payment_splits.length > 0) {
          grossTotalRev += s.final_amount;
          s.payment_splits.forEach(split => {
            if (split.method === 'Cash') { grossCash += split.amount; cashCount++; }
            else if (split.method === 'Bank Transfer') { grossTransfer += split.amount; transferCount++; }
            else if (split.method === 'POS' || split.method === 'Debit/Credit Card') { grossPos += split.amount; posCount++; }
          });
        } else if (s.payment_method === 'Credit / Pay Later') {
          const dep = Number(s.deposit_amount) || 0;
          grossTotalRev += dep;
          if (dep > 0) {
            if (s.deposit_payment_method === 'Cash') { grossCash += dep; cashCount++; }
            else if (s.deposit_payment_method === 'Bank Transfer') { grossTransfer += dep; transferCount++; }
            else if (s.deposit_payment_method === 'POS' || s.deposit_payment_method === 'Debit/Credit Card') { grossPos += dep; posCount++; }
            else { grossCash += dep; cashCount++; }
          }
        } else {
          grossTotalRev += s.final_amount;
          if (s.payment_method === 'Cash') { grossCash += s.final_amount; cashCount++; }
          else if (s.payment_method === 'Bank Transfer') { grossTransfer += s.final_amount; transferCount++; }
          else if (s.payment_method === 'POS' || s.payment_method === 'Debit/Credit Card') { grossPos += s.final_amount; posCount++; }
        }
      }

      const empRepayments = repaymentsByStaff.get(emp.staff_id) || [];
      for (let i = 0; i < empRepayments.length; i++) {
        const rep = empRepayments[i];
        const amt = Number(rep.amount_paid) || 0;
        grossTotalRev += amt;
        if (rep.payment_method === 'Cash') { grossCash += amt; cashCount++; }
        else if (rep.payment_method === 'Bank Transfer') { grossTransfer += amt; transferCount++; }
        else if (rep.payment_method === 'POS') { grossPos += amt; posCount++; }
        else { grossCash += amt; cashCount++; }
      }

      const empRefunds = refundsByStaff.get(emp.staff_id) || [];
      let empCashRefund = 0;
      let empTransferRefund = 0;
      let empPosRefund = 0;
      let empTotalRefund = 0;

      for (let i = 0; i < empRefunds.length; i++) {
        const r = empRefunds[i];
        const amt = Number(r.refund_amount) || 0;
        const origSale = saleByTxIdMap.get(r.original_transaction_id);
        if (r.payment_method === 'Credit / Pay Later' || origSale?.payment_method === 'Credit / Pay Later') {
          const creditRev = Math.min(amt, Number((r as any).credit_reversed_amount ?? amt) || 0);
          const depositRefund = Math.max(0, amt - creditRev);
          if (depositRefund > 0) {
            empTotalRefund += depositRefund;
            const depMethod = origSale?.deposit_payment_method || 'Cash';
            if (depMethod === 'Bank Transfer') empTransferRefund += depositRefund;
            else if (depMethod === 'POS' || depMethod === 'Debit/Credit Card') empPosRefund += depositRefund;
            else empCashRefund += depositRefund;
          }
        } else if ((r.payment_method === 'Split Payment' || origSale?.payment_method === 'Split Payment') && origSale?.payment_splits && origSale.payment_splits.length > 0 && origSale.final_amount > 0) {
          empTotalRefund += amt;
          origSale.payment_splits.forEach(split => {
            const splitRef = Math.round((split.amount / origSale.final_amount) * amt);
            if (split.method === 'Cash') empCashRefund += splitRef;
            else if (split.method === 'Bank Transfer') empTransferRefund += splitRef;
            else if (split.method === 'POS' || split.method === 'Debit/Credit Card') empPosRefund += splitRef;
          });
        } else if (r.payment_method === 'Cash') {
          empTotalRefund += amt; empCashRefund += amt;
        } else if (r.payment_method === 'Bank Transfer') {
          empTotalRefund += amt; empTransferRefund += amt;
        } else if (r.payment_method === 'POS' || r.payment_method === 'Debit/Credit Card') {
          empTotalRefund += amt; empPosRefund += amt;
        }
      }

      const netCash = Math.max(0, grossCash - empCashRefund);
      const netTransfer = Math.max(0, grossTransfer - empTransferRefund);
      const netPos = Math.max(0, grossPos - empPosRefund);
      const netTotalRev = Math.max(0, grossTotalRev - empTotalRefund);

      return {
        ...emp,
        orders: empSales.length,
        totalRev: netTotalRev,
        grossTotalRev,
        totalRefund: empTotalRefund,
        refundCount: empRefunds.length,
        cash: { amount: netCash, gross: grossCash, refunds: empCashRefund, count: cashCount },
        transfer: { amount: netTransfer, gross: grossTransfer, refunds: empTransferRefund, count: transferCount },
        pos: { amount: netPos, gross: grossPos, refunds: empPosRefund, count: posCount },
      };
    }).sort((a, b) => b.totalRev - a.totalRev);
  }, [employees, relevantSales, relevantRefunds, relevantDebtRepayments, saleByTxIdMap]);

  // POS Terminal & Commercial Bank Account Audit Matrix (single-pass O(N) pre-aggregation):
  // Attributes single-tender sales, credit deposits, split legs, and debt repayments to each
  // configured POS terminal or bank transfer account, then deducts terminal-linked refunds
  const terminalBreakdown = useMemo(() => {
    const termById = new Map<string, (typeof posTerminals)[number]>();
    const bankTermsByName = new Map<string, (typeof posTerminals)>();
    const statsById = new Map<string, { grossAmount: number; count: number; refundAmount: number; refundCount: number }>();

    for (let i = 0; i < posTerminals.length; i++) {
      const t = posTerminals[i];
      termById.set(t.id, t);
      statsById.set(t.id, { grossAmount: 0, count: 0, refundAmount: 0, refundCount: 0 });
      if (t.type === 'BANK_TRANSFER_ACCOUNT' && t.bank_name) {
        const list = bankTermsByName.get(t.bank_name);
        if (list) list.push(t); else bankTermsByName.set(t.bank_name, [t]);
      }
    }

    const creditTerm = (termId: string, amount: number, touched: Set<string>) => {
      if (touched.has(termId)) return;
      const st = statsById.get(termId);
      if (st) {
        st.grossAmount += amount;
        st.count += 1;
        touched.add(termId);
      }
    };

    // Match direct sales, credit down payments, and split-payment legs in one pass
    for (let i = 0; i < relevantSales.length; i++) {
      const s = relevantSales[i];
      if (s.payment_method === 'Credit / Pay Later') {
        const depAmt = Number(s.deposit_amount) || 0;
        if (depAmt > 0) {
          const touched = new Set<string>();
          if (s.deposit_payment_method === 'POS') {
            if (s.pos_terminal_id) creditTerm(s.pos_terminal_id, depAmt, touched);
          } else if (s.deposit_payment_method === 'Bank Transfer') {
            if (s.pos_terminal_id) creditTerm(s.pos_terminal_id, depAmt, touched);
            if (s.bank_account_id) creditTerm(s.bank_account_id, depAmt, touched);
            if (s.bank_name) {
              const bankTerms = bankTermsByName.get(s.bank_name);
              if (bankTerms) {
                for (let j = 0; j < bankTerms.length; j++) {
                  const bt = bankTerms[j];
                  if (s.bank_account_number === bt.account_number || !s.bank_account_number) {
                    creditTerm(bt.id, depAmt, touched);
                  }
                }
              }
            }
          }
        }
      } else {
        const directMatched = new Set<string>();
        if (s.pos_terminal_id && termById.has(s.pos_terminal_id)) {
          creditTerm(s.pos_terminal_id, s.final_amount, directMatched);
        }
        if (s.bank_name) {
          const bankTerms = bankTermsByName.get(s.bank_name);
          if (bankTerms) {
            for (let j = 0; j < bankTerms.length; j++) {
              const bt = bankTerms[j];
              if (s.bank_account_number === bt.account_number || !s.bank_account_number) {
                creditTerm(bt.id, s.final_amount, directMatched);
              }
            }
          }
        }
        if (s.payment_splits && s.payment_splits.length > 0) {
          for (let k = 0; k < s.payment_splits.length; k++) {
            const split = s.payment_splits[k];
            const splitMatched = new Set<string>(directMatched);
            if (split.pos_terminal_id && termById.has(split.pos_terminal_id)) {
              creditTerm(split.pos_terminal_id, split.amount, splitMatched);
            }
            if (split.bank_name) {
              const bankTerms = bankTermsByName.get(split.bank_name);
              if (bankTerms) {
                for (let j = 0; j < bankTerms.length; j++) {
                  creditTerm(bankTerms[j].id, split.amount, splitMatched);
                }
              }
            }
          }
        }
      }
    }

    // Include debt repayments received into each terminal or bank account in one pass
    for (let i = 0; i < relevantDebtRepayments.length; i++) {
      const rep = relevantDebtRepayments[i];
      const amt = Number(rep.amount_paid) || 0;
      const touched = new Set<string>();
      const targetId = rep.pos_terminal_id || rep.bank_account_id;
      if (targetId && termById.has(targetId)) {
        creditTerm(targetId, amt, touched);
      }
      if (rep.bank_name) {
        const bankTerms = bankTermsByName.get(rep.bank_name);
        if (bankTerms) {
          for (let j = 0; j < bankTerms.length; j++) {
            creditTerm(bankTerms[j].id, amt, touched);
          }
        }
      }
    }

    // Deduct refunds linked to each POS terminal or bank account in one pass
    for (let i = 0; i < relevantRefunds.length; i++) {
      const r = relevantRefunds[i];
      if (r.pos_terminal_id) {
        const st = statsById.get(r.pos_terminal_id);
        if (st) {
          st.refundAmount += Number(r.refund_amount) || 0;
          st.refundCount += 1;
        }
      }
    }

    return posTerminals.map(term => {
      const st = statsById.get(term.id) || { grossAmount: 0, count: 0, refundAmount: 0, refundCount: 0 };
      const netAmount = Math.max(0, st.grossAmount - st.refundAmount);
      return {
        ...term,
        count: st.count,
        amount: netAmount,
        grossAmount: st.grossAmount,
        refundAmount: st.refundAmount,
        refundCount: st.refundCount,
      };
    }).sort((a, b) => b.amount - a.amount);
  }, [posTerminals, relevantSales, relevantRefunds, relevantDebtRepayments]);

  // Cash Reconciliation Drawer Summary:
  // Synchronizes drawer float metrics with the active date filter (converting quarter selections
  // into explicit custom start/end bounds) and totals physical cash in hand, collected, and transferred
  const cashReconciliationSummary = useMemo(() => {
    let drawerFilter: { dateRange: string; startDate?: string; endDate?: string } = {
      dateRange,
      startDate: customStartDate,
      endDate: customEndDate,
    };
    if (dateRange === 'quarter') {
      const qStartMonth = (selectedQuarter - 1) * 3;
      const qStart = new Date(selectedQuarterYear, qStartMonth, 1);
      const qEnd = new Date(selectedQuarterYear, qStartMonth + 3, 0);
      drawerFilter = {
        dateRange: 'custom',
        startDate: getLocalDateString(qStart),
        endDate: getLocalDateString(qEnd),
      };
    }
    const drawers = getCashierDrawerSummary(undefined, drawerFilter);
    const totalInHand = drawers.reduce((sum, d) => sum + d.current_cash_in_hand, 0);
    const totalCollected = drawers.reduce((sum, d) => sum + d.total_cash_collected, 0);
    const relevantTransfers = cashTransfers.filter(t => matchesDateRange(t.date_time || (t as any).timestamp));
    const totalTransferred = relevantTransfers.reduce((sum, t) => sum + t.amount_transferred, 0);
    return {
      drawers,
      totalInHand,
      totalCollected,
      totalTransferred,
    };
  }, [getCashierDrawerSummary, cashTransfers, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Top 3 Best-Selling Products by Net Unit Volume (deducting returned quantities and refunded revenue)
  const topProducts = useMemo(() => {
    const productStats: { [sn: string]: { name: string; sn: string; qty: number; revenue: number } } = {};

    // Accumulate gross units sold and gross line revenue per SKU
    relevantSales.forEach(sale => {
      if (sale.items && sale.items.length > 0) {
        sale.items.forEach(item => {
          if (!productStats[item.item_sn]) {
            productStats[item.item_sn] = { name: item.item_name, sn: item.item_sn, qty: 0, revenue: 0 };
          }
          productStats[item.item_sn].qty += item.quantity_sold;
          productStats[item.item_sn].revenue += item.total_amount;
        });
      } else if (sale.item_sn) {
        if (!productStats[sale.item_sn]) {
          productStats[sale.item_sn] = { name: sale.item_name || sale.item_sn, sn: sale.item_sn, qty: 0, revenue: 0 };
        }
        productStats[sale.item_sn].qty += sale.quantity_sold ?? 0;
        productStats[sale.item_sn].revenue += sale.final_amount;
      }
    });

    // Deduct refunded product quantities and revenues from SKU totals
    relevantRefunds.forEach(ref => {
      if (ref.items && ref.items.length > 0) {
        ref.items.forEach(item => {
          if (productStats[item.item_sn]) {
            productStats[item.item_sn].qty = Math.max(0, Math.round((productStats[item.item_sn].qty - (Number(item.quantity_refunded) || 0)) * 100) / 100);
            productStats[item.item_sn].revenue = Math.max(0, productStats[item.item_sn].revenue - (Number(item.refund_amount) || 0));
          }
        });
      } else if (ref.item_sn && ref.item_sn !== 'MULTI-ITEM') {
        if (productStats[ref.item_sn]) {
          productStats[ref.item_sn].qty = Math.max(0, Math.round((productStats[ref.item_sn].qty - (Number(ref.quantity_refunded) || 0)) * 100) / 100);
          productStats[ref.item_sn].revenue = Math.max(0, productStats[ref.item_sn].revenue - (Number(ref.refund_amount) || 0));
        }
      }
    });

    return Object.values(productStats)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 3);
  }, [relevantSales, relevantRefunds]);

  // Staff Performance Leaderboard (single-pass O(N) grouping): ranks employees by net sales revenue alongside discounts and refunds
  const staffPerformance = useMemo(() => {
    const salesByStaff = new Map<string, SaleTransaction[]>();
    for (let i = 0; i < relevantSales.length; i++) {
      const s = relevantSales[i];
      const list = salesByStaff.get(s.staff_id);
      if (list) list.push(s); else salesByStaff.set(s.staff_id, [s]);
    }
    const refundsByStaff = new Map<string, typeof relevantRefunds>();
    for (let i = 0; i < relevantRefunds.length; i++) {
      const r = relevantRefunds[i];
      const orig = saleByTxIdMap.get(r.original_transaction_id);
      const targetStaffId = orig ? orig.staff_id : r.staff_id;
      if (targetStaffId) {
        const list = refundsByStaff.get(targetStaffId);
        if (list) list.push(r); else refundsByStaff.set(targetStaffId, [r]);
      }
    }

    return employees.map(emp => {
      const empSales = salesByStaff.get(emp.staff_id) || [];
      let grossRev = 0;
      let retailGross = 0;
      let totalDiscounts = 0;
      let discountOrdersCount = 0;
      for (let i = 0; i < empSales.length; i++) {
        const s = empSales[i];
        const fAmt = s.final_amount || 0;
        const dAmt = s.discount_applied || 0;
        grossRev += fAmt;
        retailGross += (s.total_amount || (fAmt + dAmt));
        totalDiscounts += dAmt;
        if (dAmt > 0) discountOrdersCount += 1;
      }
      const empRefunds = refundsByStaff.get(emp.staff_id) || [];
      let refundTotal = 0;
      for (let i = 0; i < empRefunds.length; i++) {
        refundTotal += Number(empRefunds[i].refund_amount) || 0;
      }
      const netRev = Math.max(0, grossRev - refundTotal);
      const orders = empSales.length;
      return {
        ...emp,
        orders,
        revenue: netRev,
        grossRevenue: grossRev,
        retailGross,
        totalDiscounts,
        discountOrdersCount,
        refundTotal,
        refundCount: empRefunds.length,
      };
    }).sort((a, b) => b.revenue - a.revenue);
  }, [employees, relevantSales, relevantRefunds, saleByTxIdMap]);

  // Inventory Risk Alerts: products expiring within 3 days (or already expired) and items at/below reorder level
  const expiringProducts = useMemo(() => {
    const todayMs = Date.now();
    return products.filter(p => {
      const expiry = new Date(p.expiry_date);
      const diffDays = Math.ceil((expiry.getTime() - todayMs) / (1000 * 60 * 60 * 24));
      return diffDays <= 3;
    });
  }, [products]);

  // Items whose on-hand quantity has reached or dropped below their configured reorder threshold
  const lowStockProducts = useMemo(() => {
    return products.filter(p => p.quantity <= p.reorder_level);
  }, [products]);

  // Time-Series Revenue & Gross Profit Trend Data for the dual-axis SVG line chart:
  // Groups transactions into 2-hour intraday buckets for Today/Yesterday or daily YYYY-MM-DD buckets otherwise
  const trendData = useMemo(() => {
    const isSingleDay = dateRange === 'today' || dateRange === 'yesterday';
    const buckets: { [key: string]: { label: string; revenue: number; cogs: number; profit: number; count: number } } = {};

    // Bucket gross sales revenue, historical COGS, and profit by 2-hour slot or calendar day
    relevantSales.forEach(sale => {
      let key = '';
      let label = '';
      const saleDateStr = sale.date_time || (sale as any).timestamp || '';
      if (isSingleDay) {
        const timeMatch = saleDateStr.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
        if (timeMatch) {
          let h = parseInt(timeMatch[1], 10);
          const ampm = timeMatch[3]?.toUpperCase();
          if (ampm === 'PM' && h < 12) h += 12;
          if (ampm === 'AM' && h === 12) h = 0;
          const windowHour = Math.floor(h / 2) * 2;
          key = `${String(windowHour).padStart(2, '0')}:00`;
          label = `${key} - ${String(windowHour + 2).padStart(2, '0')}:00`;
        } else {
          key = '12:00';
          label = 'Midday';
        }
      } else {
        key = extractDateKey(saleDateStr) || 'Unknown';
        label = key;
      }

      if (!buckets[key]) {
        buckets[key] = { label, revenue: 0, cogs: 0, profit: 0, count: 0 };
      }

      const rawRev = Number(sale.final_amount) || 0;
      const saleVat = typeof sale.total_vat_amount === 'number'
        ? Math.max(0, Number(sale.total_vat_amount) || 0)
        : (Array.isArray(sale.items) ? sale.items.reduce((s, it) => s + (Math.max(0, Number(it.vat_amount) || 0)), 0) : 0);
      const rev = Math.max(0, rawRev - saleVat);
      let cost = 0;
      if (sale.items && sale.items.length > 0) {
        sale.items.forEach(it => {
          const prod = productBySnMap.get(it.item_sn);
          const unitCost = resolveSaleLineUnitCost(it, prod);
          cost += unitCost * it.quantity_sold;
        });
      } else {
        const prod = sale.item_sn ? productBySnMap.get(sale.item_sn) : undefined;
        const unitCost = prod && typeof prod.item_cost === 'number' && prod.item_cost > 0 ? prod.item_cost : (sale.unit_price ? sale.unit_price * 0.6 : 2500);
        cost += unitCost * (sale.quantity_sold || 0);
      }

      buckets[key].revenue += rev;
      buckets[key].cogs += cost;
      buckets[key].profit += (rev - cost);
      buckets[key].count += 1;
    });

    // Deduct refunds and returned COGS from their matching time bucket (creating the bucket if needed)
    relevantRefunds.forEach(ref => {
      const refDateStr = ref.date_time || (ref as any).timestamp || '';
      let key = '';
      let label = '';
      if (isSingleDay) {
        const timeMatch = refDateStr.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i);
        if (timeMatch) {
          let h = parseInt(timeMatch[1], 10);
          const ampm = timeMatch[3]?.toUpperCase();
          if (ampm === 'PM' && h < 12) h += 12;
          if (ampm === 'AM' && h === 12) h = 0;
          const windowHour = Math.floor(h / 2) * 2;
          key = `${String(windowHour).padStart(2, '0')}:00`;
          label = `${key} - ${String(windowHour + 2).padStart(2, '0')}:00`;
        } else {
          key = '12:00';
          label = 'Midday';
        }
      } else {
        key = extractDateKey(refDateStr) || 'Unknown';
        label = key;
      }

      if (!buckets[key]) {
        buckets[key] = { label, revenue: 0, cogs: 0, profit: 0, count: 0 };
      }
      const rawRefAmt = Number(ref.refund_amount) || 0;
      const refVat = typeof ref.total_vat_reversed === 'number'
        ? Math.max(0, Number(ref.total_vat_reversed) || 0)
        : (Array.isArray(ref.items) ? ref.items.reduce((s, it) => s + (Math.max(0, Number(it.vat_reversed_amount) || 0)), 0) : 0);
      const refAmt = Math.max(0, rawRefAmt - refVat);
      const origSale = saleByTxIdMap.get(ref.original_transaction_id);
      let retCost = 0;
      if (ref.items && ref.items.length > 0) {
        ref.items.forEach(it => {
          const prod = productBySnMap.get(it.item_sn);
          const unitCost = resolveRefundLineUnitCost(it, origSale, prod);
          retCost += unitCost * (Number(it.quantity_refunded) || 0);
        });
      } else {
        const prod = ref.item_sn ? productBySnMap.get(ref.item_sn) : undefined;
        const unitCost = resolveRefundLineUnitCost(ref, origSale, prod);
        retCost += unitCost * (Number(ref.quantity_refunded) || 0);
      }
      buckets[key].revenue -= refAmt;
      buckets[key].cogs -= retCost;
      buckets[key].profit = buckets[key].revenue - buckets[key].cogs;
    });

    const sortedKeys = Object.keys(buckets).sort();
    return sortedKeys.map(k => ({
      key: k,
      label: buckets[k].label,
      revenue: Math.round(buckets[k].revenue),
      cogs: Math.round(buckets[k].cogs),
      profit: Math.round(buckets[k].profit),
      margin: buckets[k].revenue > 0 ? Math.round((buckets[k].profit / buckets[k].revenue) * 100) : 0,
      count: buckets[k].count,
    }));
  }, [relevantSales, relevantRefunds, dateRange, productBySnMap, saleByTxIdMap]);

  // Category-Wise Realized Profit & Revenue Contribution for the SVG donut chart
  // Rolls up post-discount net line sales, refunds, and historical COGS by product category so
  // the sum of all category profits reconciles identically with the Top KPI Gross Profit
  const categoryProfitData = useMemo(() => {
    const catMap: { [cat: string]: { category: string; revenue: number; cogs: number; profit: number; qty: number } } = {};

    // 1. Aggregate post-discount Ex-VAT net revenue, historical COGS, and base-unit volume per category
    relevantSales.forEach(sale => {
      if (sale.items && sale.items.length > 0) {
        const netLineRevs = getSaleLineNetRevenues(sale);
        const lineVats = getSaleLineVatAmounts(sale);
        sale.items.forEach((item, idx) => {
          const prod = productBySnMap.get(item.item_sn);
          const cat = prod?.product_category || 'General';
          if (!catMap[cat]) {
            catMap[cat] = { category: cat, revenue: 0, cogs: 0, profit: 0, qty: 0 };
          }
          const grossItemRev = netLineRevs[idx] ?? (item.total_amount || (item.unit_price * item.quantity_sold));
          const itemRev = Math.max(0, grossItemRev - (lineVats[idx] || 0));
          const unitCost = resolveSaleLineUnitCost(item, prod);
          const itemCost = unitCost * item.quantity_sold;

          catMap[cat].revenue += itemRev;
          catMap[cat].cogs += itemCost;
          catMap[cat].profit += (itemRev - itemCost);
          catMap[cat].qty += resolveBaseQuantity(item.quantity_sold, item, prod);
        });
      } else {
        const prod = sale.item_sn ? productBySnMap.get(sale.item_sn) : undefined;
        const cat = prod?.product_category || 'General';
        if (!catMap[cat]) {
          catMap[cat] = { category: cat, revenue: 0, cogs: 0, profit: 0, qty: 0 };
        }
        const saleVat = Math.max(0, Number(sale.total_vat_amount) || 0);
        const itemRev = Math.max(0, (sale.final_amount || 0) - saleVat);
        const unitCost = prod && typeof prod.item_cost === 'number' && prod.item_cost > 0
          ? prod.item_cost
          : (sale.unit_price ? sale.unit_price * 0.6 : 2500);
        const itemCost = unitCost * (sale.quantity_sold || 0);

        catMap[cat].revenue += itemRev;
        catMap[cat].cogs += itemCost;
        catMap[cat].profit += (itemRev - itemCost);
        catMap[cat].qty += resolveBaseQuantity(sale.quantity_sold || 0, sale, prod);
      }
    });

    // 2. Deduct period refunds (Ex-VAT) and reversed COGS from their matching category
    relevantRefunds.forEach(ref => {
      const origSale = saleByTxIdMap.get(ref.original_transaction_id);
      const refItems = Array.isArray(ref.items) && ref.items.length > 0
        ? ref.items
        : [{ item_sn: ref.item_sn, quantity_refunded: ref.quantity_refunded, refund_amount: ref.refund_amount, unit_price: (ref as any).unit_price, item_cost: (ref as any).item_cost }];
      const lineAmtSum = refItems.reduce((s: number, it: any) => s + (Number(it.refund_amount) || 0), 0);
      const targetRefAmt = Number(ref.refund_amount) || 0;
      const amtScale = lineAmtSum > 0 && Math.abs(lineAmtSum - targetRefAmt) > 0.01 ? (targetRefAmt / lineAmtSum) : 1;
      const lineVatRevs = getRefundLineVatReversed(ref, refItems);

      refItems.forEach((it: any, idx: number) => {
        const prod = it.item_sn ? productBySnMap.get(it.item_sn) : undefined;
        const cat = prod?.product_category || 'General';
        if (!catMap[cat]) {
          catMap[cat] = { category: cat, revenue: 0, cogs: 0, profit: 0, qty: 0 };
        }
        const qtyRef = Number(it.quantity_refunded) || 0;
        const grossAmtRef = (lineAmtSum > 0 ? (Number(it.refund_amount) || 0) * amtScale : targetRefAmt / refItems.length);
        const amtRef = Math.max(0, grossAmtRef - (lineVatRevs[idx] || 0));
        const unitCost = resolveRefundLineUnitCost(it, origSale, prod);
        const costRef = unitCost * qtyRef;

        catMap[cat].revenue -= amtRef;
        catMap[cat].cogs -= costRef;
        catMap[cat].profit = catMap[cat].revenue - catMap[cat].cogs;
        catMap[cat].qty = Math.max(0, catMap[cat].qty - resolveBaseQuantity(qtyRef, it, prod));
      });
    });

    const totalPositiveProf = Object.values(catMap).reduce((s, c) => s + Math.max(0, c.profit), 0);
    const colors = [
      '#10b981', // emerald
      '#3b82f6', // blue
      '#8b5cf6', // purple
      '#f59e0b', // amber
      '#06b6d4', // cyan
      '#ec4899', // pink
      '#6366f1', // indigo
      '#14b8a6', // teal
      '#f97316', // orange
    ];

    return Object.values(catMap)
      .map((item, idx) => {
        // Preserve true signed net profit (never clamp negative losses to ₦0); keep donut arc share >= 0
        const prof = Math.round(item.profit);
        const rev = Math.round(item.revenue);
        const margin = rev > 0 ? Math.round((prof / rev) * 100) : 0;
        const share = totalPositiveProf > 0 ? Math.round((Math.max(0, prof) / totalPositiveProf) * 1000) / 10 : 0;
        return {
          ...item,
          revenue: rev,
          cogs: Math.round(item.cogs),
          profit: prof,
          margin,
          share,
          color: colors[idx % colors.length],
        };
      })
      .sort((a, b) => b.profit - a.profit);
  }, [relevantSales, relevantRefunds, productBySnMap, saleByTxIdMap]);

  // Product Profitability & Cost-Floor Risk Matrix:
  // Computes per-SKU post-discount net sales, historical COGS, gross profit, margin %, base-unit
  // volume sold, and live available stock so Matrix Totals reconcile 100% with Top KPI Gross Profit
  const productProfitabilityMatrix = useMemo(() => {
    const pStats: { [sn: string]: { sn: string; name: string; category: string; qty: number; revenue: number; cogs: number; profit: number; currentCost: number; currentPrice: number } } = {};

    // 1. Accumulate post-discount Ex-VAT net revenue, historical COGS, and base-unit volume per product SKU
    relevantSales.forEach(sale => {
      if (sale.items && sale.items.length > 0) {
        const netLineRevs = getSaleLineNetRevenues(sale);
        const lineVats = getSaleLineVatAmounts(sale);
        sale.items.forEach((item, idx) => {
          const prod = productBySnMap.get(item.item_sn);
          if (!pStats[item.item_sn]) {
            pStats[item.item_sn] = {
              sn: item.item_sn,
              name: item.item_name || prod?.item_name || item.item_sn,
              category: prod?.product_category || 'General',
              qty: 0,
              revenue: 0,
              cogs: 0,
              profit: 0,
              currentCost: prod?.item_cost || 0,
              currentPrice: prod?.selling_price || item.unit_price,
            };
          }
          const grossItemRev = netLineRevs[idx] ?? (item.total_amount || (item.unit_price * item.quantity_sold));
          const itemRev = Math.max(0, grossItemRev - (lineVats[idx] || 0));
          const unitCost = resolveSaleLineUnitCost(item, prod);
          const itemCost = unitCost * item.quantity_sold;

          pStats[item.item_sn].qty += resolveBaseQuantity(item.quantity_sold, item, prod);
          pStats[item.item_sn].revenue += itemRev;
          pStats[item.item_sn].cogs += itemCost;
          pStats[item.item_sn].profit = pStats[item.item_sn].revenue - pStats[item.item_sn].cogs;
        });
      } else if (sale.item_sn) {
        const prod = productBySnMap.get(sale.item_sn);
        if (!pStats[sale.item_sn]) {
          pStats[sale.item_sn] = {
            sn: sale.item_sn,
            name: sale.item_name || prod?.item_name || sale.item_sn,
            category: prod?.product_category || 'General',
            qty: 0,
            revenue: 0,
            cogs: 0,
            profit: 0,
            currentCost: prod?.item_cost || 0,
            currentPrice: prod?.selling_price || (sale.unit_price || 0),
          };
        }
        const saleVat = Math.max(0, Number(sale.total_vat_amount) || 0);
        const itemRev = Math.max(0, (sale.final_amount || 0) - saleVat);
        const unitCost = prod && typeof prod.item_cost === 'number' && prod.item_cost > 0
          ? prod.item_cost
          : (sale.unit_price ? sale.unit_price * 0.6 : 2500);
        const itemCost = unitCost * (sale.quantity_sold || 0);

        pStats[sale.item_sn].qty += resolveBaseQuantity(sale.quantity_sold || 0, sale, prod);
        pStats[sale.item_sn].revenue += itemRev;
        pStats[sale.item_sn].cogs += itemCost;
        pStats[sale.item_sn].profit = pStats[sale.item_sn].revenue - pStats[sale.item_sn].cogs;
      }
    });

    // 2. Deduct returned items (Ex-VAT, including cross-day refunds for SKUs with no new sale in this period)
    relevantRefunds.forEach(ref => {
      const origSale = saleByTxIdMap.get(ref.original_transaction_id);
      const refItems = Array.isArray(ref.items) && ref.items.length > 0
        ? ref.items
        : [{ item_sn: ref.item_sn, item_name: (ref as any).item_name, quantity_refunded: ref.quantity_refunded, refund_amount: ref.refund_amount, unit_price: (ref as any).unit_price, item_cost: (ref as any).item_cost }];
      const lineAmtSum = refItems.reduce((s: number, it: any) => s + (Number(it.refund_amount) || 0), 0);
      const targetRefAmt = Number(ref.refund_amount) || 0;
      const amtScale = lineAmtSum > 0 && Math.abs(lineAmtSum - targetRefAmt) > 0.01 ? (targetRefAmt / lineAmtSum) : 1;
      const lineVatRevs = getRefundLineVatReversed(ref, refItems);

      refItems.forEach((it: any, idx: number) => {
        const sn = it.item_sn || 'UNKNOWN-SKU';
        const prod = productBySnMap.get(sn);
        if (!pStats[sn]) {
          pStats[sn] = {
            sn,
            name: it.item_name || prod?.item_name || sn,
            category: prod?.product_category || 'General',
            qty: 0,
            revenue: 0,
            cogs: 0,
            profit: 0,
            currentCost: prod?.item_cost || 0,
            currentPrice: prod?.selling_price || (Number(it.unit_price) || 0),
          };
        }
        const qtyRef = Number(it.quantity_refunded) || 0;
        const grossAmtRef = (lineAmtSum > 0 ? (Number(it.refund_amount) || 0) * amtScale : targetRefAmt / refItems.length);
        const amtRef = Math.max(0, grossAmtRef - (lineVatRevs[idx] || 0));
        const unitCost = resolveRefundLineUnitCost(it, origSale, prod);
        const costRef = unitCost * qtyRef;

        pStats[sn].qty -= resolveBaseQuantity(qtyRef, it, prod);
        pStats[sn].revenue -= amtRef;
        pStats[sn].cogs -= costRef;
        pStats[sn].profit = pStats[sn].revenue - pStats[sn].cogs;
      });
    });

    // 3. Enrich each SKU with live inventory stock, base-unit rounding, weighted average unit cost, and health status
    return Object.values(pStats).map(p => {
      const prod = productBySnMap.get(p.sn);
      const cleanQty = Math.round(p.qty * 1000) / 1000;
      const availableQty = Math.round((Number(prod?.quantity) || 0) * 1000) / 1000;
      const unit = prod?.product_measure_unit || 'PCS';
      const rev = Math.round(p.revenue);
      const cogs = Math.round(p.cogs);
      const profit = Math.round(p.profit);
      const avgUnitCost = cleanQty > 0 ? Math.round((p.cogs / cleanQty) * 100) / 100 : (p.currentCost || 0);
      const margin = rev > 0 ? Math.round((profit / rev) * 100) : (profit < 0 ? -100 : 0);
      let status: 'champion' | 'healthy' | 'risk' = 'healthy';
      if (margin >= 30) status = 'champion';
      else if (margin < 15) status = 'risk';

      return {
        ...p,
        qty: cleanQty,
        availableQty,
        unit,
        revenue: rev,
        cogs,
        profit,
        avgUnitCost,
        margin,
        status,
      };
    }).sort((a, b) => b.profit - a.profit);
  }, [relevantSales, relevantRefunds, productBySnMap, saleByTxIdMap]);

  // Financial Bridge (Cash Flow & Margin Waterfall) from Retail Gross Sales down to Gross Profit (Ex-VAT)
  const waterfallData = useMemo(() => {
    const steps: Array<{ step: number; title: string; subtitle: string; amount: number; delta: number; type: string; color: string }> = [
      {
        step: 1,
        title: 'Retail Invoiced Sales',
        subtitle: 'Initial catalog total before discounts',
        amount: retailGrossSales,
        delta: retailGrossSales,
        type: 'initial',
        color: 'emerald',
      },
      {
        step: 2,
        title: 'Management Discounts Allowed',
        subtitle: `${discountPercentageOfSales}% across ${discountedSalesCount} order(s)`,
        amount: totalDiscountsGiven,
        delta: -totalDiscountsGiven,
        type: 'deduction',
        color: 'amber',
      },
      {
        step: 3,
        title: 'Returns & Refunds Deducted',
        subtitle: `${totalRefundCount} event(s) processed`,
        amount: totalRefundAmount,
        delta: -totalRefundAmount,
        type: 'deduction',
        color: 'rose',
      },
      {
        step: 4,
        title: 'Net Invoiced Turnover (Accrual)',
        subtitle: `Recognized invoice turnover (${creditDebtSummary.periodNewDebtIncurred > 0 ? `includes ${getCurrencySymbol()}${creditDebtSummary.periodNewDebtIncurred.toLocaleString()} uncollected credit` : 'all liquid'})`,
        amount: netRevenue,
        delta: netRevenue,
        type: 'subtotal',
        color: 'blue',
      },
    ];
    if (netVatPayable > 0) {
      steps.push({
        step: steps.length + 1,
        title: 'Less: Inclusive VAT Payable',
        subtitle: 'Collected output VAT net of refund reversals (remittable tax)',
        amount: netVatPayable,
        delta: -netVatPayable,
        type: 'deduction',
        color: 'indigo',
      });
    }
    steps.push(
      {
        step: steps.length + 1,
        title: 'Wholesale Cost of Goods (COGS)',
        subtitle: 'Historical unit inventory acquisition cost',
        amount: netCogs,
        delta: -netCogs,
        type: 'deduction',
        color: 'slate',
      },
      {
        step: steps.length + 1,
        title: 'Bottom-Line Realized Gross Profit',
        subtitle: `${profitMargin}% Gross Margin (Ex-VAT) on goods delivered`,
        amount: grossProfit,
        delta: grossProfit,
        type: 'total',
        color: 'emerald',
      }
    );
    return steps;
  }, [retailGrossSales, totalDiscountsGiven, discountPercentageOfSales, discountedSalesCount, totalRefundAmount, totalRefundCount, netRevenue, netVatPayable, netCogs, grossProfit, profitMargin, creditDebtSummary.periodNewDebtIncurred]);

  /** Triggers browser printing scoped to the full Executive Audit & Reconciliation sheet. */
  const handlePrintReport = () => {
    triggerPrintSection('printing-report');
  };

  /** Generates and downloads a dated PDF soft copy of the full Executive Report sheet. */
  const handleDownloadReportPdf = () => {
    void triggerDownloadPdf('printing-report', `smartsales_executive_report_${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  // Human-readable reporting period label shown in header badges, chart subtitles, and printed reports
  const dateRangeLabel = useMemo(() => {
    const todayDate = new Date();
    const yesterdayDate = new Date(todayDate);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const weekStartDate = new Date(todayDate);
    weekStartDate.setDate(weekStartDate.getDate() - 6);

    const formatHuman = (d: Date) =>
      d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

    if (dateRange === 'today') {
      return `Today (${formatHuman(todayDate)})`;
    }
    if (dateRange === 'yesterday') {
      return `Yesterday (${formatHuman(yesterdayDate)})`;
    }
    if (dateRange === 'week') {
      return `Last 7 Days (${formatHuman(weekStartDate)} - ${formatHuman(todayDate)})`;
    }
    if (dateRange === 'month') {
      const monthYear = todayDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      return `This Month (${monthYear})`;
    }
    if (dateRange === 'quarter') {
      const qNames = ['Jan - Mar', 'Apr - Jun', 'Jul - Sep', 'Oct - Dec'];
      return `Q${selectedQuarter} ${selectedQuarterYear} (${qNames[selectedQuarter - 1]})`;
    }
    if (dateRange === 'custom') {
      return `${customStartDate || 'Start'} to ${customEndDate || 'End'}`;
    }
    return 'All Time History';
  }, [dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Dedicated Payment & Collection Reports (Bank, POS, Transfer, Statement):
  // Aggregates every recorded monetary inflow in the selected period across direct sales,
  // split-tender legs, credit down payments, debt repayments, and cash-to-bank treasury deposits.
  const paymentCollectionEntries = useMemo(() => {
    type CollectionRow = {
      id: string;
      date_time: string;
      sortTs: number;
      customer_name: string;
      channel: 'POS' | 'Transfer' | 'Cash' | 'Bank Deposit';
      account_label: string;
      reference: string;
      source_type: 'Sale' | 'Split Sale' | 'Credit Deposit' | 'Debt Repayment' | 'Bank Deposit';
      amount: number;
    };
    const rows: CollectionRow[] = [];
    const custNameMap = new Map(customers.map(c => [c.customer_id, c.full_name]));
    const toTs = (d?: string) => (d ? (new Date(d).getTime() || 0) : 0);

    // 1. Direct sales, split legs, and credit down payments
    relevantSales.forEach(sale => {
      const dt = sale.date_time || (sale as any).timestamp || '';
      const ts = toTs(dt);
      const custName = (sale as any).customer_name || (sale.customer_id && sale.customer_id !== 'Walk-in' ? custNameMap.get(sale.customer_id) : undefined) || 'Walk-in Customer';
      const refBase = sale.payment_reference || (sale as any).invoice_number || sale.transaction_id;

      if (sale.payment_method === 'Split Payment' && Array.isArray(sale.payment_splits) && sale.payment_splits.length > 0) {
        sale.payment_splits.forEach((sp, idx) => {
          const amt = Number(sp.amount) || 0;
          if (amt <= 0) return;
          const ch: CollectionRow['channel'] =
            sp.method === 'Bank Transfer' ? 'Transfer'
            : (sp.method === 'POS' || sp.method === 'Debit/Credit Card') ? 'POS'
            : 'Cash';
          rows.push({
            id: `${sale.transaction_id}-SP-${idx}`,
            date_time: dt,
            sortTs: ts,
            customer_name: custName,
            channel: ch,
            account_label: sp.pos_terminal_name || sp.bank_name || sp.method,
            reference: sp.reference || refBase,
            source_type: 'Split Sale',
            amount: amt,
          });
        });
      } else if (sale.payment_method === 'Credit / Pay Later') {
        const dep = Number(sale.deposit_amount) || 0;
        if (dep > 0) {
          const depMethod = sale.deposit_payment_method || 'Cash';
          const ch: CollectionRow['channel'] =
            depMethod === 'Bank Transfer' ? 'Transfer'
            : (depMethod === 'POS' || depMethod === 'Debit/Credit Card') ? 'POS'
            : 'Cash';
          rows.push({
            id: `${sale.transaction_id}-DEP`,
            date_time: dt,
            sortTs: ts,
            customer_name: custName,
            channel: ch,
            account_label: sale.pos_terminal_name || sale.bank_name || depMethod,
            reference: refBase,
            source_type: 'Credit Deposit',
            amount: dep,
          });
        }
      } else {
        const amt = Number(sale.final_amount) || 0;
        if (amt <= 0) return;
        const ch: CollectionRow['channel'] =
          sale.payment_method === 'Bank Transfer' ? 'Transfer'
          : (sale.payment_method === 'POS' || sale.payment_method === 'Debit/Credit Card') ? 'POS'
          : 'Cash';
        rows.push({
          id: sale.transaction_id,
          date_time: dt,
          sortTs: ts,
          customer_name: custName,
          channel: ch,
          account_label: sale.pos_terminal_name || sale.bank_name || sale.payment_method,
          reference: refBase,
          source_type: 'Sale',
          amount: amt,
        });
      }
    });

    // 2. Customer debt repayments collected in the period
    relevantDebtRepayments.forEach(rep => {
      const amt = Number(rep.amount_paid) || 0;
      if (amt <= 0) return;
      const ch: CollectionRow['channel'] =
        rep.payment_method === 'Bank Transfer' ? 'Transfer'
        : rep.payment_method === 'POS' ? 'POS'
        : 'Cash';
      rows.push({
        id: rep.repayment_id,
        date_time: rep.date_time,
        sortTs: toTs(rep.date_time),
        customer_name: rep.customer_name || custNameMap.get(rep.customer_id) || rep.customer_id,
        channel: ch,
        account_label: rep.pos_terminal_name || rep.bank_name || rep.payment_method,
        reference: rep.reference_number || rep.repayment_id,
        source_type: 'Debt Repayment',
        amount: amt,
      });
    });

    // 3. Cash-to-Bank treasury deposits in the period
    (cashTransfers || [])
      .filter(t => (t.transfer_type || 'POS_TO_BANK') === 'POS_TO_BANK' && matchesDateRange(t.date_time || (t as any).timestamp))
      .forEach(trf => {
        const amt = Number(trf.amount_transferred) || 0;
        if (amt <= 0) return;
        rows.push({
          id: trf.transfer_id,
          date_time: trf.date_time,
          sortTs: toTs(trf.date_time),
          customer_name: `${trf.cashier_staff_name || 'Cashier'} (Cash-to-Bank)`,
          channel: 'Bank Deposit',
          account_label: trf.destination_bank_name || 'Bank Account',
          reference: trf.deposit_slip_number || trf.transfer_id,
          source_type: 'Bank Deposit',
          amount: amt,
        });
      });

    return rows.sort((a, b) => b.sortTs - a.sortTs);
  }, [relevantSales, relevantDebtRepayments, cashTransfers, customers, dateRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Filtered rows for the currently active Payment & Collection Report tab (Bank / POS / Transfer / Statement)
  const filteredPaymentCollectionRows = useMemo(() => {
    const q = deferredPaymentSearch.trim().toLowerCase();
    return paymentCollectionEntries.filter(row => {
      if (paymentReportTab === 'Bank') {
        // Bank report covers all bank-settled inflows: direct Transfers, POS card settlements, and Cash-to-Bank deposits
        if (row.channel !== 'Transfer' && row.channel !== 'POS' && row.channel !== 'Bank Deposit') return false;
      } else if (paymentReportTab === 'POS') {
        if (row.channel !== 'POS') return false;
      } else if (paymentReportTab === 'Transfer') {
        if (row.channel !== 'Transfer') return false;
      } else if (paymentReportTab === 'Statement' && statementChannelFilter !== 'All') {
        if (row.channel !== statementChannelFilter) return false;
      }
      if (!q) return true;
      return (
        row.customer_name.toLowerCase().includes(q) ||
        row.reference.toLowerCase().includes(q) ||
        row.account_label.toLowerCase().includes(q) ||
        row.source_type.toLowerCase().includes(q)
      );
    });
  }, [paymentCollectionEntries, paymentReportTab, statementChannelFilter, deferredPaymentSearch]);

  // Dedicated Product Sales Report (Product | Qty. Sold | Unit Price | Gross Sales | Discount | Net Sales | Period):
  // Uses exact per-line discounts when present and base-unit quantities so every product shows both volume and value.
  const productSalesReportRows = useMemo(() => {
    const map: Record<string, { sn: string; name: string; unit: string; qtySold: number; grossSales: number; discountTotal: number; netSales: number; fallbackUnitPrice: number }> = {};

    relevantSales.forEach(sale => {
      if (sale.items && sale.items.length > 0) {
        const netRevs = getSaleLineNetRevenues(sale);
        sale.items.forEach((item, idx) => {
          const prod = productBySnMap.get(item.item_sn);
          const baseQty = resolveBaseQuantity(item.quantity_sold, item, prod);
          const gross = Number(item.total_amount) || ((Number(item.unit_price) || 0) * (Number(item.quantity_sold) || 0));
          const net = netRevs[idx] ?? gross;
          const disc = Math.max(0, gross - net);
          if (!map[item.item_sn]) {
            map[item.item_sn] = {
              sn: item.item_sn,
              name: item.item_name || prod?.item_name || item.item_sn,
              unit: prod?.product_measure_unit || item.unit || 'PCS',
              qtySold: 0,
              grossSales: 0,
              discountTotal: 0,
              netSales: 0,
              fallbackUnitPrice: prod?.selling_price || item.unit_price || 0,
            };
          }
          map[item.item_sn].qtySold += baseQty;
          map[item.item_sn].grossSales += gross;
          map[item.item_sn].discountTotal += disc;
          map[item.item_sn].netSales += net;
        });
      } else if (sale.item_sn) {
        const prod = productBySnMap.get(sale.item_sn);
        const baseQty = resolveBaseQuantity(sale.quantity_sold || 0, sale, prod);
        const disc = Number(sale.discount_applied) || 0;
        const net = Number(sale.final_amount) || 0;
        const gross = Number(sale.total_amount) || (net + disc);
        if (!map[sale.item_sn]) {
          map[sale.item_sn] = {
            sn: sale.item_sn,
            name: sale.item_name || prod?.item_name || sale.item_sn,
            unit: prod?.product_measure_unit || 'PCS',
            qtySold: 0,
            grossSales: 0,
            discountTotal: 0,
            netSales: 0,
            fallbackUnitPrice: prod?.selling_price || sale.unit_price || 0,
          };
        }
        map[sale.item_sn].qtySold += baseQty;
        map[sale.item_sn].grossSales += gross;
        map[sale.item_sn].discountTotal += disc;
        map[sale.item_sn].netSales += net;
      }
    });

    // Deduct returned quantities and refunded amounts
    relevantRefunds.forEach(ref => {
      const refItems = Array.isArray(ref.items) && ref.items.length > 0
        ? ref.items
        : [{ item_sn: ref.item_sn, quantity_refunded: ref.quantity_refunded, refund_amount: ref.refund_amount }];
      const lineAmtSum = refItems.reduce((s: number, it: any) => s + (Number(it.refund_amount) || 0), 0);
      const targetRefAmt = Number(ref.refund_amount) || 0;
      const amtScale = lineAmtSum > 0 && Math.abs(lineAmtSum - targetRefAmt) > 0.01 ? (targetRefAmt / lineAmtSum) : 1;
      refItems.forEach((it: any) => {
        if (!it.item_sn || !map[it.item_sn]) return;
        const prod = productBySnMap.get(it.item_sn);
        const baseQty = resolveBaseQuantity(Number(it.quantity_refunded) || 0, it, prod);
        const amtRef = lineAmtSum > 0 ? (Number(it.refund_amount) || 0) * amtScale : targetRefAmt / refItems.length;
        map[it.item_sn].qtySold = Math.max(0, map[it.item_sn].qtySold - baseQty);
        map[it.item_sn].grossSales = Math.max(0, map[it.item_sn].grossSales - amtRef);
        map[it.item_sn].netSales = Math.max(0, map[it.item_sn].netSales - amtRef);
      });
    });

    return Object.values(map)
      .map(r => {
        const cleanQty = Math.round(r.qtySold * 1000) / 1000;
        const gross = Math.round(r.grossSales);
        const disc = Math.round(r.discountTotal);
        const net = Math.round(r.netSales);
        const unitPrice = cleanQty > 0 ? Math.round(gross / cleanQty) : r.fallbackUnitPrice;
        return {
          ...r,
          qtySold: cleanQty,
          unitPrice,
          grossSales: gross,
          discountTotal: disc,
          netSales: net,
          period: dateRangeLabel,
        };
      })
      .sort((a, b) => b.netSales - a.netSales);
  }, [relevantSales, relevantRefunds, productBySnMap, dateRangeLabel]);

  return (
    <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 py-6 space-y-6">
      
      {/* Top Report Module Switcher (Always Visible & Centered on Screen) */}
      <div className="no-print flex flex-wrap items-center justify-center sm:justify-start gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-xs">
        <button
          type="button"
          onClick={() => setActiveReportView('EXECUTIVE')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeReportView === 'EXECUTIVE'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          Executive Report &amp; Profit or Loss
        </button>
        <button
          type="button"
          onClick={() => setActiveReportView('DISCOUNT_REFUND_RETURN')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeReportView === 'DISCOUNT_REFUND_RETURN'
              ? 'bg-amber-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          Discounts, Refunds &amp; Returns Report
        </button>
        <button
          type="button"
          onClick={() => setActiveReportView('PRODUCT_STOCK_ACCOUNT')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeReportView === 'PRODUCT_STOCK_ACCOUNT'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          Product Stock Account (Daily Ledger)
        </button>
        <button
          type="button"
          onClick={() => setActiveReportView('VAT_REPORT')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeReportView === 'VAT_REPORT'
              ? 'bg-sky-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          VAT Report
        </button>
      </div>

      {activeReportView === 'DISCOUNT_REFUND_RETURN' && (
        <div id="printable-discount-refund-return-wrapper">
          <DiscountRefundReturnReport />
        </div>
      )}

      {activeReportView === 'PRODUCT_STOCK_ACCOUNT' && (
        <div id="printable-product-stock-account-wrapper">
          <ProductStockAccountReport />
        </div>
      )}

      {activeReportView === 'VAT_REPORT' && (
        <div id="printable-vat-report-wrapper">
          <VatReport />
        </div>
      )}

      {/* Interactive Screen Dashboard (excluded from print output via .no-print) */}
      <div className={`no-print space-y-6 ${activeReportView !== 'EXECUTIVE' ? 'hidden' : ''}`}>
      {/* Row 1: Executive Header, Active Period Badge, Live DB Sync Status & Export/Print Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-slate-900 flex items-center flex-wrap gap-2.5">
            <span>Executive Report & Profit or Loss</span>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
              {dateRangeLabel}
            </span>
            {isLoadingFullSalesHistory && (
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold animate-pulse">
                Loading full sales archive...
              </span>
            )}
            {!isLoadingFullSalesHistory && salesMeta?.hasMore && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-medium" title="Showing last 180 days for fast startup. Switch to All Time or an older date to auto-load full archive.">
                Showing recent {salesMeta.loadedCount.toLocaleString()} of {salesMeta.totalCount.toLocaleString()} sales
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Real-time profit tracking, best-selling product rankings, cashier performance, and stock risk assessment.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
          {/* Central DB Sync Status Badge */}
          <div 
            className="h-9 flex items-center gap-2 px-3 rounded-xl bg-slate-900 text-slate-200 border border-slate-800 font-mono text-[11px]"
            title={`Multi-System Central DB sync: ${syncStatus}. Version: ${serverVersion}. Last sync: ${lastSyncTime}`}
          >
            <span className="relative flex h-2 w-2">
              <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                syncStatus === 'synced' ? 'bg-emerald-400' : syncStatus === 'syncing' ? 'bg-amber-400' : 'bg-rose-400'
              }`} />
              <span className={`relative inline-flex rounded-full h-2 w-2 ${
                syncStatus === 'synced' ? 'bg-emerald-500' : syncStatus === 'syncing' ? 'bg-amber-500' : 'bg-rose-500'
              }`} />
            </span>
            <Database className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-emerald-400 font-bold">{syncStatus === 'synced' ? 'Synced' : syncStatus}</span>
            <button
              type="button"
              onClick={() => forceSync()}
              className="ml-0.5 p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
              title="Force Sync Now"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncStatus === 'syncing' ? 'animate-spin text-emerald-400' : ''}`} />
            </button>
          </div>

          <div className="hidden sm:block h-6 w-px bg-slate-200" />

          {/* PDF Soft-Copy Export Dropdown (Full Report, Profitability Matrix, Stock Discrepancies) */}
          <ActionMenu
            label="Export & PDF"
            icon={<Download className="w-4 h-4 text-indigo-600" />}
            variant="outline"
            items={[
              {
                id: 'pdf-exec-report',
                section: 'Executive Report Soft Copy',
                label: 'Download Full Report PDF',
                description: 'Save P&L, payment breakdown & sales ledger',
                icon: <Download className="w-4 h-4 text-indigo-600" />,
                badge: 'PDF',
                tone: 'accent',
                onClick: handleDownloadReportPdf,
              },
              {
                id: 'pdf-matrix',
                section: 'Individual Report PDFs',
                label: 'Download Profitability Matrix PDF',
                description: 'Product margins, volume sold & available',
                icon: <Download className="w-4 h-4 text-emerald-600" />,
                badge: 'PDF',
                tone: 'success',
                onClick: () =>
                  void triggerDownloadPdf(
                    'printing-profitability-matrix',
                    `smartsales_profitability_matrix_${new Date().toISOString().slice(0, 10)}.pdf`,
                    true
                  ),
              },
              {
                id: 'pdf-discrepancies',
                section: 'Individual Report PDFs',
                label: 'Download Stock Discrepancies PDF',
                description: 'Physical vs system stock variances',
                icon: <Download className="w-4 h-4 text-amber-600" />,
                badge: 'PDF',
                onClick: () =>
                  void triggerDownloadPdf(
                    'printing-exec-discrepancy',
                    `smartsales_exec_stock_discrepancies_${new Date().toISOString().slice(0, 10)}.pdf`,
                    true
                  ),
              },
            ]}
          />

          <button
            type="button"
            onClick={handlePrintReport}
            className="h-9 inline-flex items-center gap-2 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold shadow-xs cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Print Report</span>
          </button>
        </div>
      </div>

      {/* Row 2: Reporting Period Selector Toolbar (Today, Yesterday, 7d, Month, Quarter, Custom, All Time) */}
      <div className="bg-white px-4 py-3 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 shrink-0">
          <Calendar className="w-4 h-4 text-emerald-600" />
          <span>Reporting Period:</span>
        </div>

        <div className="bg-slate-100 p-1.5 rounded-xl flex flex-wrap gap-1.5 text-xs">
          {[
            { id: 'today', label: 'Today' },
            { id: 'yesterday', label: 'Yesterday' },
            { id: 'week', label: 'Weekly (7d)' },
            { id: 'month', label: 'Monthly' },
            { id: 'quarter', label: 'Quarterly' },
            { id: 'custom', label: 'Multi-Day Range' },
            { id: 'all', label: 'All Time' },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setDateRange(tab.id as ReportDateRange)}
              className={`px-3.5 py-1.5 rounded-lg font-semibold transition-all cursor-pointer ${
                dateRange === tab.id
                  ? 'bg-white text-slate-900 font-bold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Quarterly Picker Bar (if quarter selected) */}
      {dateRange === 'quarter' && (
        <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-2 text-slate-700 font-semibold">
            <Calendar className="w-4 h-4 text-amber-600" />
            <span>Select Reporting Quarter:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[1, 2, 3, 4].map(q => (
              <button
                key={q}
                type="button"
                onClick={() => setSelectedQuarter(q)}
                className={`px-3 py-1.5 rounded-lg font-bold border cursor-pointer transition-colors ${
                  selectedQuarter === q
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Q{q} ({['Jan-Mar', 'Apr-Jun', 'Jul-Sep', 'Oct-Dec'][q - 1]})
              </button>
            ))}
            <select
              value={selectedQuarterYear}
              onChange={(e) => setSelectedQuarterYear(Number(e.target.value))}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono font-bold text-slate-800"
            >
              {[new Date().getFullYear() - 2, new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1].map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Custom Date Range Picker Bar (if custom selected) */}
      {dateRange === 'custom' && (
        <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs animate-in fade-in duration-150">
          <div className="flex items-center space-x-2 text-slate-700 font-semibold">
            <Calendar className="w-4 h-4 text-emerald-600" />
            <span>Select Multi-Day Reporting Period:</span>
          </div>

          <div className="flex items-center space-x-3">
            <div className="flex items-center space-x-1.5">
              <span className="text-slate-500">From:</span>
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="px-2.5 py-1 bg-slate-50 border border-slate-300 rounded-lg text-slate-800 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>
            <div className="flex items-center space-x-1.5">
              <span className="text-slate-500">To:</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="px-2.5 py-1 bg-slate-50 border border-slate-300 rounded-lg text-slate-800 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          </div>
        </div>
      )}

      {/* Executive 6-Card KPI Summary Grid — 3 Large Boxes on Top Row, 3 on Bottom Row (full visibility for ₦20M+) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        
        {/* Card 1: Retail Gross Sales */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-slate-500 text-xs sm:text-sm">
            <span className="font-bold text-slate-700">Retail Gross Sales</span>
          </div>
          <div className="text-2xl sm:text-3xl font-black text-slate-950 font-mono whitespace-nowrap tracking-tight">
            {getCurrencySymbol()}{retailGrossSales.toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 font-medium">
            <span>{relevantSales.length} Total Transaction(s)</span>
          </div>
        </div>

        {/* Card 2: Discounts Allowed */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-amber-200 bg-amber-50/20 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-amber-700 text-xs sm:text-sm">
            <span className="font-bold text-amber-900">Discounts Allowed</span>
            <Tag className="w-5 h-5 text-amber-600 shrink-0" />
          </div>
          <div className="text-2xl sm:text-3xl font-black text-amber-800 font-mono whitespace-nowrap tracking-tight">
            {getCurrencySymbol()}{totalDiscountsGiven.toLocaleString()}
          </div>
          <div className="text-xs text-amber-700 font-medium">
            <span>{discountPercentageOfSales}% of Retail • {discountedSalesCount} Order(s)</span>
          </div>
        </div>

        {/* Card 3: Refunds & Returns */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-slate-500 text-xs sm:text-sm">
            <span className="font-bold text-slate-700">Refunds & Returns</span>
            <RotateCcw className="w-5 h-5 text-rose-500 shrink-0" />
          </div>
          <div className="text-2xl sm:text-3xl font-black text-rose-600 font-mono whitespace-nowrap tracking-tight">
            {getCurrencySymbol()}{totalRefundAmount.toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 flex items-center justify-between gap-2">
            <span>{totalRefundCount} Event(s)</span>
            {returnedQuantity > 0 && <span className="text-emerald-700 font-semibold">+{returnedQuantity} Restocked</span>}
          </div>
        </div>

        {/* Card 4: Net Invoiced Sales (Accrual) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-slate-500 text-xs sm:text-sm">
            <span className="font-bold text-slate-700">Net Invoiced Sales</span>
            <TrendingUp className="w-5 h-5 text-blue-600 shrink-0" />
          </div>
          <div className="text-2xl sm:text-3xl font-black text-blue-900 font-mono whitespace-nowrap tracking-tight">
            {getCurrencySymbol()}{netRevenue.toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 flex items-center justify-between gap-2">
            <span>Incl. VAT (Till Match)</span>
            <span className="text-emerald-700 font-semibold font-mono" title="Actual collected cash inflow">
              {getCurrencySymbol()}{paymentReconciliation.totalReconciled.toLocaleString()} collected
            </span>
          </div>
          {netVatPayable !== 0 && (
            <div className="pt-1.5 mt-0.5 border-t border-slate-100 space-y-0.5 text-[11px] font-mono">
              <div className="flex items-center justify-between text-sky-800">
                <span className="font-sans font-semibold">Less: Inclusive VAT Payable</span>
                <span>-{getCurrencySymbol()}{netVatPayable.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between text-slate-800 font-bold">
                <span className="font-sans">Net Revenue (Ex-VAT)</span>
                <span>{getCurrencySymbol()}{netRevenueExVat.toLocaleString()}</span>
              </div>
            </div>
          )}
        </div>

        {/* Card 5: Realized Gross Profit */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-slate-500 text-xs sm:text-sm">
            <span className="font-bold text-slate-700">Realized Gross Profit (P&amp;L)</span>
            <ShieldCheck className={`w-5 h-5 shrink-0 ${grossProfit < 0 ? 'text-rose-600' : 'text-emerald-600'}`} />
          </div>
          <div className={`text-2xl sm:text-3xl font-black font-mono whitespace-nowrap tracking-tight ${grossProfit < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
            {getCurrencySymbol()}{grossProfit.toLocaleString()}
          </div>
          <div className={`text-xs font-semibold flex items-center justify-between gap-2 ${grossProfit < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
            <span>{profitMargin}% Margin{netVatPayable !== 0 ? ' (Ex-VAT)' : ''}</span>
            <span className="text-slate-500 text-[11px] font-normal font-mono">COGS {getCurrencySymbol()}{netCogs.toLocaleString()}</span>
          </div>
        </div>

        {/* Card 6: Outstanding Debt (Receivables Portfolio) */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-indigo-200 bg-indigo-50/20 shadow-sm flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-indigo-700 text-xs sm:text-sm">
            <span className="font-bold text-indigo-950">Accounts Receivable</span>
            <Clock className="w-5 h-5 text-indigo-600 shrink-0" />
          </div>
          <div className="text-2xl sm:text-3xl font-black text-indigo-950 font-mono whitespace-nowrap tracking-tight">
            {getCurrencySymbol()}{creditDebtSummary.totalOutstandingReceivables.toLocaleString()}
          </div>
          <div className="text-xs text-indigo-800 flex items-center justify-between gap-2 font-medium">
            <span>{creditDebtSummary.activeDebtorCount} Active Debtor(s)</span>
            {creditDebtSummary.periodNewDebtIncurred > 0 ? (
              <span className="text-amber-800 font-mono text-[11px] font-bold">+{getCurrencySymbol()}{creditDebtSummary.periodNewDebtIncurred.toLocaleString()} new</span>
            ) : (
              <span className="text-slate-400 font-mono text-[11px]">{getCurrencySymbol()}0 new</span>
            )}
          </div>
        </div>

      </div>

      {/* Discount Audit & Margin Health Banner */}
      {totalDiscountsGiven > 0 && (
        <div className="bg-amber-950/30 border border-amber-800/40 rounded-2xl p-4 text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm animate-in fade-in">
          <div className="flex items-center space-x-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Tag className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <span className="text-sm font-bold text-white">Management Discount & Margin Audit</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-mono font-bold border border-amber-500/30">
                  {discountedSalesCount} Discounted Sales ({discountPercentageOfSales}% of Retail)
                </span>
              </div>
              <p className="text-xs text-amber-200/80 mt-0.5">
                Total discounts of <strong>{getCurrencySymbol()}{totalDiscountsGiven.toLocaleString()}</strong> authorized across <strong>{discountedSalesCount}</strong> orders. All discounts are tracked against wholesale cost floors and manager authorizations.
              </p>
            </div>
          </div>
          <div className="text-right shrink-0">
            <span className="text-[11px] text-amber-300/80 block">Discounts Allowed</span>
            <span className="font-mono text-lg font-bold text-amber-400">{getCurrencySymbol()}{totalDiscountsGiven.toLocaleString()}</span>
          </div>
        </div>
      )}

      {/* Refund & Inventory Restock Audit Banner */}
      {totalRefundAmount > 0 && (
        <div className="bg-rose-950/40 border border-rose-800/40 rounded-2xl p-4 text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm animate-in fade-in">
          <div className="flex items-center space-x-3.5">
            <div className="w-10 h-10 rounded-xl bg-rose-500/20 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <span className="text-sm font-bold text-white">Dynamic Refund Ledger & Inventory Restock Sync</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-mono font-bold border border-rose-500/30">
                  {totalRefundCount} Refund Events
                </span>
              </div>
              <p className="text-xs text-rose-200/80 mt-0.5">
                Total refunded sum of <strong>{getCurrencySymbol()}{totalRefundAmount.toLocaleString()}</strong> has been automatically deducted from Gross Sales, drawer balances, and payment channels with <strong>{returnedQuantity}</strong> units restocked with precision.
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-4 self-end md:self-center shrink-0">
            <div className="text-right">
              <span className="text-[10px] text-rose-300 uppercase tracking-wider block">Net Sales Deduction</span>
              <span className="text-sm font-bold font-mono text-rose-400">
                -{getCurrencySymbol()}{totalRefundAmount.toLocaleString()}
              </span>
            </div>
            <div className="h-8 w-px bg-rose-800/60" />
            <div className="text-right">
              <span className="text-[10px] text-rose-300 uppercase tracking-wider block">Inventory Restocked</span>
              <span className="text-sm font-bold text-emerald-400 flex items-center justify-end space-x-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>+{returnedQuantity} KG</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Order Cancellation & Void Integrity Reconciliation Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center space-x-3.5">
          <div className="w-10 h-10 rounded-xl bg-rose-500/20 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-sm font-bold text-white">Order Void & Aborted Checkout Reconciliation</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-mono font-bold border border-rose-500/30">
                {relevantVoidedOrders.length} Aborted Orders
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              All canceled walk-in baskets are verified and segregated from completed revenue, ensuring 100% sales ledger integrity and cash drawer accuracy.
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-4 self-end md:self-center shrink-0">
          <div className="text-right">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Voided Potential</span>
            <span className="text-sm font-bold font-mono text-rose-400">
              {getCurrencySymbol()}{relevantVoidedOrders.reduce((sum, v) => sum + (Number(v.total_amount) || 0), 0).toLocaleString()}
            </span>
          </div>
          <div className="h-8 w-px bg-slate-800" />
          <div className="text-right">
            <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Stock Integrity</span>
            <span className="text-sm font-bold text-emerald-400 flex items-center justify-end space-x-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Zero Leakage</span>
            </span>
          </div>
        </div>
      </div>

      {/* ENTERPRISE BUSINESS INTELLIGENCE & VISUAL ANALYTICS SUITE */}
      <div className="space-y-6">

        {/* 1. Interactive Dual-Trend Financial Line Chart (Net Revenue vs Realized Profit) */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <div className="flex items-center space-x-2">
                <Activity className="w-5 h-5 text-blue-600" />
                <h3 className="font-bold text-slate-900 text-sm">
                  Periodic Sales & Gross Profit Trend Dynamics
                </h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-mono font-bold border border-blue-200">
                  Dual-Axis Curve
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Visualizing time-series turnover against wholesale inventory acquisition cost and net realized profit for: <strong>{dateRangeLabel}</strong>
              </p>
            </div>

            <div className="flex items-center space-x-3 text-xs">
              <div className="flex items-center space-x-1.5">
                <span className="w-3 h-3 rounded-full bg-blue-600 inline-block" />
                <span className="text-slate-600 font-medium">Net Realized Sales</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-3 h-3 rounded-full bg-emerald-500 inline-block" />
                <span className="text-slate-600 font-medium">Realized Gross Profit</span>
              </div>
            </div>
          </div>

          {/* SVG Trend Chart Container */}
          {trendData.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              No sales recorded for the selected reporting period.
            </div>
          ) : (
            <div className="relative">
              {/* Hover Tooltip Overlay */}
              {hoveredTrendIndex !== null && trendData[hoveredTrendIndex] && (
                <div 
                  className="absolute z-10 top-2 bg-slate-900 text-white text-[11px] rounded-xl p-3 shadow-xl border border-slate-700 pointer-events-none transition-all duration-150 animate-in fade-in"
                  style={{
                    left: `${Math.min(Math.max(15, (hoveredTrendIndex / Math.max(1, trendData.length - 1)) * 100), 80)}%`,
                    transform: 'translateX(-50%)'
                  }}
                >
                  <div className="font-bold text-amber-300 pb-1 mb-1 border-b border-slate-800 flex justify-between gap-3">
                    <span>{trendData[hoveredTrendIndex].label}</span>
                    <span className="text-slate-400">{trendData[hoveredTrendIndex].count} order(s)</span>
                  </div>
                  <div className="space-y-0.5 font-mono">
                    <div className="flex justify-between gap-4 text-blue-300">
                      <span>Net Sales:</span>
                      <strong>{getCurrencySymbol()}{trendData[hoveredTrendIndex].revenue.toLocaleString()}</strong>
                    </div>
                    <div className="flex justify-between gap-4 text-slate-400">
                      <span>Historical COGS:</span>
                      <span>{getCurrencySymbol()}{trendData[hoveredTrendIndex].cogs.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between gap-4 text-emerald-400 font-bold">
                      <span>Gross Profit:</span>
                      <strong>{getCurrencySymbol()}{trendData[hoveredTrendIndex].profit.toLocaleString()} ({trendData[hoveredTrendIndex].margin}%)</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Responsive SVG Canvas */}
              <div className="w-full overflow-x-auto">
                <svg viewBox="0 0 760 220" className="w-full h-56 select-none font-mono text-[10px]">
                  <defs>
                    <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.25" />
                      <stop offset="100%" stopColor="#3b82f6" stopOpacity="0.0" />
                    </linearGradient>
                    <linearGradient id="profGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal Gridlines */}
                  {[0, 0.25, 0.5, 0.75, 1].map((pct, idx) => {
                    const y = 25 + 150 * (1 - pct);
                    const maxVal = Math.max(...trendData.map(d => Math.max(d.revenue, d.profit)), 1000) * 1.15;
                    const val = Math.round(maxVal * pct);
                    return (
                      <g key={idx}>
                        <line x1="60" y1={y} x2="730" y2={y} stroke="#f1f5f9" strokeWidth="1" strokeDasharray={pct === 0 ? 'none' : '3 3'} />
                        <text x="50" y={y + 3} textAnchor="end" fill="#94a3b8">
                          {getCurrencySymbol()}{val >= 1000000 ? `${(val / 1000000).toFixed(1)}M` : val >= 1000 ? `${Math.round(val / 1000)}k` : val}
                        </text>
                      </g>
                    );
                  })}

                  {/* Render Net Revenue & Gross Profit SVG Curves, Shaded Areas, and Interactive Hover Dots */}
                  {(() => {
                    // Add 15% Y-axis headroom so curves never clip against the top border
                    const maxVal = Math.max(...trendData.map(d => Math.max(d.revenue, d.profit)), 1000) * 1.15;
                    const chartW = 670;
                    const chartH = 150;
                    const left = 60;
                    const top = 25;
                    const n = trendData.length;

                    // Single data-point fallback: draw a centered vertical bar instead of a degenerate polyline
                    if (n === 1) {
                      const d = trendData[0];
                      const x = left + chartW / 2;
                      const yRev = top + chartH - (d.revenue / maxVal) * chartH;
                      const yProf = top + chartH - (d.profit / maxVal) * chartH;
                      return (
                        <g>
                          <line x1={x} y1={top + chartH} x2={x} y2={yRev} stroke="#3b82f6" strokeWidth="4" />
                          <circle cx={x} cy={yRev} r="6" fill="#3b82f6" />
                          <circle cx={x} cy={yProf} r="5" fill="#10b981" />
                          <text x={x} y={top + chartH + 15} textAnchor="middle" fill="#64748b">{d.label}</text>
                        </g>
                      );
                    }

                    const revPoints = trendData.map((d, i) => {
                      const x = left + (i / (n - 1)) * chartW;
                      const y = top + chartH - Math.max(0, (d.revenue / maxVal) * chartH);
                      return { x, y, ...d };
                    });

                    const profPoints = trendData.map((d, i) => {
                      const x = left + (i / (n - 1)) * chartW;
                      const y = top + chartH - Math.max(0, (d.profit / maxVal) * chartH);
                      return { x, y, ...d };
                    });

                    const revPath = revPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
                    const revArea = `${revPath} L ${left + chartW} ${top + chartH} L ${left} ${top + chartH} Z`;

                    const profPath = profPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
                    const profArea = `${profPath} L ${left + chartW} ${top + chartH} L ${left} ${top + chartH} Z`;

                    return (
                      <g>
                        {/* Shaded Areas */}
                        <path d={revArea} fill="url(#revGrad)" />
                        <path d={profArea} fill="url(#profGrad)" />

                        {/* Line Paths */}
                        <path d={revPath} fill="none" stroke="#3b82f6" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                        <path d={profPath} fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />

                        {/* Interactive Data Dots */}
                        {revPoints.map((p, i) => (
                          <g 
                            key={`dot-${i}`} 
                            className="cursor-pointer"
                            onMouseEnter={() => setHoveredTrendIndex(i)}
                            onMouseLeave={() => setHoveredTrendIndex(null)}
                          >
                            <circle cx={p.x} cy={p.y} r={hoveredTrendIndex === i ? 6 : 3.5} fill="#3b82f6" stroke="#ffffff" strokeWidth="2" />
                            <circle cx={profPoints[i].x} cy={profPoints[i].y} r={hoveredTrendIndex === i ? 6 : 3.5} fill="#10b981" stroke="#ffffff" strokeWidth="2" />
                            
                            {/* X-axis label */}
                            <text x={p.x} y={top + chartH + 18} textAnchor="middle" fill={hoveredTrendIndex === i ? '#0f172a' : '#64748b'} fontWeight={hoveredTrendIndex === i ? 'bold' : 'normal'}>
                              {p.label.length > 8 ? p.label.slice(5) : p.label}
                            </text>
                          </g>
                        ))}
                      </g>
                    );
                  })()}
                </svg>
              </div>

              {/* Sub-Metric Summary Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-100 text-xs">
                <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <span className="text-slate-500 text-[10px] block">TOTAL NET SALES:</span>
                  <span className="font-bold font-mono text-blue-900 text-sm">{getCurrencySymbol()}{netRevenue.toLocaleString()}</span>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <span className="text-slate-500 text-[10px] block">INVENTORY COGS:</span>
                  <span className="font-bold font-mono text-slate-800 text-sm">{getCurrencySymbol()}{netCogs.toLocaleString()}</span>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <span className="text-slate-500 text-[10px] block">REALIZED GROSS PROFIT:</span>
                  <span className="font-bold font-mono text-emerald-700 text-sm">{getCurrencySymbol()}{grossProfit.toLocaleString()}</span>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <span className="text-slate-500 text-[10px] block">NET CONVERSION MARGIN:</span>
                  <span className="font-bold font-mono text-emerald-800 text-sm">{profitMargin}% Efficiency</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 2. Side-By-Side: Category Profit Donut & Financial Waterfall */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

          {/* Left Column: Category Gross Profit Breakdown (Donut Chart) */}
          <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <PieChart className="w-4 h-4 text-emerald-600" />
                <h3 className="font-bold text-slate-900 text-sm">Category Profit Contribution</h3>
              </div>
              <span className="text-[11px] text-slate-400">By Realized Profit</span>
            </div>

            {categoryProfitData.length === 0 ? (
              <p className="text-slate-400 text-xs py-8 text-center">No category sales recorded yet.</p>
            ) : (
              <div className="space-y-4">
                {/* Donut and Center Display */}
                <div className="flex flex-col sm:flex-row items-center justify-center gap-6 py-2">
                  <div className="relative w-44 h-44 shrink-0">
                    <svg viewBox="0 0 220 220" className="w-full h-full transform -rotate-90">
                      {(() => {
                        // Draw concentric SVG stroke-dasharray arcs sized by each category's share of total profit
                        const radius = 70;
                        const circumference = 2 * Math.PI * radius;
                        let accumulatedOffset = 0;

                        return categoryProfitData.map((cat, idx) => {
                          const strokeLength = (cat.share / 100) * circumference;
                          const strokeOffset = -accumulatedOffset;
                          accumulatedOffset += strokeLength;
                          const isHovered = hoveredCategory === cat.category;

                          return (
                            <circle
                              key={idx}
                              cx="110"
                              cy="110"
                              r={radius}
                              fill="transparent"
                              stroke={cat.color}
                              strokeWidth={isHovered ? 26 : 20}
                              strokeDasharray={`${strokeLength} ${circumference}`}
                              strokeDashoffset={strokeOffset}
                              className="transition-all duration-200 cursor-pointer"
                              onMouseEnter={() => setHoveredCategory(cat.category)}
                              onMouseLeave={() => setHoveredCategory(null)}
                            />
                          );
                        });
                      })()}
                    </svg>

                    {/* Donut Center Text */}
                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-2">
                      {hoveredCategory ? (
                        (() => {
                          const hovered = categoryProfitData.find(c => c.category === hoveredCategory);
                          return (
                            <div className="animate-in fade-in duration-100">
                              <span className="text-[10px] text-slate-500 font-bold block truncate max-w-[100px]">
                                {hovered?.category}
                              </span>
                              <span className="text-sm font-black font-mono text-slate-900 block">
                                {getCurrencySymbol()}{hovered?.profit.toLocaleString()}
                              </span>
                              <span className="text-[10px] text-emerald-700 font-bold block">
                                {hovered?.share}% of Profit
                              </span>
                            </div>
                          );
                        })()
                      ) : (
                        <div>
                          <span className="text-[10px] text-slate-400 font-semibold block uppercase tracking-wider">
                            Total Profit
                          </span>
                          <span className="text-sm font-black font-mono text-emerald-700 block">
                            {getCurrencySymbol()}{grossProfit.toLocaleString()}
                          </span>
                          <span className="text-[10px] text-slate-500 block">
                            {categoryProfitData.length} Categories
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Top Category Badges */}
                  <div className="flex-1 w-full space-y-2">
                    {categoryProfitData.slice(0, 4).map(cat => (
                      <div 
                        key={cat.category}
                        onMouseEnter={() => setHoveredCategory(cat.category)}
                        onMouseLeave={() => setHoveredCategory(null)}
                        className={`p-2 rounded-lg border text-xs transition-colors cursor-pointer flex items-center justify-between ${
                          hoveredCategory === cat.category ? 'bg-slate-100 border-slate-300' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center space-x-2">
                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: cat.color }} />
                          <span className="font-bold text-slate-900 truncate max-w-[120px]">{cat.category}</span>
                        </div>
                        <div className="text-right">
                          <span className="font-mono font-bold text-slate-900 block">{getCurrencySymbol()}{cat.profit.toLocaleString()}</span>
                          <span className="text-[10px] text-slate-500">{cat.share}% share • {cat.margin}% margin</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Cash Flow & Settlement Waterfall */}
          <div className="lg:col-span-6 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <BarChart3 className="w-4 h-4 text-blue-600" />
                <h3 className="font-bold text-slate-900 text-sm">Cash Flow & Margin Waterfall</h3>
              </div>
              <span className="text-[11px] text-slate-400">Step-by-step Net Profit</span>
            </div>

            <div className="space-y-2 text-xs">
              {waterfallData.map(item => {
                const maxAmt = Math.max(retailGrossSales, 1);
                const barWidth = Math.max(5, Math.min(100, Math.round((Math.abs(item.amount) / maxAmt) * 100)));
                const isDeduction = item.type === 'deduction';
                const isTotal = item.type === 'total';
                
                return (
                  <div key={item.step} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <div className="flex justify-between items-center">
                      <div className="flex items-center space-x-2">
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center font-bold text-[10px] ${
                          isTotal ? 'bg-emerald-600 text-white' : isDeduction ? 'bg-rose-100 text-rose-800' : 'bg-slate-200 text-slate-800'
                        }`}>
                          {item.step}
                        </span>
                        <div>
                          <strong className="text-slate-900">{item.title}</strong>
                          <span className="text-[10px] text-slate-500 block">{item.subtitle}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className={`font-mono font-bold text-sm ${
                          isTotal ? 'text-emerald-700' : isDeduction ? 'text-rose-600' : 'text-slate-900'
                        }`}>
                          {isDeduction ? `-${getCurrencySymbol()}${item.amount.toLocaleString()}` : `${getCurrencySymbol()}${item.amount.toLocaleString()}`}
                        </span>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-slate-200/80 h-1.5 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isTotal ? 'bg-emerald-600' : isDeduction ? (item.color === 'amber' ? 'bg-amber-500' : 'bg-rose-500') : 'bg-blue-600'
                        }`}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

        </div>

        {/* 2b. Dedicated Payment & Collection Reports (Bank, POS, Transfer, Statement) */}
        <div id="printable-payment-collection-report" className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <div className="flex items-center space-x-2">
                <Building2 className="w-4 h-4 text-blue-600" />
                <h3 className="font-bold text-slate-900 text-sm">Payment &amp; Collection Reports ({paymentReportTab})</h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Dedicated transaction-level collection reports by channel for {dateRangeLabel}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 no-print">
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-lg text-xs">
                {(['Bank', 'POS', 'Transfer', 'Statement'] as const).map(tab => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setPaymentReportTab(tab)}
                    className={`px-3 py-1.5 rounded-md font-bold transition-colors ${
                      paymentReportTab === tab ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {paymentReportTab === 'Statement' && (
                <select
                  value={statementChannelFilter}
                  onChange={(e) => setStatementChannelFilter(e.target.value as any)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-semibold text-slate-700"
                >
                  <option value="All">All Channels</option>
                  <option value="Cash">Cash Only</option>
                  <option value="POS">POS Only</option>
                  <option value="Transfer">Transfer Only</option>
                  <option value="Bank Deposit">Bank Deposits</option>
                </select>
              )}

              <input
                type="text"
                value={paymentReportSearch}
                onChange={(e) => setPaymentReportSearch(e.target.value)}
                placeholder="Search customer or ref..."
                className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-700 w-44 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />

              <button
                type="button"
                onClick={() => triggerPrintSection('printing-payment-collections')}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold text-xs flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print</span>
              </button>
              <button
                type="button"
                onClick={() => void triggerDownloadPdf('printing-payment-collections', `smartsales_payment_${paymentReportTab.toLowerCase()}_${getLocalDateString(new Date())}.pdf`, true)}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-semibold text-xs flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
            </div>
          </div>

          {(() => {
            const totalCollected = filteredPaymentCollectionRows.reduce((s, r) => s + r.amount, 0);
            return (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-blue-50/60 border border-blue-200 rounded-xl text-xs">
                  <span className="font-semibold text-blue-900">
                    Showing <strong>{filteredPaymentCollectionRows.length}</strong> recorded transaction(s) in <strong>{paymentReportTab}</strong> ({dateRangeLabel})
                  </span>
                  <span className="font-mono font-black text-blue-950 text-sm">
                    Total Collected: {getCurrencySymbol()}{Math.round(totalCollected).toLocaleString()}
                  </span>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase sticky top-0">
                      <tr>
                        <th className="py-2.5 px-4">Transaction Date</th>
                        <th className="py-2.5 px-4">Customer / Source</th>
                        <th className="py-2.5 px-4">Payment Channel</th>
                        <th className="py-2.5 px-4">Reference No.</th>
                        <th className="py-2.5 px-4 text-right">Amount Received ({getCurrencySymbol()})</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {filteredPaymentCollectionRows.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-400">
                            No {paymentReportTab} payment transactions recorded for {dateRangeLabel}.
                          </td>
                        </tr>
                      ) : (
                        filteredPaymentCollectionRows.slice(0, 200).map(row => (
                          <tr key={row.id} className="hover:bg-slate-50">
                            <td className="py-2 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap">{row.date_time}</td>
                            <td className="py-2 px-4">
                              <span className="font-semibold text-slate-900">{row.customer_name}</span>
                              <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{row.source_type}</span>
                            </td>
                            <td className="py-2 px-4">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                row.channel === 'POS' ? 'bg-purple-100 text-purple-800' :
                                row.channel === 'Transfer' ? 'bg-blue-100 text-blue-800' :
                                row.channel === 'Bank Deposit' ? 'bg-indigo-100 text-indigo-800' :
                                'bg-emerald-100 text-emerald-800'
                              }`}>
                                {row.channel}
                              </span>
                              <span className="ml-1.5 text-[10px] text-slate-500">{row.account_label}</span>
                            </td>
                            <td className="py-2 px-4 font-mono text-[11px] text-slate-600">{row.reference}</td>
                            <td className="py-2 px-4 text-right font-mono font-bold text-slate-950">{getCurrencySymbol()}{Math.round(row.amount).toLocaleString()}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {filteredPaymentCollectionRows.length > 0 && (
                      <tfoot className="bg-slate-900 text-white font-bold">
                        <tr>
                          <td colSpan={4} className="py-2.5 px-4 text-xs">
                            PERIOD TOTAL ({filteredPaymentCollectionRows.length} Transactions)
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-sm text-emerald-300">
                            {getCurrencySymbol()}{Math.round(totalCollected).toLocaleString()}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            );
          })()}
        </div>

        {/* 2c. Dedicated Product Sales Report (Qty. Sold, Unit Price, Gross Sales, Discount, Net Sales, Period) */}
        <div id="printable-product-sales-report" className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <div className="flex items-center space-x-2">
                <Package className="w-4 h-4 text-emerald-600" />
                <h3 className="font-bold text-slate-900 text-sm">Product Sales Report (Quantity &amp; Monetary Value)</h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Itemized product sales showing quantity sold, unit price, gross sales, manual discounts, and net sales for {dateRangeLabel}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 no-print">
              <select
                value={selectedProductSalesSn}
                onChange={(e) => setSelectedProductSalesSn(e.target.value)}
                className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-semibold text-slate-700 max-w-xs"
              >
                <option value="ALL">All Products ({productSalesReportRows.length})</option>
                {productSalesReportRows.map(p => (
                  <option key={p.sn} value={p.sn}>{p.name} ({p.sn})</option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => triggerPrintSection('printing-product-sales')}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold text-xs flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print</span>
              </button>
              <button
                type="button"
                onClick={() => void triggerDownloadPdf('printing-product-sales', `smartsales_product_sales_${getLocalDateString(new Date())}.pdf`, true)}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold text-xs flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
            </div>
          </div>

          {(() => {
            const visibleRows = selectedProductSalesSn === 'ALL'
              ? productSalesReportRows
              : productSalesReportRows.filter(r => r.sn === selectedProductSalesSn);
            const sumQty = Math.round(visibleRows.reduce((s, r) => s + r.qtySold, 0) * 1000) / 1000;
            const sumGross = visibleRows.reduce((s, r) => s + r.grossSales, 0);
            const sumDisc = visibleRows.reduce((s, r) => s + r.discountTotal, 0);
            const sumNet = visibleRows.reduce((s, r) => s + r.netSales, 0);

            return (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Product</th>
                      <th className="py-2.5 px-4 text-center">Qty. Sold</th>
                      <th className="py-2.5 px-4 text-right">Unit Price ({getCurrencySymbol()})</th>
                      <th className="py-2.5 px-4 text-right">Gross Sales ({getCurrencySymbol()})</th>
                      <th className="py-2.5 px-4 text-right">Discount ({getCurrencySymbol()})</th>
                      <th className="py-2.5 px-4 text-right" title={netVatPayable > 0 ? 'Ex-VAT Net Sales (inclusive VAT deducted for accurate margin parity with P&L Card 5)' : 'Net Sales after discounts and returns'}>
                        Net Sales ({getCurrencySymbol()}){netVatPayable > 0 ? ' Ex-VAT' : ''}
                      </th>
                      <th className="py-2.5 px-4 text-center">Period</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {visibleRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400">
                          No product sales recorded for {dateRangeLabel}.
                        </td>
                      </tr>
                    ) : (
                      visibleRows.map(r => (
                        <tr key={r.sn} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4">
                            <strong className="text-slate-900">{r.name}</strong>
                            <span className="block text-[10px] text-slate-400 font-mono">{r.sn}</span>
                          </td>
                          <td className="py-2.5 px-4 text-center font-mono font-bold text-slate-800">
                            {r.qtySold.toLocaleString(undefined, { maximumFractionDigits: 3 })} <span className="text-[10px] font-normal text-slate-400">{r.unit}</span>
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-700">{getCurrencySymbol()}{r.unitPrice.toLocaleString()}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-800">{getCurrencySymbol()}{r.grossSales.toLocaleString()}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-amber-700">
                            {r.discountTotal > 0 ? `-${getCurrencySymbol()}${r.discountTotal.toLocaleString()}` : `${getCurrencySymbol()}0`}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-black text-slate-950">{getCurrencySymbol()}{r.netSales.toLocaleString()}</td>
                          <td className="py-2.5 px-4 text-center text-[11px] text-slate-500 whitespace-nowrap">{r.period}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {visibleRows.length > 0 && (
                    <tfoot className="bg-slate-900 text-white font-bold">
                      <tr>
                        <td className="py-2.5 px-4">TOTALS ({visibleRows.length} Product{visibleRows.length === 1 ? '' : 's'})</td>
                        <td className="py-2.5 px-4 text-center font-mono">{sumQty.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
                        <td className="py-2.5 px-4 text-right text-slate-400">—</td>
                        <td className="py-2.5 px-4 text-right font-mono">{getCurrencySymbol()}{sumGross.toLocaleString()}</td>
                        <td className="py-2.5 px-4 text-right font-mono text-amber-300">-{getCurrencySymbol()}{sumDisc.toLocaleString()}</td>
                        <td className="py-2.5 px-4 text-right font-mono text-emerald-300">{getCurrencySymbol()}{sumNet.toLocaleString()}</td>
                        <td className="py-2.5 px-4 text-center text-[10px] text-slate-300">{dateRangeLabel}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            );
          })()}
        </div>

        {/* 3. Product Profitability Leaderboard & Cost-Floor Risk Matrix */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <div className="flex items-center space-x-2">
                <Sparkles className="w-4 h-4 text-amber-500" />
                <h3 className="font-bold text-slate-900 text-sm">Product Profitability & Cost-Floor Risk Matrix</h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Audit product performance by realized gross margin and identify items selling near or below wholesale cost floors.
              </p>
            </div>

            {/* Filter Pills & Print / Download Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded-lg text-xs">
                <button
                  onClick={() => setMarginFilter('all')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    marginFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Products ({productProfitabilityMatrix.length})
                </button>
                <button
                  onClick={() => setMarginFilter('champions')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    marginFilter === 'champions' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ★ Champions ≥30% ({productProfitabilityMatrix.filter(p => p.status === 'champion').length})
                </button>
                <button
                  onClick={() => setMarginFilter('risks')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                    marginFilter === 'risks' ? 'bg-rose-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ⚠️ Risk Alerts &lt;15% ({productProfitabilityMatrix.filter(p => p.status === 'risk').length})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const rowsToExport = productProfitabilityMatrix
                      .filter(p => marginFilter === 'champions' ? p.status === 'champion' : marginFilter === 'risks' ? p.status === 'risk' : true)
                      .map(p => ({
                        'Product Code': p.sn,
                        'Product Name': p.name,
                        'Category': p.category,
                        'Volume Sold': p.qty,
                        'Volume Available': p.availableQty,
                        'Unit': p.unit,
                        'Net Sales (NGN)': p.revenue,
                        'Historical COGS (NGN)': p.cogs,
                        'Gross Profit (NGN)': p.profit,
                        'Margin (%)': p.margin,
                        'Status': p.status === 'champion' ? 'High-Margin Star' : p.status === 'risk' ? 'Low-Margin Risk' : 'Healthy Margin',
                      }));
                    exportRowsToExcel(`smartsales_profitability_matrix_${new Date().toISOString().slice(0, 10)}.xlsx`, 'Profitability Matrix', rowsToExport);
                  }}
                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold flex items-center space-x-1 shadow-xs cursor-pointer"
                  title="Export Product Profitability Matrix to Excel"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel</span>
                </button>

                <button
                  type="button"
                  onClick={() => void triggerDownloadPdf('printing-profitability-matrix', `smartsales_profitability_matrix_${new Date().toISOString().slice(0, 10)}.pdf`, true)}
                  className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold flex items-center space-x-1 shadow-xs cursor-pointer"
                  title="Download Product Profitability Matrix as PDF soft copy"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  onClick={() => triggerPrintSection('printing-profitability-matrix')}
                  className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold flex items-center space-x-1 shadow-xs cursor-pointer"
                  title="Print Product Profitability Matrix with totals"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Matrix</span>
                </button>
              </div>
            </div>
          </div>

          {/* Filtered Product Profitability Table & Grand Totals Footer */}
          {(() => {
            // Apply active margin tier filter (All / Champions >=30% / Risk Alerts <15%) and compute footer totals
            const filteredMatrix = productProfitabilityMatrix.filter(p => {
              if (marginFilter === 'champions') return p.status === 'champion';
              if (marginFilter === 'risks') return p.status === 'risk';
              return true;
            });
            const totalVolSold = Math.round(filteredMatrix.reduce((s, p) => s + p.qty, 0) * 1000) / 1000;
            const totalVolAvail = Math.round(filteredMatrix.reduce((s, p) => s + p.availableQty, 0) * 1000) / 1000;
            const totalNetSalesVal = filteredMatrix.reduce((s, p) => s + p.revenue, 0);
            const totalCogsVal = filteredMatrix.reduce((s, p) => s + p.cogs, 0);
            const totalProfitVal = filteredMatrix.reduce((s, p) => s + p.profit, 0);
            const overallMarginPct = totalNetSalesVal > 0 ? Math.round((totalProfitVal / totalNetSalesVal) * 100) : 0;

            return (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase">
                    <tr>
                      <th className="py-2.5 px-4">Product Name & Code</th>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4 text-center">Volume Sold</th>
                      <th className="py-2.5 px-4 text-center">Volume Available</th>
                      <th className="py-2.5 px-4 text-right" title={netVatPayable > 0 ? 'Ex-VAT Net Sales (inclusive VAT deducted for accurate margin parity with P&L Card 5)' : 'Net Sales after discounts and returns'}>
                        Net Sales ({getCurrencySymbol()}){netVatPayable > 0 ? ' Ex-VAT' : ''}
                      </th>
                      <th className="py-2.5 px-4 text-right">Historical COGS ({getCurrencySymbol()})</th>
                      <th className="py-2.5 px-4 text-right">Gross Profit ({getCurrencySymbol()})</th>
                      <th className="py-2.5 px-4 text-center">Margin %</th>
                      <th className="py-2.5 px-4 text-center">Profitability Health Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {filteredMatrix.map(p => (
                      <tr key={p.sn} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4">
                          <strong className="text-slate-900">{p.name}</strong>
                          <span className="block text-[10px] text-slate-400 font-mono">{p.sn}</span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {p.category}
                        </td>
                        <td className="py-2.5 px-4 text-center font-mono font-bold text-slate-800">
                          {p.qty.toLocaleString(undefined, { maximumFractionDigits: 3 })} <span className="text-[10px] font-normal text-slate-400">{p.unit}</span>
                        </td>
                        <td className="py-2.5 px-4 text-center font-mono font-bold text-indigo-700 bg-indigo-50/40">
                          {p.availableQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} <span className="text-[10px] font-normal text-indigo-400">{p.unit}</span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                          {getCurrencySymbol()}{p.revenue.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-600">
                          <div>{getCurrencySymbol()}{p.cogs.toLocaleString()}</div>
                          {p.avgUnitCost > 0 && (
                            <span className="block text-[10px] text-slate-400">
                              @ {getCurrencySymbol()}{p.avgUnitCost.toLocaleString()}/{p.unit}
                            </span>
                          )}
                        </td>
                        <td className={`py-2.5 px-4 text-right font-mono font-black ${p.profit < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                          {getCurrencySymbol()}{p.profit.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          <span className={`px-2 py-0.5 rounded font-mono font-bold text-[11px] ${
                            p.margin >= 30 ? 'bg-emerald-100 text-emerald-800' :
                            p.margin >= 15 ? 'bg-blue-100 text-blue-800' :
                            'bg-rose-100 text-rose-800'
                          }`}>
                            {p.margin}%
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-center">
                          {p.status === 'champion' ? (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold border border-emerald-200">
                              ★ High-Margin Star
                            </span>
                          ) : p.status === 'risk' ? (
                            <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 text-[10px] font-bold border border-rose-200">
                              ⚠️ Low-Margin Risk
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold border border-slate-200">
                              ✓ Healthy Margin
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}

                    {filteredMatrix.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-6 text-center text-slate-400 text-xs">
                          No product sales recorded yet in this reporting window.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {filteredMatrix.length > 0 && (
                    <tfoot className="bg-slate-900 text-white font-mono text-xs border-t-2 border-slate-800">
                      <tr>
                        <td className="py-3 px-4 font-sans font-black uppercase tracking-wider" colSpan={2}>
                          GRAND TOTALS ({filteredMatrix.length} Products)
                        </td>
                        <td className="py-3 px-4 text-center font-black text-amber-300">
                          {totalVolSold.toLocaleString(undefined, { maximumFractionDigits: 3 })} Sold
                        </td>
                        <td className="py-3 px-4 text-center font-black text-indigo-300">
                          {totalVolAvail.toLocaleString(undefined, { maximumFractionDigits: 3 })} Avail
                        </td>
                        <td className="py-3 px-4 text-right font-black text-white">
                          {getCurrencySymbol()}{totalNetSalesVal.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-slate-300">
                          {getCurrencySymbol()}{totalCogsVal.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-black text-emerald-400">
                          {getCurrencySymbol()}{totalProfitVal.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-center font-black text-emerald-300">
                          {overallMarginPct}%
                        </td>
                        <td className="py-3 px-4 text-center font-sans text-[10px] text-slate-300">
                          Total Volume & Value
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            );
          })()}
        </div>

      </div>

      {/* Operational Highlights Grid: Top 3 Best-Selling Products & Cashier Performance Leaderboard */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Top 3 Best-Selling Products (6 cols) */}
        <div className="lg:col-span-6 bg-white p-5 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
              <Award className="w-4 h-4 text-amber-500" />
              <span>Top 3 Best-Selling Products</span>
            </h3>
            <span className="text-[11px] text-slate-400">By Sales Volume</span>
          </div>

          <div className="space-y-3">
            {topProducts.length === 0 ? (
              <p className="text-slate-400 text-xs py-4 text-center">No product sales recorded yet.</p>
            ) : (
              topProducts.map((prod, idx) => {
                const percentage = totalQuantitySold > 0 ? Math.round((prod.qty / totalQuantitySold) * 100) : 0;
                return (
                  <div key={prod.sn} className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center space-x-2">
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center font-bold text-[10px] text-white ${
                          idx === 0 ? 'bg-amber-500' : idx === 1 ? 'bg-slate-400' : 'bg-amber-700'
                        }`}>
                          {idx + 1}
                        </span>
                        <div>
                          <span className="font-bold text-slate-900">{prod.name}</span>
                          <span className="font-mono text-[10px] text-slate-400 ml-1.5">{prod.sn}</span>
                        </div>
                      </div>
                      <div className="text-right font-mono font-bold text-slate-900">
                        {getCurrencySymbol()}{prod.revenue.toLocaleString()}
                      </div>
                    </div>

                    {/* Progress bar */}
                    <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-emerald-600 h-full rounded-full transition-all duration-500"
                        style={{ width: `${Math.max(percentage, 5)}%` }}
                      />
                    </div>

                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>Total Sold: <strong className="text-slate-800">{prod.qty} KG</strong></span>
                      <span>{percentage}% of volume</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Cashier Leaderboard (6 cols) */}
        <div className="lg:col-span-6 bg-white p-5 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
              <Users className="w-4 h-4 text-emerald-600" />
              <span>Cashier Performance Leaderboard</span>
            </h3>
            <span className="text-[11px] text-slate-400">Target: {getCurrencySymbol()}100,000 / day</span>
          </div>

          <div className="space-y-3">
            {staffPerformance.map((staff, idx) => {
              const isTop = idx === 0;
              return (
                <div key={staff.staff_id} className="p-3 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between text-xs">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-full bg-slate-900 text-emerald-400 font-bold flex items-center justify-center border border-slate-700 font-mono text-sm shrink-0">
                      {staff.staff_name.split(' ').map(n => n[0]).join('')}
                    </div>
                    <div>
                      <div className="font-bold text-slate-900 flex items-center space-x-1.5">
                        <span>{staff.staff_name}</span>
                        {isTop && (
                          <span className="px-1.5 py-0.2 bg-amber-100 text-amber-800 text-[9px] font-bold rounded">
                            Top Cashier
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {staff.role} • {staff.staff_id}
                      </div>
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="font-mono font-bold text-slate-900 text-sm">
                      {getCurrencySymbol()}{staff.revenue.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {staff.orders} sales
                      {staff.totalDiscounts > 0 && (
                        <span className="text-amber-700 font-semibold ml-1">
                          • {getCurrencySymbol()}{staff.totalDiscounts.toLocaleString()} disc ({staff.discountOrdersCount})
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

      </div>

      {/* Inventory Risk & Tender Split Grid: Expiry/Low-Stock Alerts + Payment Mode Breakdown Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Inventory Action Alerts (7 cols) */}
        <div className="lg:col-span-7 bg-white p-5 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              <span>Real-Time Inventory Action Alerts</span>
            </h3>
            <span className="text-[11px] text-slate-400">Automated purchase triggers</span>
          </div>

          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {/* Expiring Soon */}
            {expiringProducts.map(prod => {
              const expiry = new Date(prod.expiry_date);
              const diffDays = Math.ceil((expiry.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
              return (
                <div key={`exp-${prod.item_sn}`} className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-2">
                      <span className="px-1.5 py-0.2 rounded bg-amber-600 text-white font-bold text-[9px]">
                        EXPIRING SOON
                      </span>
                      <strong className="text-slate-900">{prod.item_name}</strong>
                      <span className="font-mono text-[10px] text-slate-400">{prod.item_sn}</span>
                    </div>
                    <div className="text-amber-800 text-[11px]">
                      {prod.quantity} {prod.product_measure_unit} left • Expires on {prod.expiry_date} ({diffDays} days left)
                    </div>
                  </div>

                  <span className="text-xs font-bold text-amber-900">
                    Apply Clearance Discount
                  </span>
                </div>
              );
            })}

            {/* Low Stock */}
            {lowStockProducts.map(prod => {
              const supplier = suppliers.find(s => s.supplier_id === prod.supplier_id);
              return (
                <div key={`low-${prod.item_sn}`} className="p-3 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-2">
                      <span className="px-1.5 py-0.2 rounded bg-rose-600 text-white font-bold text-[9px]">
                        LOW STOCK
                      </span>
                      <strong className="text-slate-900">{prod.item_name}</strong>
                      <span className="font-mono text-[10px] text-slate-400">{prod.item_sn}</span>
                    </div>
                    <div className="text-rose-800 text-[11px]">
                      Current stock: <strong className="font-mono">{prod.quantity} {prod.product_measure_unit}</strong> (Reorder trigger: {prod.reorder_level} {prod.product_measure_unit})
                    </div>
                  </div>

                  {onQuickReorder && (
                    <button
                      onClick={() => onQuickReorder(prod.supplier_id, prod.item_sn)}
                      className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded font-bold text-[11px] shadow-xs"
                    >
                      Reorder PO
                    </button>
                  )}
                </div>
              );
            })}

            {expiringProducts.length === 0 && lowStockProducts.length === 0 && (
              <div className="py-8 text-center text-slate-400 text-xs">
                All inventory levels are healthy and no items are expiring soon.
              </div>
            )}
          </div>
        </div>

        {/* Payment Channels Breakdown (5 cols) */}
        <div className="lg:col-span-5 bg-white p-5 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-sm flex items-center space-x-2">
              <CreditCard className="w-4 h-4 text-emerald-600" />
              <span>Payment Mode Breakdown</span>
            </h3>
            <span className="text-[10px] text-slate-400 font-mono">
              {relevantSales.length} Total Txns
            </span>
          </div>

          <div className="space-y-3 text-xs">
            {/* Cash */}
            <div className="p-3 bg-emerald-50/60 rounded-xl border border-emerald-200 space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center space-x-2 font-bold text-emerald-950">
                  <Banknote className="w-4 h-4 text-emerald-600" />
                  <span>Cash Collections</span>
                </div>
                <span className="font-mono font-bold text-emerald-900 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.cash.amount.toLocaleString()}
                </span>
              </div>
              <div className="w-full bg-emerald-200/60 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-emerald-600 h-full rounded-full transition-all"
                  style={{ width: `${paymentReconciliation.cash.percentage}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] text-emerald-800">
                <span>{paymentReconciliation.cash.count} Cash payments ({paymentReconciliation.cash.percentage}% share)</span>
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.cash.avgTicket.toLocaleString()}</span>
              </div>
            </div>

            {/* Bank Transfer */}
            <div className="p-3 bg-blue-50/60 rounded-xl border border-blue-200 space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center space-x-2 font-bold text-blue-950">
                  <Building2 className="w-4 h-4 text-blue-600" />
                  <span>Bank Transfers</span>
                </div>
                <span className="font-mono font-bold text-blue-900 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.transfer.amount.toLocaleString()}
                </span>
              </div>
              <div className="w-full bg-blue-200/60 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-blue-600 h-full rounded-full transition-all"
                  style={{ width: `${paymentReconciliation.transfer.percentage}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] text-blue-800">
                <span>{paymentReconciliation.transfer.count} Direct transfers ({paymentReconciliation.transfer.percentage}% share)</span>
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.transfer.avgTicket.toLocaleString()}</span>
              </div>
            </div>

            {/* POS Terminal */}
            <div className="p-3 bg-purple-50/60 rounded-xl border border-purple-200 space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center space-x-2 font-bold text-purple-950">
                  <CreditCard className="w-4 h-4 text-purple-600" />
                  <span>POS Terminal / Card</span>
                </div>
                <span className="font-mono font-bold text-purple-900 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.pos.amount.toLocaleString()}
                </span>
              </div>
              <div className="w-full bg-purple-200/60 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-purple-600 h-full rounded-full transition-all"
                  style={{ width: `${paymentReconciliation.pos.percentage}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] text-purple-800">
                <span>{paymentReconciliation.pos.count} POS Card settlements ({paymentReconciliation.pos.percentage}% share)</span>
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.pos.avgTicket.toLocaleString()}</span>
              </div>
            </div>

            {/* Customer Credit & Debt Sales */}
            <div className="p-3 bg-indigo-50/60 rounded-xl border border-indigo-200 space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center space-x-2 font-bold text-indigo-950">
                  <Clock className="w-4 h-4 text-indigo-600" />
                  <span>Credit / Debt Sales</span>
                </div>
                <span className="font-mono font-bold text-indigo-900 text-sm">
                  {getCurrencySymbol()}{creditDebtSummary.periodGrossCreditInvoiced.toLocaleString()}
                </span>
              </div>
              <div className="w-full bg-indigo-200/60 h-2 rounded-full overflow-hidden flex">
                <div
                  className="bg-emerald-500 h-full transition-all"
                  style={{ width: `${creditDebtSummary.periodGrossCreditInvoiced > 0 ? (creditDebtSummary.periodCreditDownPayments / creditDebtSummary.periodGrossCreditInvoiced) * 100 : 0}%` }}
                  title="Down Payments Collected"
                />
                <div
                  className="bg-indigo-600 h-full transition-all"
                  style={{ width: `${creditDebtSummary.periodGrossCreditInvoiced > 0 ? (creditDebtSummary.periodNewDebtIncurred / creditDebtSummary.periodGrossCreditInvoiced) * 100 : 0}%` }}
                  title="Unpaid Debt (Receivables)"
                />
              </div>
              <div className="flex justify-between text-[11px] text-indigo-900 flex-wrap gap-1">
                <span>
                  {creditDebtSummary.periodCreditSalesCount} Credit orders ({getCurrencySymbol()}{creditDebtSummary.periodCreditDownPayments.toLocaleString()} deposit
                  {creditDebtSummary.periodCreditRefunds > 0 ? ` • -${getCurrencySymbol()}${creditDebtSummary.periodCreditRefunds.toLocaleString()} returned` : ''})
                </span>
                <span className={`font-semibold ${creditDebtSummary.periodNewDebtIncurred > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                  {getCurrencySymbol()}{creditDebtSummary.periodNewDebtIncurred.toLocaleString()} unpaid debt
                </span>
              </div>
            </div>

            {/* Split Payments Notice */}
            {paymentReconciliation.splitTransactions.count > 0 && (
              <div className="p-2 bg-slate-100 rounded-lg border border-slate-200 text-[11px] text-slate-700 flex items-center justify-between">
                <span className="flex items-center space-x-1.5">
                  <Split className="w-3.5 h-3.5 text-slate-600" />
                  <span>Split-Tender Orders: <strong>{paymentReconciliation.splitTransactions.count} transactions</strong></span>
                </span>
                <span className="font-mono font-semibold">{getCurrencySymbol()}{paymentReconciliation.splitTransactions.totalAmount.toLocaleString()} routed</span>
              </div>
            )}
          </div>
        </div>

      </div>

      {/* Full-Width Payment Reconciliation & Shift Audit Suite:
          5 highlight cards, channel audit table, 5-pillar cash/credit strip, cashier handover matrix, and POS/bank audit */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
        
        {/* Section Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-200 gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <span>Daily & Periodic Payment Mode Reconciliation Ledger</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Accurate breakdown of counts and monetary values for Cash, Bank Transfers, and POS Terminal cards for: <strong className="text-slate-800 font-semibold">{dateRangeLabel}</strong>
            </p>
          </div>

          <div className="flex items-center space-x-2">
            <span className="px-3 py-1 bg-emerald-50 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold font-mono">
              Total Reconciled: {getCurrencySymbol()}{paymentReconciliation.totalReconciled.toLocaleString()}
            </span>
          </div>
        </div>

        {/* 5 Reconciliation Highlight Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          
          {/* Card 1: Cash in Drawer */}
          <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs text-emerald-800">
              <span className="font-bold flex items-center space-x-1.5">
                <Banknote className="w-4 h-4 text-emerald-600" />
                <span>Net Cash in Drawer</span>
              </span>
              <span className="px-2 py-0.5 bg-emerald-200 text-emerald-900 rounded font-bold text-[10px]">
                {paymentReconciliation.cash.percentage}% Share
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-emerald-950">
              {getCurrencySymbol()}{paymentReconciliation.cash.amount.toLocaleString()}
            </div>
            <div className="text-[11px] text-emerald-700 flex justify-between pt-1 border-t border-emerald-200/60">
              <span>{paymentReconciliation.cash.count} Cash Payments</span>
              {paymentReconciliation.cash.refunds > 0 ? (
                <span className="text-rose-700 font-bold">-{getCurrencySymbol()}{paymentReconciliation.cash.refunds.toLocaleString()} refunded</span>
              ) : (
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.cash.avgTicket.toLocaleString()}</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 italic">
              Gross: {getCurrencySymbol()}{paymentReconciliation.cash.gross.toLocaleString()}. Deducted from active cashier drawer floats.
            </div>
          </div>

          {/* Card 2: Bank Transfers */}
          <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs text-blue-800">
              <span className="font-bold flex items-center space-x-1.5">
                <Building2 className="w-4 h-4 text-blue-600" />
                <span>Net Bank Transfers</span>
              </span>
              <span className="px-2 py-0.5 bg-blue-200 text-blue-900 rounded font-bold text-[10px]">
                {paymentReconciliation.transfer.percentage}% Share
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-blue-950">
              {getCurrencySymbol()}{paymentReconciliation.transfer.amount.toLocaleString()}
            </div>
            <div className="text-[11px] text-blue-700 flex justify-between pt-1 border-t border-blue-200/60">
              <span>{paymentReconciliation.transfer.count} Inbound Transfers</span>
              {paymentReconciliation.transfer.refunds > 0 ? (
                <span className="text-rose-700 font-bold">-{getCurrencySymbol()}{paymentReconciliation.transfer.refunds.toLocaleString()} refunded</span>
              ) : (
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.transfer.avgTicket.toLocaleString()}</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 italic">
              Gross: {getCurrencySymbol()}{paymentReconciliation.transfer.gross.toLocaleString()}. Deducted against assigned commercial accounts.
            </div>
          </div>

          {/* Card 3: POS Terminal / Card */}
          <div className="p-4 bg-purple-50/70 border border-purple-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs text-purple-800">
              <span className="font-bold flex items-center space-x-1.5">
                <CreditCard className="w-4 h-4 text-purple-600" />
                <span>Net POS Terminal</span>
              </span>
              <span className="px-2 py-0.5 bg-purple-200 text-purple-900 rounded font-bold text-[10px]">
                {paymentReconciliation.pos.percentage}% Share
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-purple-950">
              {getCurrencySymbol()}{paymentReconciliation.pos.amount.toLocaleString()}
            </div>
            <div className="text-[11px] text-purple-700 flex justify-between pt-1 border-t border-purple-200/60">
              <span>{paymentReconciliation.pos.count} Settlements</span>
              {paymentReconciliation.pos.refunds > 0 ? (
                <span className="text-rose-700 font-bold">-{getCurrencySymbol()}{paymentReconciliation.pos.refunds.toLocaleString()} refunded</span>
              ) : (
                <span>Avg: {getCurrencySymbol()}{paymentReconciliation.pos.avgTicket.toLocaleString()}</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 italic">
              Gross: {getCurrencySymbol()}{paymentReconciliation.pos.gross.toLocaleString()}. Reconciled against merchant batch settlement.
            </div>
          </div>

          {/* Card 4: Returns & Split Cross-Tender */}
          <div className="p-4 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs text-amber-800">
              <span className="font-bold flex items-center space-x-1.5">
                <RotateCcw className="w-4 h-4 text-amber-600" />
                <span>Returns & Deductions</span>
              </span>
              <span className="px-2 py-0.5 bg-amber-200 text-amber-900 rounded font-bold text-[10px]">
                {paymentReconciliation.totalRefunds > 0 ? 'Deducted' : 'Clean'}
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-amber-950">
              {getCurrencySymbol()}{paymentReconciliation.totalRefunds.toLocaleString()}
            </div>
            <div className="text-[11px] text-amber-800 flex justify-between pt-1 border-t border-amber-200/60">
              <span>{totalRefundCount} Refunds Processed</span>
              <span className="text-emerald-700 font-bold">100% Balanced</span>
            </div>
            <div className="text-[10px] text-slate-500 italic">
              {paymentReconciliation.splitTransactions.count} split-tender orders verified and segregated.
            </div>
          </div>

          {/* Card 5: Credit & Receivables Ledger */}
          <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-xs text-indigo-800">
              <span className="font-bold flex items-center space-x-1.5">
                <Clock className="w-4 h-4 text-indigo-600" />
                <span>Credit Receivables</span>
              </span>
              <span className="px-2 py-0.5 bg-indigo-200 text-indigo-900 rounded font-bold text-[10px]">
                {creditDebtSummary.periodCreditSalesCount} Credit Orders
              </span>
            </div>
            <div className="text-2xl font-black font-mono text-indigo-950">
              {getCurrencySymbol()}{creditDebtSummary.periodNewDebtIncurred.toLocaleString()}
            </div>
            <div className="text-[11px] text-indigo-700 flex justify-between pt-1 border-t border-indigo-200/60">
              <span>New Debt Incurred</span>
              <span className="text-emerald-700 font-bold">{getCurrencySymbol()}{creditDebtSummary.periodDebtSettlements.toLocaleString()} recovered</span>
            </div>
            <div className="text-[10px] text-slate-500 italic">
              Live portfolio: {getCurrencySymbol()}{creditDebtSummary.totalOutstandingReceivables.toLocaleString()} due across {creditDebtSummary.activeDebtorCount} debtors.
            </div>
          </div>

        </div>

        {/* Detailed Payment Mode Audit Summary Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[11px]">
              <tr>
                <th className="py-3 px-4">Payment Mode / Channel</th>
                <th className="py-3 px-4 text-center">Txn Count</th>
                <th className="py-3 px-4 text-right">Gross Collected ({getCurrencySymbol()})</th>
                <th className="py-3 px-4 text-right">Refunds Deducted ({getCurrencySymbol()})</th>
                <th className="py-3 px-4 text-right">Net Reconciled ({getCurrencySymbol()})</th>
                <th className="py-3 px-4 text-center">Share</th>
                <th className="py-3 px-4">Reconciliation & Management Verification Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {/* Cash Row */}
              <tr className="hover:bg-slate-50">
                <td className="py-3 px-4 font-bold text-slate-900 flex items-center space-x-2">
                  <Banknote className="w-4 h-4 text-emerald-600" />
                  <span>Physical Cash (Counter Drawer)</span>
                </td>
                <td className="py-3 px-4 text-center font-bold font-mono">
                  {paymentReconciliation.cash.count}
                </td>
                <td className="py-3 px-4 text-right font-mono font-medium text-slate-800">
                  {getCurrencySymbol()}{paymentReconciliation.cash.gross.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-right font-mono font-bold text-rose-600">
                  {paymentReconciliation.cash.refunds > 0 ? `-${getCurrencySymbol()}${paymentReconciliation.cash.refunds.toLocaleString()}` : `${getCurrencySymbol()}0`}
                </td>
                <td className="py-3 px-4 text-right font-black font-mono text-emerald-700 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.cash.amount.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-center font-bold text-slate-800">
                  {paymentReconciliation.cash.percentage}%
                </td>
                <td className="py-3 px-4 text-slate-500 text-[11px]">
                  Physical cash count in cashier till. Reconcile against opening float and closing envelope handover.
                </td>
              </tr>

              {/* Bank Transfer Row */}
              <tr className="hover:bg-slate-50">
                <td className="py-3 px-4 font-bold text-slate-900 flex items-center space-x-2">
                  <Building2 className="w-4 h-4 text-blue-600" />
                  <span>Direct Bank Transfers</span>
                </td>
                <td className="py-3 px-4 text-center font-bold font-mono">
                  {paymentReconciliation.transfer.count}
                </td>
                <td className="py-3 px-4 text-right font-mono font-medium text-slate-800">
                  {getCurrencySymbol()}{paymentReconciliation.transfer.gross.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-right font-mono font-bold text-rose-600">
                  {paymentReconciliation.transfer.refunds > 0 ? `-${getCurrencySymbol()}${paymentReconciliation.transfer.refunds.toLocaleString()}` : `${getCurrencySymbol()}0`}
                </td>
                <td className="py-3 px-4 text-right font-black font-mono text-blue-700 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.transfer.amount.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-center font-bold text-slate-800">
                  {paymentReconciliation.transfer.percentage}%
                </td>
                <td className="py-3 px-4 text-slate-500 text-[11px]">
                  Check corporate bank account alerts / bank statement session IDs to confirm credit reflection.
                </td>
              </tr>

              {/* POS Terminal Row */}
              <tr className="hover:bg-slate-50">
                <td className="py-3 px-4 font-bold text-slate-900 flex items-center space-x-2">
                  <CreditCard className="w-4 h-4 text-purple-600" />
                  <span>POS Terminal / Debit Card</span>
                </td>
                <td className="py-3 px-4 text-center font-bold font-mono">
                  {paymentReconciliation.pos.count}
                </td>
                <td className="py-3 px-4 text-right font-mono font-medium text-slate-800">
                  {getCurrencySymbol()}{paymentReconciliation.pos.gross.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-right font-mono font-bold text-rose-600">
                  {paymentReconciliation.pos.refunds > 0 ? `-${getCurrencySymbol()}${paymentReconciliation.pos.refunds.toLocaleString()}` : `${getCurrencySymbol()}0`}
                </td>
                <td className="py-3 px-4 text-right font-black font-mono text-purple-700 text-sm">
                  {getCurrencySymbol()}{paymentReconciliation.pos.amount.toLocaleString()}
                </td>
                <td className="py-3 px-4 text-center font-bold text-slate-800">
                  {paymentReconciliation.pos.percentage}%
                </td>
                <td className="py-3 px-4 text-slate-500 text-[11px]">
                  Print End-Of-Day batch summary from physical POS merchant machine and match total approved sums.
                </td>
              </tr>

              {/* Customer Credit / Receivables Row */}
              {(paymentReconciliation.creditReceivables.gross > 0 || paymentReconciliation.creditReceivables.count > 0) && (
                <tr className="hover:bg-slate-50 bg-indigo-50/40">
                  <td className="py-3 px-4 font-bold text-indigo-950 flex items-center space-x-2">
                    <Clock className="w-4 h-4 text-indigo-600" />
                    <span>Credit Sales Issued (Unpaid Receivables)</span>
                  </td>
                  <td className="py-3 px-4 text-center font-bold font-mono text-indigo-900">
                    {paymentReconciliation.creditReceivables.count}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-medium text-slate-800">
                    {getCurrencySymbol()}{paymentReconciliation.creditReceivables.gross.toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-rose-600">
                    {paymentReconciliation.creditReceivables.refunds > 0 ? `-${getCurrencySymbol()}${paymentReconciliation.creditReceivables.refunds.toLocaleString()}` : `${getCurrencySymbol()}0`}
                  </td>
                  <td className="py-3 px-4 text-right font-black font-mono text-indigo-700 text-sm">
                    {getCurrencySymbol()}{paymentReconciliation.creditReceivables.amount.toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-center font-bold text-slate-500">
                    N/A
                  </td>
                  <td className="py-3 px-4 text-slate-500 text-[11px]">
                    Customer debt extended (net of returned credit goods). Recorded in Customer Accounts ledger; excluded from cash/bank drawer totals.
                  </td>
                </tr>
              )}

              {/* Grand Total Row */}
              <tr className="bg-slate-50/90 font-bold border-t-2 border-slate-300 text-slate-900">
                <td className="py-3.5 px-4 font-extrabold uppercase">
                  Total Reconciled Cash & Bank Collections
                </td>
                <td className="py-3.5 px-4 text-center font-mono font-bold text-slate-950">
                  {paymentReconciliation.cash.count + paymentReconciliation.transfer.count + paymentReconciliation.pos.count} txns
                </td>
                <td className="py-3.5 px-4 text-right font-mono font-bold text-slate-900">
                  {getCurrencySymbol()}{paymentReconciliation.totalGross.toLocaleString()}
                </td>
                <td className="py-3.5 px-4 text-right font-mono font-bold text-rose-600">
                  {paymentReconciliation.totalRefunds > 0 ? `-${getCurrencySymbol()}${paymentReconciliation.totalRefunds.toLocaleString()}` : `${getCurrencySymbol()}0`}
                </td>
                <td className="py-3.5 px-4 text-right font-mono font-black text-emerald-800 text-base">
                  {getCurrencySymbol()}{paymentReconciliation.totalReconciled.toLocaleString()}
                </td>
                <td className="py-3.5 px-4 text-center font-extrabold text-emerald-700">
                  100%
                </td>
                <td className="py-3.5 px-4 text-emerald-800 font-bold text-[11px]">
                  ✓ All counter sales, credit down payments, and debt settlements mathematically balanced.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* 5-Pillar Cash & Credit Reconciliation Summary Pill Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-1">
          <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
            <span className="text-[10px] text-slate-500 font-bold uppercase block">1. Direct Counter Sales</span>
            <span className="text-sm font-mono font-bold text-slate-900">{getCurrencySymbol()}{paymentReconciliation.directSalesCollections.toLocaleString()}</span>
          </div>
          <div className="p-2.5 bg-blue-50/60 rounded-xl border border-blue-200">
            <span className="text-[10px] text-blue-800 font-bold uppercase block">2. Credit Down Payments</span>
            <span className="text-sm font-mono font-bold text-blue-900">{getCurrencySymbol()}{paymentReconciliation.creditDownPaymentsCollected.toLocaleString()}</span>
          </div>
          <div className="p-2.5 bg-emerald-50/60 rounded-xl border border-emerald-200">
            <span className="text-[10px] text-emerald-800 font-bold uppercase block">3. Past Debt Recoveries</span>
            <span className="text-sm font-mono font-bold text-emerald-900">{getCurrencySymbol()}{paymentReconciliation.debtRecoveriesCollected.toLocaleString()}</span>
          </div>
          <div className="p-2.5 bg-amber-50/60 rounded-xl border border-amber-200">
            <span className="text-[10px] text-amber-800 font-bold uppercase block">4. New Debt Incurred</span>
            <span className="text-sm font-mono font-bold text-amber-950">{getCurrencySymbol()}{creditDebtSummary.periodNewDebtIncurred.toLocaleString()}</span>
          </div>
          <div className="p-2.5 bg-indigo-50/60 rounded-xl border border-indigo-200">
            <span className="text-[10px] text-indigo-800 font-bold uppercase block">5. Total Live Debt Due</span>
            <span className="text-sm font-mono font-black text-indigo-950">{getCurrencySymbol()}{creditDebtSummary.totalOutstandingReceivables.toLocaleString()}</span>
            <span className="text-[9px] text-indigo-700 block mt-0.5">{creditDebtSummary.activeDebtorCount} Active Debtors</span>
          </div>
        </div>

        {/* Cashier Shift Payment Balancing Matrix (Management Shift Reconciliation) */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-slate-900 text-xs flex items-center space-x-1.5">
              <Users className="w-4 h-4 text-slate-600" />
              <span>Cashier Shift Handover & Payment Collection Matrix</span>
            </h4>
            <span className="text-[11px] text-slate-500">
              Audit cash, transfers, and POS card takings per staff member (net of refunds)
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase">
                <tr>
                  <th className="py-2.5 px-4">Cashier / Staff</th>
                  <th className="py-2.5 px-4 text-center">Orders</th>
                  <th className="py-2.5 px-4 text-right">Net Cash Collected</th>
                  <th className="py-2.5 px-4 text-right">Net Bank Transfers</th>
                  <th className="py-2.5 px-4 text-right">Net POS Terminal</th>
                  <th className="py-2.5 px-4 text-right">Refunds Deducted</th>
                  <th className="py-2.5 px-4 text-right">Net Shift Sales</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {cashierPaymentBreakdown.map(staff => (
                  <tr key={staff.staff_id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-bold text-slate-900">{staff.staff_name}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{staff.staff_id} • {staff.role}</div>
                    </td>
                    <td className="py-2.5 px-4 text-center font-mono font-medium">
                      {staff.orders}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-700">
                      {getCurrencySymbol()}{staff.cash.amount.toLocaleString()}
                      <span className="block text-[10px] text-slate-400 font-normal">
                        {staff.cash.refunds > 0 ? `Gross ${getCurrencySymbol()}${staff.cash.gross.toLocaleString()}` : `(${staff.cash.count} cash txns)`}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-blue-700">
                      {getCurrencySymbol()}{staff.transfer.amount.toLocaleString()}
                      <span className="block text-[10px] text-slate-400 font-normal">
                        {staff.transfer.refunds > 0 ? `Gross ${getCurrencySymbol()}${staff.transfer.gross.toLocaleString()}` : `(${staff.transfer.count} transfers)`}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-purple-700">
                      {getCurrencySymbol()}{staff.pos.amount.toLocaleString()}
                      <span className="block text-[10px] text-slate-400 font-normal">
                        {staff.pos.refunds > 0 ? `Gross ${getCurrencySymbol()}${staff.pos.gross.toLocaleString()}` : `(${staff.pos.count} POS txns)`}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-rose-600">
                      {staff.totalRefund > 0 ? `-${getCurrencySymbol()}${staff.totalRefund.toLocaleString()}` : `${getCurrencySymbol()}0`}
                      {staff.refundCount > 0 && (
                        <span className="block text-[10px] text-rose-400 font-normal">({staff.refundCount} refunds)</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-black text-slate-900">
                      {getCurrencySymbol()}{staff.totalRev.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* POS Terminals & Direct Transfer Collections Breakdown */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <CreditCard className="w-4 h-4 text-purple-600" />
              <h3 className="font-bold text-slate-900 text-xs">
                POS Terminals & Bank Accounts Audit Matrix
              </h3>
            </div>
            <span className="text-[10px] text-slate-500 font-mono">
              {posTerminals.length} configured devices & settlement accounts
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-semibold border-b border-slate-200 text-[10px]">
                <tr>
                  <th className="py-2.5 px-4">Terminal / Bank Account</th>
                  <th className="py-2.5 px-4">Type & Provider</th>
                  <th className="py-2.5 px-4">Account / Terminal ID</th>
                  <th className="py-2.5 px-4">Assigned Location</th>
                  <th className="py-2.5 px-4 text-center">Tagged Txns</th>
                  <th className="py-2.5 px-4 text-right">Gross ({getCurrencySymbol()})</th>
                  <th className="py-2.5 px-4 text-right">Refunds ({getCurrencySymbol()})</th>
                  <th className="py-2.5 px-4 text-right">Net Settled ({getCurrencySymbol()})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {terminalBreakdown.map(term => (
                  <tr key={term.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-bold text-slate-900 flex items-center space-x-1.5">
                        <span>{term.name}</span>
                        {term.is_default && <span className="text-[9px] bg-amber-50 text-amber-700 px-1 rounded font-semibold border border-amber-200">Default</span>}
                      </div>
                      <div className="text-[10px] text-slate-400">{term.bank_name}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                        {term.provider} • {term.type === 'POS_TERMINAL' ? 'POS' : 'Bank'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">
                      <div>{term.account_number}</div>
                      {term.terminal_id && <div className="text-[10px] text-slate-400">TID: {term.terminal_id}</div>}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 text-[11px]">
                      {term.assigned_location || 'General Desk'}
                    </td>
                    <td className="py-2.5 px-4 text-center font-mono font-medium">
                      {term.count}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-medium text-slate-700">
                      {getCurrencySymbol()}{term.grossAmount.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-rose-600">
                      {term.refundAmount > 0 ? `-${getCurrencySymbol()}${term.refundAmount.toLocaleString()}` : `${getCurrencySymbol()}0`}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-700">
                      {getCurrencySymbol()}{term.amount.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

      </div>

      {/* Itemized Sales Report & Transaction Ledger (searchable, payment-filterable, sortable, with Excel/PDF/Print exports) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/70">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>Sales Report & Transaction Ledger</span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                {sortedSalesReport.length} Txns
              </span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Filtered by <strong>{dateRangeLabel}</strong> • Sorted by transaction timestamp ({salesSortOrder === 'desc' ? 'Newest First' : 'Oldest First'})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              value={salesSearchQuery}
              onChange={(e) => setSalesSearchQuery(e.target.value)}
              placeholder="Search Tx ID, Invoice, Cashier, Customer..."
              className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-slate-800 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500 min-w-[220px]"
            />

            <select
              value={salesPaymentFilter}
              onChange={(e) => setSalesPaymentFilter(e.target.value)}
              className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-slate-700 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
            >
              <option value="All">All Payment Modes</option>
              <option value="Cash">Cash</option>
              <option value="POS">POS Terminal</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Credit / Pay Later">Credit / Pay Later</option>
              <option value="Split">Split Payment</option>
            </select>

            <button
              type="button"
              onClick={() => setSalesSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
              className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-lg font-semibold flex items-center space-x-1"
              title="Toggle chronological sort order"
            >
              <Clock className="w-3.5 h-3.5 text-slate-500" />
              <span>{salesSortOrder === 'desc' ? 'Newest First ↓' : 'Oldest First ↑'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const exportData = sortedSalesReport.map(sale => {
                  const emp = employees.find(e => e.staff_id === sale.staff_id);
                  const cust = customers.find(c => c.customer_id === sale.customer_id);
                  const itemCount = Array.isArray(sale.items)
                    ? sale.items.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0)
                    : 1;
                  return {
                    'Date & Time': sale.date_time || (sale as any).timestamp || '',
                    'Invoice / Tx ID': (sale as any).invoice_number || sale.transaction_id,
                    'Transaction ID': sale.transaction_id,
                    'Cashier': (sale as any).staff_name || emp?.staff_name || sale.staff_id || '',
                    'Customer': (sale as any).customer_name || cust?.full_name || 'Walk-in Customer',
                    'Items Qty': Math.round(itemCount * 100) / 100,
                    'Payment Mode': sale.payment_method,
                    'Discount (NGN)': Number(sale.discount_applied) || 0,
                    'Net Total (NGN)': Number(sale.final_amount) || 0,
                  };
                });
                exportRowsToExcel(`smartsales_sales_report_${new Date().toISOString().slice(0, 10)}.xlsx`, 'Sales Report', exportData);
              }}
              className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold flex items-center space-x-1.5 shadow-xs"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Export Excel</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadReportPdf}
              className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold flex items-center space-x-1.5 shadow-xs cursor-pointer"
              title="Download Sales Report as a soft-copy PDF file"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>

            <button
              type="button"
              onClick={handlePrintReport}
              className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold flex items-center space-x-1.5 shadow-xs cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Sales Report</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase sticky top-0 z-10">
              <tr>
                <th className="py-2.5 px-4">Date & Time</th>
                <th className="py-2.5 px-4">Invoice / Tx ID</th>
                <th className="py-2.5 px-4">Cashier</th>
                <th className="py-2.5 px-4">Customer</th>
                <th className="py-2.5 px-4 text-center">Items</th>
                <th className="py-2.5 px-4">Payment Mode</th>
                <th className="py-2.5 px-4 text-right">Discount ({getCurrencySymbol()})</th>
                <th className="py-2.5 px-4 text-right">Net Total ({getCurrencySymbol()})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {sortedSalesReport.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    No sales transactions found for the selected date range and filters.
                  </td>
                </tr>
              ) : (
                sortedSalesReport
                  .slice((salesLedgerPage - 1) * SALES_PAGE_SIZE, salesLedgerPage * SALES_PAGE_SIZE)
                  .map((sale) => {
                    const meta = indexedSaleById.get(sale.transaction_id);
                    const formattedDate = meta?.formattedDate || sale.date_time || '—';
                    const itemCount = meta?.itemCount ?? 1;
                    return (
                      <tr key={sale.transaction_id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap text-slate-600">{formattedDate}</td>
                        <td className="py-2.5 px-4 font-mono font-bold text-slate-900">
                          <div>{(sale as any).invoice_number || sale.transaction_id}</div>
                          {(sale as any).invoice_number && (
                            <div className="text-[10px] font-normal text-slate-400">{sale.transaction_id}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">{meta?.cashierName || sale.staff_id || '—'}</td>
                        <td className="py-2.5 px-4 text-slate-700">{meta?.customerName || 'Walk-in Customer'}</td>
                        <td className="py-2.5 px-4 text-center font-mono">{Math.round(itemCount * 100) / 100}</td>
                        <td className="py-2.5 px-4">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-800">
                            {sale.payment_method}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-rose-600">
                          {(Number(sale.discount_applied) || 0) > 0 ? `-${getCurrencySymbol()}${Number(sale.discount_applied).toLocaleString()}` : `${getCurrencySymbol()}0`}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-700">
                          {getCurrencySymbol()}{(Number(sale.final_amount) || 0).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
              )}
            </tbody>
          </table>
        </div>
        {sortedSalesReport.length > SALES_PAGE_SIZE && (() => {
          const totalPages = Math.ceil(sortedSalesReport.length / SALES_PAGE_SIZE);
          const startRow = (salesLedgerPage - 1) * SALES_PAGE_SIZE + 1;
          const endRow = Math.min(sortedSalesReport.length, salesLedgerPage * SALES_PAGE_SIZE);
          return (
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="text-slate-600 font-medium">
                Showing <strong className="text-slate-900">{startRow}–{endRow}</strong> of <strong className="text-slate-900">{sortedSalesReport.length.toLocaleString()}</strong> transactions (Excel exports all rows)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={salesLedgerPage <= 1}
                  onClick={() => setSalesLedgerPage(p => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Previous
                </button>
                <span className="font-mono font-bold text-slate-700 px-2">
                  Page {salesLedgerPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={salesLedgerPage >= totalPages}
                  onClick={() => setSalesLedgerPage(p => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Physical Stock Count Discrepancy & Shrinkage Audit (period-scoped variance KPIs, table, and Excel/PDF/Print exports) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <span>Physical Stock Count Discrepancy &amp; Shrinkage Audit</span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                {stockDiscrepancyReport.discrepancies.length} Discrepancies
              </span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Audit variance between system stock and physical store counts for: <strong>{dateRangeLabel}</strong> ({stockDiscrepancyReport.totalAudited} total items audited)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const rows: Record<string, any>[] = stockDiscrepancyReport.discrepancies.map(r => ({
                  'Count Ref': r.count_id,
                  'Date': r.date_time,
                  'SKU': r.item_sn,
                  'Product Name': r.item_name,
                  'System Stock': r.system_qty,
                  'Physical Count': r.counted_qty,
                  'Variance': r.discrepancy,
                  'Magnitude': r.abs_discrepancy,
                  'Unit': r.unit || 'units',
                  [`Unit Cost (${getCurrencySymbol()})`]: r.unit_cost,
                  [`Variance Cost (${getCurrencySymbol()})`]: r.variance_cost,
                  'Inspector': r.staff_name,
                  'Reason': r.reason,
                }));
                rows.push({
                  'Count Ref': 'GRAND TOTALS',
                  'Date': dateRangeLabel,
                  'SKU': `${stockDiscrepancyReport.discrepancies.length} Items`,
                  'Product Name': `Shortage Loss: -${getCurrencySymbol()}${stockDiscrepancyReport.totalShortageCost.toLocaleString()} | Surplus Gain: +${getCurrencySymbol()}${stockDiscrepancyReport.totalSurplusCost.toLocaleString()}`,
                  'System Stock': stockDiscrepancyReport.totalSystem,
                  'Physical Count': stockDiscrepancyReport.totalCounted,
                  'Variance': stockDiscrepancyReport.netQty,
                  'Magnitude': stockDiscrepancyReport.absQty,
                  'Unit': '',
                  [`Unit Cost (${getCurrencySymbol()})`]: '',
                  [`Variance Cost (${getCurrencySymbol()})`]: stockDiscrepancyReport.netVarianceCost,
                  'Inspector': '',
                  'Reason': '',
                });
                exportRowsToExcel(`smartsales_exec_stock_discrepancies_${new Date().toISOString().slice(0, 10)}.xlsx`, 'Stock Discrepancies', rows);
              }}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={() => void triggerDownloadPdf('printing-exec-discrepancy', `smartsales_exec_stock_discrepancies_${new Date().toISOString().slice(0, 10)}.pdf`, true)}
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={() => triggerPrintSection('printing-exec-discrepancy')}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Discrepancies</span>
            </button>
          </div>
        </div>

        {/* Mini KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 p-4 bg-slate-50 border-b border-slate-200 text-xs">
          <div className="bg-white p-3 rounded-xl border border-slate-200">
            <span className="text-[10px] font-bold uppercase text-slate-500 block">Shortages (&lt; System)</span>
            <span className="text-lg font-black font-mono text-rose-700">
              {stockDiscrepancyReport.shortageCount} <span className="text-xs font-semibold">(-{getCurrencySymbol()}{stockDiscrepancyReport.totalShortageCost.toLocaleString()})</span>
            </span>
          </div>
          <div className="bg-white p-3 rounded-xl border border-slate-200">
            <span className="text-[10px] font-bold uppercase text-slate-500 block">Surpluses (&gt; System)</span>
            <span className="text-lg font-black font-mono text-blue-700">
              {stockDiscrepancyReport.surplusCount} <span className="text-xs font-semibold">(+{getCurrencySymbol()}{stockDiscrepancyReport.totalSurplusCost.toLocaleString()})</span>
            </span>
          </div>
          <div className="bg-white p-3 rounded-xl border border-slate-200">
            <span className="text-[10px] font-bold uppercase text-slate-500 block">Net Unit Variance</span>
            <span className="text-lg font-black font-mono text-slate-900">
              {stockDiscrepancyReport.netQty > 0 ? `+${stockDiscrepancyReport.netQty}` : stockDiscrepancyReport.netQty} <span className="text-[11px] font-normal text-slate-500">(Abs: {stockDiscrepancyReport.absQty})</span>
            </span>
          </div>
          <div className="bg-white p-3 rounded-xl border border-amber-200">
            <span className="text-[10px] font-bold uppercase text-amber-800 block">Net Cost Variance</span>
            <span className={`text-lg font-black font-mono ${stockDiscrepancyReport.netVarianceCost < 0 ? 'text-rose-700' : stockDiscrepancyReport.netVarianceCost > 0 ? 'text-emerald-700' : 'text-slate-700'}`}>
              {stockDiscrepancyReport.netVarianceCost > 0
                ? `+${getCurrencySymbol()}${stockDiscrepancyReport.netVarianceCost.toLocaleString()}`
                : stockDiscrepancyReport.netVarianceCost < 0
                ? `-${getCurrencySymbol()}${Math.abs(stockDiscrepancyReport.netVarianceCost).toLocaleString()}`
                : `${getCurrencySymbol()}0`}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-semibold text-[10px] border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-4">Date &amp; Ref</th>
                <th className="py-2.5 px-4">Product</th>
                <th className="py-2.5 px-4 text-right">System Stock</th>
                <th className="py-2.5 px-4 text-right">Physical Count</th>
                <th className="py-2.5 px-4 text-right">Variance</th>
                <th className="py-2.5 px-4 text-right">Unit Cost</th>
                <th className="py-2.5 px-4 text-right">Cost Impact</th>
                <th className="py-2.5 px-4">Inspector &amp; Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stockDiscrepancyReport.discrepancies.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    No stock count discrepancies recorded for {dateRangeLabel}.
                  </td>
                </tr>
              ) : (
                stockDiscrepancyReport.discrepancies.map(r => (
                  <tr key={r.count_id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                      <div className="font-bold text-slate-800">{r.count_id}</div>
                      <div className="text-[10px] text-slate-400">{r.date_time}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-bold text-slate-900">{r.item_name}</div>
                      <div className="text-[10px] font-mono text-slate-400">{r.item_sn}</div>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono">{r.system_qty} {r.unit}</td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-amber-700">{r.counted_qty} {r.unit}</td>
                    <td className={`py-2.5 px-4 text-right font-mono font-black ${r.discrepancy < 0 ? 'text-rose-600' : 'text-blue-600'}`}>
                      {r.discrepancy > 0 ? `+${r.discrepancy}` : r.discrepancy} {r.unit}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-600">{getCurrencySymbol()}{r.unit_cost.toLocaleString()}</td>
                    <td className={`py-2.5 px-4 text-right font-mono font-black ${r.variance_cost < 0 ? 'text-rose-700' : 'text-blue-700'}`}>
                      {r.variance_cost > 0 ? `+${getCurrencySymbol()}${Math.round(r.variance_cost).toLocaleString()}` : `-${getCurrencySymbol()}${Math.round(Math.abs(r.variance_cost)).toLocaleString()}`}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      <span className="font-semibold text-slate-800">{r.staff_name}</span>
                      <div className="text-[10px] text-slate-400 truncate max-w-xs">{r.reason}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {stockDiscrepancyReport.discrepancies.length > 0 && (
              <tfoot className="bg-slate-900 text-white font-mono text-xs font-bold">
                <tr>
                  <td className="py-3 px-4" colSpan={2}>GRAND TOTALS ({stockDiscrepancyReport.discrepancies.length} Discrepancies)</td>
                  <td className="py-3 px-4 text-right">{stockDiscrepancyReport.totalSystem}</td>
                  <td className="py-3 px-4 text-right text-amber-300">{stockDiscrepancyReport.totalCounted}</td>
                  <td className="py-3 px-4 text-right">
                    {stockDiscrepancyReport.netQty > 0 ? `+${stockDiscrepancyReport.netQty}` : stockDiscrepancyReport.netQty} (Abs {stockDiscrepancyReport.absQty})
                  </td>
                  <td className="py-3 px-4 text-right">—</td>
                  <td className={`py-3 px-4 text-right ${stockDiscrepancyReport.netVarianceCost < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>
                    {stockDiscrepancyReport.netVarianceCost >= 0
                      ? `+${getCurrencySymbol()}${stockDiscrepancyReport.netVarianceCost.toLocaleString()}`
                      : `-${getCurrencySymbol()}${Math.abs(stockDiscrepancyReport.netVarianceCost).toLocaleString()}`}
                  </td>
                  <td className="py-3 px-4" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      </div>

      {/* ===================================================================== */}
      {/* PRINTABLE & PDF EXPORT SHEETS                                         */}
      {/* ===================================================================== */}

      {/* Print Sheet 1: Official Executive Audit & Reconciliation Report (targeted by 'printing-report') */}
      <div id="printable-daily-report" className="bg-slate-50 p-6 rounded-2xl border border-slate-300 font-mono text-xs space-y-4 text-slate-900">
        <div className="border-b-2 border-slate-900 pb-3 text-center">
          <h2 className="text-base font-black tracking-wider uppercase">SMARTSALES - AUDIT & RECONCILIATION REPORT</h2>
          <p className="text-[11px] text-slate-600">Generated: {dateRangeLabel} • Official Audit Copy</p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 py-2 border-b border-slate-200 text-[11px]">
          <div>
            <span className="text-[10px] text-slate-500 block">REPORTING PERIOD:</span>
            <span className="font-bold">{dateRangeLabel}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">GROSS SALES:</span>
            <span className="font-bold text-slate-900">{getCurrencySymbol()}{totalGrossRevenue.toLocaleString()}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">REFUNDS DEDUCTED:</span>
            <span className="font-bold text-rose-700">-{getCurrencySymbol()}{totalRefundAmount.toLocaleString()}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">NET INVOICED (INCL. VAT):</span>
            <span className="font-bold text-emerald-800">{getCurrencySymbol()}{netRevenue.toLocaleString()}</span>
            {netVatPayable !== 0 && (
              <span className="block text-[9px] text-sky-800">
                Less VAT: -{getCurrencySymbol()}{netVatPayable.toLocaleString()} | Ex-VAT: {getCurrencySymbol()}{netRevenueExVat.toLocaleString()}
              </span>
            )}
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">NET GROSS PROFIT:</span>
            <span className="font-bold text-emerald-800">{getCurrencySymbol()}{grossProfit.toLocaleString()} ({profitMargin}%)</span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 block">LIVE DEBT RECEIVABLES:</span>
            <span className="font-bold text-indigo-900">{getCurrencySymbol()}{creditDebtSummary.totalOutstandingReceivables.toLocaleString()}</span>
          </div>
        </div>

        {/* Explicit Payment Method Reconciliation in Printable Report */}
        <div className="p-3 bg-white rounded-lg border border-slate-300 space-y-2">
          <div className="font-bold border-b border-slate-200 pb-1 text-slate-900 uppercase">
            PAYMENT MODE RECONCILIATION & BALANCING (NET OF REFUND DEDUCTIONS):
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
            <div className="p-2 bg-emerald-50 rounded border border-emerald-200">
              <span className="text-slate-500 block">NET CASH IN DRAWER:</span>
              <span className="font-bold text-emerald-900 text-sm">{getCurrencySymbol()}{paymentReconciliation.cash.amount.toLocaleString()}</span>
              <span className="block text-[10px] text-slate-500">
                Gross {getCurrencySymbol()}{paymentReconciliation.cash.gross.toLocaleString()} - {getCurrencySymbol()}{paymentReconciliation.cash.refunds.toLocaleString()} ref.
              </span>
            </div>
            <div className="p-2 bg-blue-50 rounded border border-blue-200">
              <span className="text-slate-500 block">NET BANK TRANSFERS:</span>
              <span className="font-bold text-blue-900 text-sm">{getCurrencySymbol()}{paymentReconciliation.transfer.amount.toLocaleString()}</span>
              <span className="block text-[10px] text-slate-500">
                Gross {getCurrencySymbol()}{paymentReconciliation.transfer.gross.toLocaleString()} - {getCurrencySymbol()}{paymentReconciliation.transfer.refunds.toLocaleString()} ref.
              </span>
            </div>
            <div className="p-2 bg-purple-50 rounded border border-purple-200">
              <span className="text-slate-500 block">NET POS CARD TERMINAL:</span>
              <span className="font-bold text-purple-900 text-sm">{getCurrencySymbol()}{paymentReconciliation.pos.amount.toLocaleString()}</span>
              <span className="block text-[10px] text-slate-500">
                Gross {getCurrencySymbol()}{paymentReconciliation.pos.gross.toLocaleString()} - {getCurrencySymbol()}{paymentReconciliation.pos.refunds.toLocaleString()} ref.
              </span>
            </div>
            <div className="p-2 bg-indigo-50 rounded border border-indigo-200">
              <span className="text-slate-500 block">CREDIT & RECEIVABLES:</span>
              <span className="font-bold text-indigo-900 text-sm">{getCurrencySymbol()}{creditDebtSummary.periodNewDebtIncurred.toLocaleString()}</span>
              <span className="block text-[10px] text-slate-500">
                Total Due: {getCurrencySymbol()}{creditDebtSummary.totalOutstandingReceivables.toLocaleString()} ({creditDebtSummary.activeDebtorCount} debtors)
              </span>
            </div>
          </div>
          <div className="flex justify-between items-center pt-2 border-t border-slate-200 text-xs font-bold">
            <span>TOTAL LIQUID INFLOW RECONCILED:</span>
            <span className="font-mono text-emerald-800 text-sm">{getCurrencySymbol()}{paymentReconciliation.totalReconciled.toLocaleString()}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="font-bold border-b border-slate-300 pb-1 mb-2">TOP SELLING PRODUCTS:</div>
            {topProducts.map((p, i) => (
              <div key={p.sn} className="flex justify-between py-0.5">
                <span>{i + 1}. {p.name} ({p.sn}):</span>
                <span className="font-bold">{p.qty} sold - {getCurrencySymbol()}{p.revenue.toLocaleString()}</span>
              </div>
            ))}
          </div>

          <div>
            <div className="font-bold border-b border-slate-300 pb-1 mb-2">CASHIER NET SALES TOTALS:</div>
            {staffPerformance.map(s => (
              <div key={s.staff_id} className="flex justify-between py-0.5">
                <span>{s.staff_name} ({s.staff_id}):</span>
                <span className="font-bold">{s.orders} txns • {getCurrencySymbol()}{s.revenue.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Itemized Sales Transactions Ledger in Printable Report */}
        <div className="pt-2 border-t border-slate-300 space-y-2">
          <div className="flex justify-between items-center font-bold border-b border-slate-300 pb-1">
            <span>ITEMIZED SALES REPORT ({sortedSalesReport.length} TRANSACTIONS • {salesSortOrder === 'desc' ? 'NEWEST FIRST' : 'OLDEST FIRST'}):</span>
            <span>TOTAL: {getCurrencySymbol()}{sortedSalesReport.reduce((s, tx) => s + (Number(tx.final_amount) || 0), 0).toLocaleString()}</span>
          </div>
          <table className="w-full text-left text-[10px] border-collapse">
            <thead>
              <tr className="border-b border-slate-400 text-slate-700">
                <th className="py-1 pr-2">DATE / TIME</th>
                <th className="py-1 pr-2">INVOICE / TX ID</th>
                <th className="py-1 pr-2">CASHIER</th>
                <th className="py-1 pr-2">CUSTOMER</th>
                <th className="py-1 pr-2">MODE</th>
                <th className="py-1 text-right">NET TOTAL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {sortedSalesReport.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-3 text-center text-slate-500">No sales transactions recorded for this period.</td>
                </tr>
              ) : (
                <>
                  {sortedSalesReport.slice(0, 300).map((sale) => {
                    const meta = indexedSaleById.get(sale.transaction_id);
                    return (
                      <tr key={sale.transaction_id}>
                        <td className="py-1 pr-2 whitespace-nowrap">{meta?.formattedDate || sale.date_time || '—'}</td>
                        <td className="py-1 pr-2 font-bold">{(sale as any).invoice_number || sale.transaction_id}</td>
                        <td className="py-1 pr-2">{meta?.cashierName || sale.staff_id || '—'}</td>
                        <td className="py-1 pr-2">{meta?.customerName || 'Walk-in'}</td>
                        <td className="py-1 pr-2">{sale.payment_method}</td>
                        <td className="py-1 text-right font-bold">{getCurrencySymbol()}{(Number(sale.final_amount) || 0).toLocaleString()}</td>
                      </tr>
                    );
                  })}
                  {sortedSalesReport.length > 300 && (
                    <tr>
                      <td colSpan={6} className="py-2 text-center text-[10px] font-semibold text-slate-600 bg-slate-50">
                        Showing latest 300 of {sortedSalesReport.length.toLocaleString()} transactions for fast print/PDF generation. Use Export Excel for the complete full-period ledger.
                      </td>
                    </tr>
                  )}
                </>
              )}
            </tbody>
          </table>
        </div>

        {/* Product Profitability & Volume Summary in Printable Daily Report */}
        {productProfitabilityMatrix.length > 0 && (() => {
          const tSold = Math.round(productProfitabilityMatrix.reduce((s, p) => s + p.qty, 0) * 1000) / 1000;
          const tAvail = Math.round(productProfitabilityMatrix.reduce((s, p) => s + p.availableQty, 0) * 1000) / 1000;
          const tRev = productProfitabilityMatrix.reduce((s, p) => s + p.revenue, 0);
          const tCogs = productProfitabilityMatrix.reduce((s, p) => s + p.cogs, 0);
          const tProf = productProfitabilityMatrix.reduce((s, p) => s + p.profit, 0);
          return (
            <div className="pt-2 border-t border-slate-300 space-y-2">
              <div className="flex justify-between items-center font-bold border-b border-slate-300 pb-1">
                <span>PRODUCT PROFITABILITY & VOLUME MATRIX ({productProfitabilityMatrix.length} PRODUCTS):</span>
                <span>TOTAL VOLUME SOLD: {tSold.toLocaleString()} • VALUE: {getCurrencySymbol()}{tRev.toLocaleString()}</span>
              </div>
              <table className="w-full text-left text-[10px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-400 text-slate-700">
                    <th className="py-1 pr-2">PRODUCT & CODE</th>
                    <th className="py-1 pr-2">CATEGORY</th>
                    <th className="py-1 pr-2 text-right">VOLUME SOLD</th>
                    <th className="py-1 pr-2 text-right">VOLUME AVAILABLE</th>
                    <th className="py-1 pr-2 text-right">NET SALES ({getCurrencySymbol()})</th>
                    <th className="py-1 pr-2 text-right">COGS ({getCurrencySymbol()})</th>
                    <th className="py-1 text-right">GROSS PROFIT ({getCurrencySymbol()})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {productProfitabilityMatrix.map(p => (
                    <tr key={p.sn}>
                      <td className="py-1 pr-2 font-bold">{p.name} ({p.sn})</td>
                      <td className="py-1 pr-2">{p.category}</td>
                      <td className="py-1 pr-2 text-right font-bold">{p.qty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {p.unit}</td>
                      <td className="py-1 pr-2 text-right">{p.availableQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {p.unit}</td>
                      <td className="py-1 pr-2 text-right font-bold">{getCurrencySymbol()}{p.revenue.toLocaleString()}</td>
                      <td className="py-1 pr-2 text-right">{getCurrencySymbol()}{p.cogs.toLocaleString()}</td>
                      <td className="py-1 text-right font-bold">{getCurrencySymbol()}{p.profit.toLocaleString()} ({p.margin}%)</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-900 font-bold bg-slate-100">
                    <td className="py-1.5 pr-2" colSpan={2}>GRAND TOTALS ({productProfitabilityMatrix.length} Products)</td>
                    <td className="py-1.5 pr-2 text-right">{tSold.toLocaleString(undefined, { maximumFractionDigits: 3 })} Sold</td>
                    <td className="py-1.5 pr-2 text-right">{tAvail.toLocaleString(undefined, { maximumFractionDigits: 3 })} Avail</td>
                    <td className="py-1.5 pr-2 text-right">{getCurrencySymbol()}{tRev.toLocaleString()}</td>
                    <td className="py-1.5 pr-2 text-right">{getCurrencySymbol()}{tCogs.toLocaleString()}</td>
                    <td className="py-1.5 text-right">{getCurrencySymbol()}{tProf.toLocaleString()}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          );
        })()}

        <div className="pt-2 border-t border-slate-200 text-[10px] text-slate-500 flex justify-between">
          <span>Report verified by Shift Supervisor & Management</span>
          <span>SMARTSALES POS • All Rights Reserved</span>
        </div>
      </div>

      {/* Print Sheet 2: Dedicated Printable/PDF Product Profitability & Cost-Floor Risk Matrix (targeted by 'printing-profitability-matrix') */}
      {(() => {
        // Mirror the active marginFilter selection and compute print-sheet grand totals
        const filteredMatrix = productProfitabilityMatrix.filter(p => {
          if (marginFilter === 'champions') return p.status === 'champion';
          if (marginFilter === 'risks') return p.status === 'risk';
          return true;
        });
        const tSold = Math.round(filteredMatrix.reduce((s, p) => s + p.qty, 0) * 1000) / 1000;
        const tAvail = Math.round(filteredMatrix.reduce((s, p) => s + p.availableQty, 0) * 1000) / 1000;
        const tRev = filteredMatrix.reduce((s, p) => s + p.revenue, 0);
        const tCogs = filteredMatrix.reduce((s, p) => s + p.cogs, 0);
        const tProf = filteredMatrix.reduce((s, p) => s + p.profit, 0);
        const tMargin = tRev > 0 ? Math.round((tProf / tRev) * 100) : 0;

        return (
          <div id="printable-profitability-matrix" className="hidden print:block bg-white text-black p-6 font-sans text-xs space-y-4">
            <div className="border-b-2 border-slate-900 pb-3 flex justify-between items-end">
              <div>
                <h2 className="text-lg font-black uppercase tracking-wide">SMARTSALES LTD — PRODUCT PROFITABILITY & VOLUME MATRIX</h2>
                <p className="text-[11px] text-slate-600">Period: {dateRangeLabel} • Printed: {new Date().toLocaleString('en-GB')} • Products: {filteredMatrix.length}</p>
              </div>
              <div className="text-right font-mono text-[11px] space-y-0.5">
                <div>Total Volume Sold: <strong>{tSold.toLocaleString(undefined, { maximumFractionDigits: 3 })}</strong></div>
                <div>Total Sales Value: <strong>{getCurrencySymbol()}{tRev.toLocaleString()}</strong></div>
                <div>Total Gross Profit: <strong>{getCurrencySymbol()}{tProf.toLocaleString()} ({tMargin}%)</strong></div>
              </div>
            </div>

            <table className="w-full text-left text-[10px] border-collapse">
              <thead>
                <tr className="border-b-2 border-slate-800 bg-slate-100">
                  <th className="py-1.5 px-2">Product Name & Code</th>
                  <th className="py-1.5 px-2">Category</th>
                  <th className="py-1.5 px-2 text-right">Volume Sold</th>
                  <th className="py-1.5 px-2 text-right">Volume Available</th>
                  <th className="py-1.5 px-2 text-right">Net Sales ({getCurrencySymbol()}){netVatPayable > 0 ? ' Ex-VAT' : ''}</th>
                  <th className="py-1.5 px-2 text-right">Historical COGS ({getCurrencySymbol()})</th>
                  <th className="py-1.5 px-2 text-right">Gross Profit ({getCurrencySymbol()})</th>
                  <th className="py-1.5 px-2 text-center">Margin %</th>
                  <th className="py-1.5 px-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredMatrix.map(p => (
                  <tr key={p.sn}>
                    <td className="py-1.5 px-2 font-bold">{p.name} <span className="font-mono text-[9px] text-slate-500">({p.sn})</span></td>
                    <td className="py-1.5 px-2">{p.category}</td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold">{p.qty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {p.unit}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{p.availableQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {p.unit}</td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold">{getCurrencySymbol()}{p.revenue.toLocaleString()}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{getCurrencySymbol()}{p.cogs.toLocaleString()}</td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold">{getCurrencySymbol()}{p.profit.toLocaleString()}</td>
                    <td className="py-1.5 px-2 text-center font-mono font-bold">{p.margin}%</td>
                    <td className="py-1.5 px-2">{p.status === 'champion' ? 'High-Margin Star' : p.status === 'risk' ? 'Low-Margin Risk' : 'Healthy Margin'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-900 font-mono font-bold bg-slate-100 text-[11px]">
                  <td className="py-2 px-2 font-sans font-black" colSpan={2}>GRAND TOTALS ({filteredMatrix.length} Products)</td>
                  <td className="py-2 px-2 text-right">{tSold.toLocaleString(undefined, { maximumFractionDigits: 3 })} Sold</td>
                  <td className="py-2 px-2 text-right">{tAvail.toLocaleString(undefined, { maximumFractionDigits: 3 })} Avail</td>
                  <td className="py-2 px-2 text-right">{getCurrencySymbol()}{tRev.toLocaleString()}</td>
                  <td className="py-2 px-2 text-right">{getCurrencySymbol()}{tCogs.toLocaleString()}</td>
                  <td className="py-2 px-2 text-right">{getCurrencySymbol()}{tProf.toLocaleString()}</td>
                  <td className="py-2 px-2 text-center">{tMargin}%</td>
                  <td className="py-2 px-2 font-sans text-[10px]">Verified Summary</td>
                </tr>
              </tfoot>
            </table>
          </div>
        );
      })()}

      {/* Print Sheet 3: Dedicated Printable/PDF Executive Stock Count Discrepancy & Shrinkage Report (targeted by 'printing-exec-discrepancy') */}
      <div id="printable-exec-discrepancy" className="hidden print:block bg-white text-black p-6 font-sans text-xs space-y-4">
        <div className="border-b-2 border-slate-900 pb-3 flex justify-between items-end">
          <div>
            <h2 className="text-lg font-black uppercase tracking-wide">SMARTSALES LTD — STOCK COUNT DISCREPANCY &amp; SHRINKAGE REPORT</h2>
            <p className="text-[11px] text-slate-600">Period: {dateRangeLabel} • Printed: {new Date().toLocaleString('en-GB')} • Discrepancies: {stockDiscrepancyReport.discrepancies.length} / {stockDiscrepancyReport.totalAudited} Audited</p>
          </div>
          <div className="text-right font-mono text-[11px] space-y-0.5">
            <div>Shortage Loss: <strong className="text-rose-700">-{getCurrencySymbol()}{stockDiscrepancyReport.totalShortageCost.toLocaleString()}</strong></div>
            <div>Surplus Gain: <strong className="text-blue-700">+{getCurrencySymbol()}{stockDiscrepancyReport.totalSurplusCost.toLocaleString()}</strong></div>
            <div>Net Cost Variance: <strong>{stockDiscrepancyReport.netVarianceCost >= 0 ? `+${getCurrencySymbol()}${stockDiscrepancyReport.netVarianceCost.toLocaleString()}` : `-${getCurrencySymbol()}${Math.abs(stockDiscrepancyReport.netVarianceCost).toLocaleString()}`}</strong></div>
          </div>
        </div>

        <table className="w-full text-left text-[10px] border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 bg-slate-100">
              <th className="py-1.5 px-2">Count Ref</th>
              <th className="py-1.5 px-2">Date</th>
              <th className="py-1.5 px-2">Product &amp; SKU</th>
              <th className="py-1.5 px-2 text-right">System Stock</th>
              <th className="py-1.5 px-2 text-right">Physical Count</th>
              <th className="py-1.5 px-2 text-right">Variance</th>
              <th className="py-1.5 px-2 text-right">Unit Cost</th>
              <th className="py-1.5 px-2 text-right">Cost Impact</th>
              <th className="py-1.5 px-2">Inspector / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {stockDiscrepancyReport.discrepancies.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-6 text-center text-slate-500">No stock count discrepancies found for {dateRangeLabel}.</td>
              </tr>
            ) : (
              stockDiscrepancyReport.discrepancies.map(r => (
                <tr key={r.count_id}>
                  <td className="py-1 px-2 font-mono">{r.count_id}</td>
                  <td className="py-1 px-2 font-mono">{r.date_time}</td>
                  <td className="py-1 px-2 font-bold">{r.item_name} ({r.item_sn})</td>
                  <td className="py-1 px-2 text-right font-mono">{r.system_qty} {r.unit}</td>
                  <td className="py-1 px-2 text-right font-mono font-bold">{r.counted_qty} {r.unit}</td>
                  <td className="py-1 px-2 text-right font-mono font-bold">{r.discrepancy > 0 ? `+${r.discrepancy}` : r.discrepancy} {r.unit}</td>
                  <td className="py-1 px-2 text-right font-mono">{getCurrencySymbol()}{r.unit_cost.toLocaleString()}</td>
                  <td className="py-1 px-2 text-right font-mono font-bold">{r.variance_cost > 0 ? `+${getCurrencySymbol()}${Math.round(r.variance_cost).toLocaleString()}` : `-${getCurrencySymbol()}${Math.round(Math.abs(r.variance_cost)).toLocaleString()}`}</td>
                  <td className="py-1 px-2">{r.staff_name} — {r.reason}</td>
                </tr>
              ))
            )}
          </tbody>
          {stockDiscrepancyReport.discrepancies.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-slate-900 font-mono font-bold bg-slate-100">
                <td className="py-2 px-2" colSpan={3}>GRAND TOTALS ({stockDiscrepancyReport.discrepancies.length} Items)</td>
                <td className="py-2 px-2 text-right">{stockDiscrepancyReport.totalSystem}</td>
                <td className="py-2 px-2 text-right">{stockDiscrepancyReport.totalCounted}</td>
                <td className="py-2 px-2 text-right">{stockDiscrepancyReport.netQty > 0 ? `+${stockDiscrepancyReport.netQty}` : stockDiscrepancyReport.netQty} (Abs {stockDiscrepancyReport.absQty})</td>
                <td className="py-2 px-2 text-right">—</td>
                <td className="py-2 px-2 text-right">{stockDiscrepancyReport.netVarianceCost >= 0 ? `+${getCurrencySymbol()}${stockDiscrepancyReport.netVarianceCost.toLocaleString()}` : `-${getCurrencySymbol()}${Math.abs(stockDiscrepancyReport.netVarianceCost).toLocaleString()}`}</td>
                <td className="py-2 px-2" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

    </div>
  );
};
