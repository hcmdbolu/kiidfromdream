/**
 * CycleCountManager — Full-Page Cycle Count & Stock Discrepancy Audit Workspace (SmartSales POS)
 *
 * Provides three operational views for scheduled physical inventory audits:
 *   1. Discrepancy Report & Audit Ledger: schedule-filtered (Daily, Yesterday, Weekly,
 *      Monthly, Quarterly Q1–Q4, Custom Range, All Time) variance ledger with KPI summary
 *      cards, grand totals, Excel export, A4 landscape PDF/print, and individual slips.
 *   2. Batch Stocktake Sheet: multi-SKU physical count entry table with live per-row
 *      and aggregate shortage/surplus cost previews plus printable blank worksheets.
 *   3. Single Item Audit Form: focused single-product scale/count audit with immediate
 *      SQLite reconciliation and slip printing.
 */
import React, { useState, useMemo } from 'react';
import { usePos } from '../../context/PosContext';
import { CycleCountRecord } from '../../types';
import { getCurrencySymbol } from '../../utils/currency';
import { triggerPrintSection, triggerDownloadPdf } from '../../utils/printAndPdf';
import { exportRowsToExcel } from '../../utils/spreadsheet';
import { ActionMenu } from '../common/ActionMenu';
import {
  ClipboardCheck,
  Scale,
  History,
  Printer,
  Search,
  Filter,
  AlertCircle,
  CheckCircle2,
  TrendingDown,
  TrendingUp,
  Minus,
  FileText,
  Package,
  Calendar,
  UserCheck,
  Download,
  FileSpreadsheet,
  ClipboardList,
  Layers,
} from 'lucide-react';

/** Supported reporting period windows for filtering the discrepancy ledger. */
type ScheduleRange = 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'custom' | 'all';

/** Filter modes for narrowing cycle count rows by variance direction or reconciliation state. */
type VarianceFilter = 'DISCREPANCY' | 'SHORTAGE' | 'SURPLUS' | 'MATCH' | 'RECONCILED' | 'ALL';

/** Formats a Date instance into a local YYYY-MM-DD key for lexical date comparisons and filenames. */
const formatLocalDateKey = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/**
 * Extracts a normalized YYYY-MM-DD date key from ISO timestamps, slash-separated dates
 * (DD/MM/YYYY or MM/DD/YYYY), or general JS-parseable date strings.
 */
const extractDateKey = (dateTimeStr?: string | null): string => {
  if (!dateTimeStr || typeof dateTimeStr !== 'string') return '';
  const trimmed = dateTimeStr.trim();
  if (!trimmed) return '';

  // Fast path for ISO-like leading YYYY-MM-DD dates
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }

  // Handle slash-formatted dates (treat first segment > 12 as DD/MM/YYYY)
  const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slashMatch) {
    const p1 = parseInt(slashMatch[1], 10);
    const p2 = parseInt(slashMatch[2], 10);
    const y = slashMatch[3];
    if (p1 > 12) return `${y}-${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`;
    return `${y}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
  }

  // Fallback to native Date parsing
  try {
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) return formatLocalDateKey(parsed);
  } catch {}
  return trimmed.split(/[\s,T]+/)[0] || '';
};

/** Rounds stock quantities to 3 decimal places to prevent floating-point drift on fractional UOMs. */
const roundQty = (val: number): number => Math.round((Number(val) || 0) * 1000) / 1000;

/**
 * Main workspace component managing discrepancy reporting, batch stocktakes, and single-item audits.
 */
export const CycleCountManager: React.FC = () => {
  const {
    products,
    cycleCounts,
    performCycleCount,
    performBatchCycleCount,
    activeStaff,
    receiptSettings,
    hasPermission,
  } = usePos();

  const [activeSubTab, setActiveSubTab] = useState<'DISCREPANCY_REPORT' | 'AUDIT_FORM' | 'BATCH_SHEET'>('DISCREPANCY_REPORT');

  // Single-item form states
  const [singleSearch, setSingleSearch] = useState<string>('');
  const [selectedSn, setSelectedSn] = useState<string>(products[0]?.item_sn || '');
  const [countedQty, setCountedQty] = useState<number>(products[0]?.quantity || 0);
  const [reason, setReason] = useState<string>('Routine physical audit & scale calibration');
  const [customNotes, setCustomNotes] = useState<string>('');
  const [adjustStock, setAdjustStock] = useState<boolean>(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [lastCommittedCount, setLastCommittedCount] = useState<CycleCountRecord | null>(null);

  // Batch physical stocktake sheet states
  const [batchSearch, setBatchSearch] = useState<string>('');
  const [batchCategory, setBatchCategory] = useState<string>('All');
  const [batchInputs, setBatchInputs] = useState<Record<string, string>>({});
  const [batchNotes, setBatchNotes] = useState<Record<string, string>>({});
  const [batchReason, setBatchReason] = useState<string>('Scheduled physical stocktake & shelf count');
  const [batchAdjustStock, setBatchAdjustStock] = useState<boolean>(true);
  const [batchOnlyEntered, setBatchOnlyEntered] = useState<boolean>(false);
  const [batchFeedback, setBatchFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Discrepancy Report & Ledger Filter States
  const nowDate = new Date();
  const [scheduleRange, setScheduleRange] = useState<ScheduleRange>('month');
  const [selectedQuarter, setSelectedQuarter] = useState<number>(Math.floor(nowDate.getMonth() / 3) + 1);
  const [selectedQuarterYear, setSelectedQuarterYear] = useState<number>(nowDate.getFullYear());
  const [customStartDate, setCustomStartDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [customEndDate, setCustomEndDate] = useState<string>(() => formatLocalDateKey(new Date()));
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [varianceFilter, setVarianceFilter] = useState<VarianceFilter>('DISCREPANCY');
  const [printingSlip, setPrintingSlip] = useState<CycleCountRecord | null>(null);

  const canCycleCount = hasPermission('CAN_CYCLE_COUNT');

  // O(1) product lookup for resolving legacy records without saved unit_cost or category
  const productMap = useMemo(() => {
    const map = new Map<string, typeof products[number]>();
    products.forEach(p => map.set(p.item_sn, p));
    return map;
  }, [products]);

  // Sorted unique product categories for the Batch Stocktake filter dropdown
  const categoriesList = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => set.add(p.product_category || 'General'));
    return ['All', ...Array.from(set).sort()];
  }, [products]);

  // Enrich cycle counts with guaranteed unit_cost, variance_cost, abs_discrepancy, and category
  const enrichedCounts = useMemo(() => {
    return (cycleCounts || []).map(rec => {
      const prod = productMap.get(rec.item_sn);
      const sysQty = roundQty(Number(rec.system_qty) || 0);
      const phyQty = roundQty(Number(rec.counted_qty) || 0);
      const disc = roundQty(rec.discrepancy !== undefined ? Number(rec.discrepancy) : (phyQty - sysQty));
      const unitCost = typeof rec.unit_cost === 'number' && rec.unit_cost > 0
        ? rec.unit_cost
        : (Number(prod?.item_cost) || 0);
      const varianceCost = typeof rec.variance_cost === 'number' && (rec.unit_cost ?? 0) > 0
        ? rec.variance_cost
        : Math.round(disc * unitCost * 100) / 100;
      return {
        ...rec,
        system_qty: sysQty,
        counted_qty: phyQty,
        discrepancy: disc,
        abs_discrepancy: roundQty(Math.abs(disc)),
        unit_cost: unitCost,
        variance_cost: varianceCost,
        product_category: rec.product_category || prod?.product_category || 'General',
      };
    });
  }, [cycleCounts, productMap]);

  // Date matching helper supporting Daily, Yesterday, Weekly, Monthly, Quarterly (Q1-Q4), Custom, and All Time
  const matchesScheduleRange = (dateStr?: string | null): boolean => {
    if (scheduleRange === 'all') return true;
    const key = extractDateKey(dateStr);
    if (!key) return false;

    const today = new Date();
    const todayKey = formatLocalDateKey(today);

    if (scheduleRange === 'today') return key === todayKey;

    if (scheduleRange === 'yesterday') {
      const yest = new Date(today);
      yest.setDate(yest.getDate() - 1);
      return key === formatLocalDateKey(yest);
    }

    if (scheduleRange === 'week') {
      const start = new Date(today);
      start.setDate(start.getDate() - 6);
      return key >= formatLocalDateKey(start) && key <= todayKey;
    }

    if (scheduleRange === 'month') {
      return key.startsWith(todayKey.slice(0, 7));
    }

    if (scheduleRange === 'quarter') {
      const qStartMonth = (selectedQuarter - 1) * 3; // 0, 3, 6, 9
      const qStart = new Date(selectedQuarterYear, qStartMonth, 1);
      const qEnd = new Date(selectedQuarterYear, qStartMonth + 3, 0);
      return key >= formatLocalDateKey(qStart) && key <= formatLocalDateKey(qEnd);
    }

    if (scheduleRange === 'custom') {
      if (customStartDate && key < customStartDate) return false;
      if (customEndDate && key > customEndDate) return false;
      return true;
    }

    return true;
  };

  // Human-readable title for the active reporting period (used in badges, prints, and Excel totals)
  const scheduleRangeLabel = useMemo(() => {
    const today = new Date();
    const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    if (scheduleRange === 'today') return `Daily — Today (${fmt(today)})`;
    if (scheduleRange === 'yesterday') {
      const y = new Date(today);
      y.setDate(y.getDate() - 1);
      return `Daily — Yesterday (${fmt(y)})`;
    }
    if (scheduleRange === 'week') {
      const w = new Date(today);
      w.setDate(w.getDate() - 6);
      return `Weekly (7 Days: ${fmt(w)} – ${fmt(today)})`;
    }
    if (scheduleRange === 'month') {
      return `Monthly (${today.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })})`;
    }
    if (scheduleRange === 'quarter') {
      const qNames = ['Jan – Mar', 'Apr – Jun', 'Jul – Sep', 'Oct – Dec'];
      return `Quarterly — Q${selectedQuarter} ${selectedQuarterYear} (${qNames[selectedQuarter - 1]})`;
    }
    if (scheduleRange === 'custom') {
      return `Custom Range (${customStartDate || 'Start'} to ${customEndDate || 'End'})`;
    }
    return 'All Time History';
  }, [scheduleRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Period-filtered counts (before variance direction filter)
  const periodCounts = useMemo(() => {
    return enrichedCounts.filter(c => matchesScheduleRange(c.date_time));
  }, [enrichedCounts, scheduleRange, selectedQuarter, selectedQuarterYear, customStartDate, customEndDate]);

  // Filtered Discrepancy Report / Ledger rows
  const filteredHistory = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return periodCounts.filter(c => {
      const matchSearch =
        !q ||
        (c.item_name || '').toLowerCase().includes(q) ||
        (c.item_sn || '').toLowerCase().includes(q) ||
        (c.product_category || '').toLowerCase().includes(q) ||
        (c.count_id || '').toLowerCase().includes(q) ||
        (c.staff_name || '').toLowerCase().includes(q) ||
        (c.reason || '').toLowerCase().includes(q);

      if (!matchSearch) return false;

      if (varianceFilter === 'DISCREPANCY') return c.discrepancy !== 0;
      if (varianceFilter === 'SHORTAGE') return c.discrepancy < 0;
      if (varianceFilter === 'SURPLUS') return c.discrepancy > 0;
      if (varianceFilter === 'MATCH') return c.discrepancy === 0;
      if (varianceFilter === 'RECONCILED') return Boolean(c.adjusted);
      return true;
    });
  }, [periodCounts, searchQuery, varianceFilter]);

  // Period-scoped KPI stats + filtered table grand totals
  const stats = useMemo(() => {
    const totalCounts = periodCounts.length;
    const discrepanciesFound = periodCounts.filter(c => c.discrepancy !== 0).length;
    const shortageItems = periodCounts.filter(c => c.discrepancy < 0);
    const surplusItems = periodCounts.filter(c => c.discrepancy > 0);
    const reconciledCount = periodCounts.filter(c => c.adjusted).length;

    const totalShortageCost = shortageItems.reduce((sum, c) => sum + Math.abs(Number(c.variance_cost) || 0), 0);
    const totalSurplusCost = surplusItems.reduce((sum, c) => sum + Math.abs(Number(c.variance_cost) || 0), 0);
    const netVarianceCost = periodCounts.reduce((sum, c) => sum + (Number(c.variance_cost) || 0), 0);
    const netVarianceQty = roundQty(periodCounts.reduce((sum, c) => sum + (Number(c.discrepancy) || 0), 0));

    // Totals for currently displayed filteredHistory rows
    const rowTotalSystem = roundQty(filteredHistory.reduce((s, r) => s + r.system_qty, 0));
    const rowTotalCounted = roundQty(filteredHistory.reduce((s, r) => s + r.counted_qty, 0));
    const rowNetVarianceQty = roundQty(filteredHistory.reduce((s, r) => s + r.discrepancy, 0));
    const rowAbsVarianceQty = roundQty(filteredHistory.reduce((s, r) => s + r.abs_discrepancy, 0));
    const rowShortageCost = Math.round(
      filteredHistory.filter(r => r.discrepancy < 0).reduce((s, r) => s + Math.abs(r.variance_cost), 0)
    );
    const rowSurplusCost = Math.round(
      filteredHistory.filter(r => r.discrepancy > 0).reduce((s, r) => s + Math.abs(r.variance_cost), 0)
    );
    const rowNetVarianceCost = Math.round(filteredHistory.reduce((s, r) => s + r.variance_cost, 0));

    return {
      totalCounts,
      discrepanciesFound,
      shortageCount: shortageItems.length,
      surplusCount: surplusItems.length,
      reconciledCount,
      totalShortageCost: Math.round(totalShortageCost),
      totalSurplusCost: Math.round(totalSurplusCost),
      netVarianceCost: Math.round(netVarianceCost),
      netVarianceQty,
      rowTotalSystem,
      rowTotalCounted,
      rowNetVarianceQty,
      rowAbsVarianceQty,
      rowShortageCost,
      rowSurplusCost,
      rowNetVarianceCost,
    };
  }, [periodCounts, filteredHistory]);

  // Single-item audit search & selection
  const singleFilteredProducts = useMemo(() => {
    const q = singleSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      p =>
        p.item_name.toLowerCase().includes(q) ||
        p.item_sn.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)) ||
        (p.product_category || '').toLowerCase().includes(q)
    );
  }, [products, singleSearch]);

  const currentProduct = useMemo(() => {
    return products.find(p => p.item_sn === selectedSn) || singleFilteredProducts[0] || products[0];
  }, [products, selectedSn, singleFilteredProducts]);

  // Live single-item variance and financial cost impact metrics
  const systemQty = roundQty(currentProduct?.quantity ?? 0);
  const discrepancy = roundQty((countedQty ?? 0) - systemQty);
  const costPrice = Number(currentProduct?.item_cost) || 0;
  const financialVariance = Math.round(discrepancy * costPrice);

  /** Updates the selected audit SKU and pre-fills the physical count with its current system balance. */
  const handleProductSelect = (sn: string) => {
    setSelectedSn(sn);
    const prod = products.find(p => p.item_sn === sn);
    if (prod) {
      setCountedQty(roundQty(prod.quantity));
    }
  };

  /**
   * Validates permissions and count input, submits a single-item cycle count to PosContext,
   * and saves the committed record for immediate reconciliation slip printing.
   */
  const handleExecuteCount = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!canCycleCount) {
      setFormError('Permission Denied: Supervisor or Manager role required to conduct cycle counts.');
      return;
    }
    if (!currentProduct) {
      setFormError('Please select a valid inventory product to audit.');
      return;
    }
    if (countedQty < 0) {
      setFormError('Physical count cannot be negative.');
      return;
    }

    const fullReason = customNotes.trim() ? `${reason}: ${customNotes.trim()}` : reason;

    const res = performCycleCount({
      item_sn: currentProduct.item_sn,
      counted_qty: countedQty,
      reason: fullReason,
      adjustStock,
    });

    if (!res.success) {
      setFormError(res.error || 'Failed to complete physical count audit.');
    } else {
      setLastCommittedCount(res.record || null);
      setFormSuccess(
        `Cycle count ${res.record?.count_id} permanently recorded in SQLite. Database stock ${
          adjustStock
            ? 'was reconciled immediately to ' + countedQty + ' ' + (currentProduct.product_measure_unit || 'units')
            : 'was audited without changing database stock'
        }.`
      );
    }
  };

  // Batch Physical Stocktake Sheet calculations
  const batchProducts = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    return products.filter(p => {
      if (batchCategory !== 'All' && (p.product_category || 'General') !== batchCategory) return false;
      if (batchOnlyEntered && (batchInputs[p.item_sn] === undefined || batchInputs[p.item_sn].trim() === '')) {
        return false;
      }
      if (!q) return true;
      return (
        p.item_name.toLowerCase().includes(q) ||
        p.item_sn.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q)) ||
        (p.product_category || '').toLowerCase().includes(q)
      );
    });
  }, [products, batchSearch, batchCategory, batchOnlyEntered, batchInputs]);

  // Aggregate live counts and shortage/surplus financial totals across all entered batch rows
  const batchSummary = useMemo(() => {
    let entered = 0;
    let discrepancies = 0;
    let shortageLoss = 0;
    let surplusGain = 0;
    Object.entries(batchInputs).forEach(([sn, rawVal]) => {
      if (rawVal === undefined || rawVal.trim() === '') return;
      const num = parseFloat(rawVal);
      if (isNaN(num) || num < 0) return;
      const prod = productMap.get(sn);
      if (!prod) return;
      entered++;
      const diff = roundQty(num - (Number(prod.quantity) || 0));
      if (diff !== 0) {
        discrepancies++;
        const costVal = diff * (Number(prod.item_cost) || 0);
        if (costVal < 0) shortageLoss += Math.abs(costVal);
        else surplusGain += costVal;
      }
    });
    return {
      entered,
      discrepancies,
      shortageLoss: Math.round(shortageLoss),
      surplusGain: Math.round(surplusGain),
      netCost: Math.round(surplusGain - shortageLoss),
    };
  }, [batchInputs, productMap]);

  /**
   * Validates every non-empty batch count input, commits all entered items together via
   * performBatchCycleCount, clears the sheet on success, and reports logged discrepancies.
   */
  const handleCommitBatch = () => {
    setBatchFeedback(null);
    if (!canCycleCount) {
      setBatchFeedback({ type: 'error', msg: 'Permission Denied: Supervisor or Manager role required.' });
      return;
    }

    const itemsToSubmit: Array<{ item_sn: string; counted_qty: number; reason?: string }> = [];
    for (const [sn, rawVal] of Object.entries(batchInputs)) {
      if (rawVal === undefined || rawVal.trim() === '') continue;
      const num = parseFloat(rawVal);
      if (isNaN(num) || num < 0) {
        setBatchFeedback({ type: 'error', msg: `Invalid negative or non-numeric count entered for ${sn}.` });
        return;
      }
      const note = batchNotes[sn]?.trim();
      itemsToSubmit.push({
        item_sn: sn,
        counted_qty: num,
        reason: note ? `${batchReason}: ${note}` : batchReason,
      });
    }

    if (itemsToSubmit.length === 0) {
      setBatchFeedback({ type: 'error', msg: 'Enter physical count quantities for at least one product before submitting.' });
      return;
    }

    const res = performBatchCycleCount({
      items: itemsToSubmit,
      reason: batchReason,
      adjustStock: batchAdjustStock,
    });

    if (!res.success) {
      setBatchFeedback({ type: 'error', msg: res.error || 'Failed to commit batch stocktake.' });
      return;
    }

    const diffFound = (res.records || []).filter(r => r.discrepancy !== 0).length;
    setBatchInputs({});
    setBatchNotes({});
    setBatchFeedback({
      type: 'success',
      msg: `Committed ${res.records?.length || 0} physical stock counts (${diffFound} discrepancies logged to the Discrepancy Report). ${
        batchAdjustStock ? 'System inventory quantities were reconciled immediately.' : 'Audited without modifying system quantities.'
      }`,
    });
  };

  // Print & Export Handlers
  /** Stages an individual audit record into the hidden slip DOM and triggers print. */
  const handlePrintSlip = (rec: CycleCountRecord) => {
    setPrintingSlip(rec);
    setTimeout(() => {
      triggerPrintSection('printing-cycle-count-slip');
    }, 150);
  };

  /** Prints the A4 Stock Count Discrepancy Report for the active period and filter. */
  const handlePrintDiscrepancyReport = () => {
    triggerPrintSection('printing-cycle-count-report');
  };

  /** Generates and downloads a landscape A4 PDF of the active Discrepancy Report. */
  const handleDownloadDiscrepancyPdf = () => {
    const slug = scheduleRange === 'quarter' ? `Q${selectedQuarter}_${selectedQuarterYear}` : scheduleRange;
    void triggerDownloadPdf(
      'printing-cycle-count-report',
      `smartsales_stock_discrepancy_report_${slug}_${formatLocalDateKey(new Date())}.pdf`,
      true
    );
  };

  /** Exports the filtered discrepancy ledger rows plus a trailing GRAND TOTALS row to Excel (.xlsx). */
  const handleExportDiscrepancyExcel = () => {
    const rows: Record<string, any>[] = filteredHistory.map(r => ({
      'Count Ref': r.count_id,
      'Date & Time': r.date_time,
      'SKU': r.item_sn,
      'Product Name': r.item_name,
      'Category': r.product_category || 'General',
      'Unit': r.unit || 'units',
      'System Stock': r.system_qty,
      'Physical Count': r.counted_qty,
      'Variance (Signed)': r.discrepancy,
      'Variance Magnitude': r.abs_discrepancy,
      'Direction': r.discrepancy < 0 ? 'Shortage' : r.discrepancy > 0 ? 'Surplus' : 'Exact Match',
      [`Unit Cost (${getCurrencySymbol()})`]: r.unit_cost,
      [`Variance Cost Value (${getCurrencySymbol()})`]: r.variance_cost,
      'Status': r.adjusted ? 'Reconciled' : 'Audited Only',
      'Inspector': r.staff_name || 'Supervisor',
      'Reason / Notes': r.reason || '',
    }));

    // Append summary footer row matching the on-screen table grand totals
    rows.push({
      'Count Ref': 'GRAND TOTALS',
      'Date & Time': scheduleRangeLabel,
      'SKU': `${filteredHistory.length} Records`,
      'Product Name': `Shortages: ${getCurrencySymbol()}${stats.rowShortageCost.toLocaleString()} | Surpluses: ${getCurrencySymbol()}${stats.rowSurplusCost.toLocaleString()}`,
      'Category': '',
      'Unit': '',
      'System Stock': stats.rowTotalSystem,
      'Physical Count': stats.rowTotalCounted,
      'Variance (Signed)': stats.rowNetVarianceQty,
      'Variance Magnitude': stats.rowAbsVarianceQty,
      'Direction': stats.rowNetVarianceCost < 0 ? 'Net Shortage Loss' : stats.rowNetVarianceCost > 0 ? 'Net Surplus Gain' : 'Balanced',
      [`Unit Cost (${getCurrencySymbol()})`]: '',
      [`Variance Cost Value (${getCurrencySymbol()})`]: stats.rowNetVarianceCost,
      'Status': '',
      'Inspector': activeStaff.staff_name,
      'Reason / Notes': '',
    });

    const slug = scheduleRange === 'quarter' ? `Q${selectedQuarter}_${selectedQuarterYear}` : scheduleRange;
    exportRowsToExcel(
      `smartsales_stock_discrepancy_report_${slug}_${formatLocalDateKey(new Date())}.xlsx`,
      'Stock Discrepancies',
      rows
    );
  };

  /** Prints the blank A4 Physical Stocktake Count Worksheet for manual shelf counts. */
  const handlePrintBlankSheet = () => {
    triggerPrintSection('printing-stock-count-sheet');
  };

  /** Downloads a landscape A4 PDF copy of the blank Physical Stocktake Count Worksheet. */
  const handleDownloadBlankSheetPdf = () => {
    void triggerDownloadPdf(
      'printing-stock-count-sheet',
      `smartsales_physical_stocktake_sheet_${formatLocalDateKey(new Date())}.pdf`,
      true
    );
  };

  return (
    <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 py-6 space-y-6">
      <div className="no-print space-y-6">
        {/* Top Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2 flex-wrap gap-y-1">
              <span className="p-2 bg-amber-500/15 text-amber-800 rounded-xl border border-amber-300">
                <ClipboardCheck className="w-5 h-5 text-amber-700" />
              </span>
              <h2 className="text-xl font-bold text-slate-900">
                Cycle Count & Stock Discrepancy Audit
              </h2>
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 font-mono font-bold">
                Daily / Weekly / Monthly / Quarterly
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Print physical stocktake worksheets, record store counts (single or batch), and generate date-filtered Stock Count Discrepancy Reports with cost valuation.
            </p>
          </div>

          {/* 3-Way Tab Switch Pills */}
          <div className="flex flex-wrap items-center bg-slate-200/80 p-1 rounded-xl gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('DISCREPANCY_REPORT');
                setFormSuccess(null);
                setFormError(null);
              }}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeSubTab === 'DISCREPANCY_REPORT'
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-4 h-4 text-rose-600" />
              <span>Discrepancy Report ({enrichedCounts.filter(c => c.discrepancy !== 0).length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('BATCH_SHEET');
                setBatchFeedback(null);
              }}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeSubTab === 'BATCH_SHEET'
                  ? 'bg-white text-emerald-900 shadow-xs border border-emerald-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ClipboardList className="w-4 h-4 text-emerald-600" />
              <span>Batch Stocktake Sheet</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveSubTab('AUDIT_FORM');
                setFormSuccess(null);
                setFormError(null);
              }}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeSubTab === 'AUDIT_FORM'
                  ? 'bg-white text-amber-900 shadow-xs border border-amber-200/80'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Scale className="w-4 h-4 text-amber-600" />
              <span>Single Item Audit</span>
            </button>
          </div>
        </div>

        {/* KPI Cards (Scoped to Active Report Period) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Items Audited</div>
            <div className="text-2xl font-black text-slate-900 mt-0.5 font-mono">{stats.totalCounts}</div>
            <div className="text-[10px] text-slate-400 mt-0.5">{stats.reconciledCount} reconciled to stock</div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-rose-200/80 shadow-xs">
            <div className="text-[10px] font-bold text-rose-600 uppercase tracking-wider">Discrepancies</div>
            <div className="text-2xl font-black text-rose-700 mt-0.5 font-mono">{stats.discrepanciesFound}</div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              <span className="text-rose-600 font-semibold">{stats.shortageCount} Shortages</span> •{' '}
              <span className="text-blue-600 font-semibold">{stats.surplusCount} Surpluses</span>
            </div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-rose-200/80 shadow-xs">
            <div className="text-[10px] font-bold text-rose-700 uppercase tracking-wider">Shortage Loss (Cost)</div>
            <div className="text-xl font-black text-rose-700 mt-0.5 font-mono">
              -{getCurrencySymbol()}{stats.totalShortageCost.toLocaleString()}
            </div>
            <div className="text-[10px] text-rose-500 mt-0.5">Physical count &lt; System stock</div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-blue-200/80 shadow-xs">
            <div className="text-[10px] font-bold text-blue-700 uppercase tracking-wider">Surplus Gain (Cost)</div>
            <div className="text-xl font-black text-blue-700 mt-0.5 font-mono">
              +{getCurrencySymbol()}{stats.totalSurplusCost.toLocaleString()}
            </div>
            <div className="text-[10px] text-blue-500 mt-0.5">Physical count &gt; System stock</div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-amber-200 shadow-xs">
            <div className="text-[10px] font-bold text-amber-800 uppercase tracking-wider">Net Cost Impact</div>
            <div
              className={`text-xl font-black mt-0.5 font-mono ${
                stats.netVarianceCost < 0
                  ? 'text-rose-700'
                  : stats.netVarianceCost > 0
                  ? 'text-emerald-700'
                  : 'text-slate-700'
              }`}
            >
              {stats.netVarianceCost > 0
                ? `+${getCurrencySymbol()}${stats.netVarianceCost.toLocaleString()}`
                : stats.netVarianceCost < 0
                ? `-${getCurrencySymbol()}${Math.abs(stats.netVarianceCost).toLocaleString()}`
                : `${getCurrencySymbol()}0`}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              Net qty: {stats.netVarianceQty > 0 ? `+${stats.netVarianceQty}` : stats.netVarianceQty}
            </div>
          </div>
        </div>

        {/* ================================================================= */}
        {/* TAB 1: DATE-DRIVEN STOCK COUNT DISCREPANCY REPORT & AUDIT LEDGER  */}
        {/* ================================================================= */}
        {activeSubTab === 'DISCREPANCY_REPORT' && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden p-5 space-y-4">
            {/* Schedule Period Bar + Print / Download Actions */}
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <Calendar className="w-4 h-4 text-amber-600" />
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Reporting Schedule & Period
                  </span>
                  <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                    {scheduleRangeLabel}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
                  {(
                    [
                      { id: 'today', label: 'Daily (Today)' },
                      { id: 'yesterday', label: 'Yesterday' },
                      { id: 'week', label: 'Weekly (7d)' },
                      { id: 'month', label: 'Monthly' },
                      { id: 'quarter', label: 'Quarterly' },
                      { id: 'custom', label: 'Custom Range' },
                      { id: 'all', label: 'All Time' },
                    ] as Array<{ id: ScheduleRange; label: string }>
                  ).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScheduleRange(opt.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        scheduleRange === opt.id
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Quarter Sub-Selector */}
                {scheduleRange === 'quarter' && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                    <span className="font-semibold text-slate-600">Select Quarter:</span>
                    {[1, 2, 3, 4].map(q => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setSelectedQuarter(q)}
                        className={`px-2.5 py-1 rounded-lg font-bold border cursor-pointer ${
                          selectedQuarter === q
                            ? 'bg-amber-600 text-white border-amber-700'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Q{q} ({['Jan-Mar', 'Apr-Jun', 'Jul-Sep', 'Oct-Dec'][q - 1]})
                      </button>
                    ))}
                    <select
                      value={selectedQuarterYear}
                      onChange={e => setSelectedQuarterYear(Number(e.target.value))}
                      className="px-2.5 py-1 bg-white border border-slate-300 rounded-lg font-mono font-bold text-slate-800"
                    >
                      {[nowDate.getFullYear() - 2, nowDate.getFullYear() - 1, nowDate.getFullYear(), nowDate.getFullYear() + 1].map(y => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Custom Date Range Inputs */}
                {scheduleRange === 'custom' && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                    <label className="flex items-center space-x-1.5">
                      <span className="font-semibold text-slate-600">From:</span>
                      <input
                        type="date"
                        value={customStartDate}
                        onChange={e => setCustomStartDate(e.target.value)}
                        className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-slate-800"
                      />
                    </label>
                    <label className="flex items-center space-x-1.5">
                      <span className="font-semibold text-slate-600">To:</span>
                      <input
                        type="date"
                        value={customEndDate}
                        onChange={e => setCustomEndDate(e.target.value)}
                        className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-slate-800"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Clean Grouped Export & Print Action Bar */}
              <div className="flex flex-wrap items-center gap-3 shrink-0 self-start xl:self-center">
                <ActionMenu
                  label="Export & Worksheets"
                  icon={<Download className="w-4 h-4 text-indigo-600" />}
                  variant="outline"
                  items={[
                    {
                      id: 'cc-pdf',
                      section: 'Discrepancy Report Soft Copy',
                      label: 'Download Report PDF',
                      description: 'A4 landscape variance & cost valuation',
                      icon: <Download className="w-4 h-4 text-indigo-600" />,
                      badge: 'PDF',
                      tone: 'accent',
                      onClick: handleDownloadDiscrepancyPdf,
                    },
                    {
                      id: 'cc-excel',
                      section: 'Discrepancy Report Soft Copy',
                      label: 'Export Report Excel',
                      description: 'Spreadsheet with summary grand totals',
                      icon: <FileSpreadsheet className="w-4 h-4 text-emerald-600" />,
                      badge: 'XLSX',
                      tone: 'success',
                      onClick: handleExportDiscrepancyExcel,
                    },
                    {
                      id: 'cc-blank-print',
                      section: 'Physical Stocktake Worksheets',
                      label: 'Print Blank Count Sheet',
                      description: 'Shelf count list with write-in columns',
                      icon: <ClipboardList className="w-4 h-4 text-slate-600" />,
                      badge: 'A4',
                      onClick: handlePrintBlankSheet,
                    },
                    {
                      id: 'cc-blank-pdf',
                      section: 'Physical Stocktake Worksheets',
                      label: 'Download Blank Sheet PDF',
                      description: 'Save printable stocktake worksheet',
                      icon: <Download className="w-4 h-4 text-slate-600" />,
                      badge: 'PDF',
                      onClick: handleDownloadBlankSheetPdf,
                    },
                  ]}
                />

                <button
                  type="button"
                  onClick={handlePrintDiscrepancyReport}
                  className="h-9 inline-flex items-center gap-2 px-4 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold shadow-xs cursor-pointer transition-colors"
                  title="Print official Stock Count Discrepancy Report"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Report</span>
                </button>
              </div>
            </div>

            {/* Search & Variance Direction Bar */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search discrepancy report by count ID, product name, SKU, category, inspector, or reason..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                />
              </div>

              <div className="flex items-center space-x-2">
                <Filter className="w-4 h-4 text-slate-400 shrink-0" />
                <select
                  value={varianceFilter}
                  onChange={e => setVarianceFilter(e.target.value as VarianceFilter)}
                  className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                >
                  <option value="DISCREPANCY">Discrepancies Only ({stats.discrepanciesFound})</option>
                  <option value="SHORTAGE">Shortages Only (&lt; System) ({stats.shortageCount})</option>
                  <option value="SURPLUS">Surpluses Only (&gt; System) ({stats.surplusCount})</option>
                  <option value="ALL">All Audit Counts ({stats.totalCounts})</option>
                  <option value="MATCH">Exact Matches (Zero Variance)</option>
                  <option value="RECONCILED">Reconciled to Stock ({stats.reconciledCount})</option>
                </select>
              </div>
            </div>

            {/* Discrepancy Table */}
            {filteredHistory.length === 0 ? (
              <div className="text-center py-16 text-slate-400 text-xs space-y-2">
                <FileText className="w-10 h-10 mx-auto text-slate-300" />
                <p className="font-bold text-slate-600">No stock count records found for {scheduleRangeLabel}.</p>
                <p className="text-[11px] text-slate-400">
                  Switch period (e.g. All Time / Monthly / Quarterly) or log physical counts via Batch Stocktake Sheet.
                </p>
              </div>
            ) : (
              <div className="border border-slate-200 rounded-xl overflow-x-auto shadow-xs">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900 text-slate-200 font-semibold text-[11px]">
                    <tr>
                      <th className="p-3">Count Ref / Date</th>
                      <th className="p-3">Audited Product</th>
                      <th className="p-3 text-right">System Stock</th>
                      <th className="p-3 text-right">Physical Count</th>
                      <th className="p-3 text-right">Variance (Diff)</th>
                      <th className="p-3 text-right">Unit Cost ({getCurrencySymbol()})</th>
                      <th className="p-3 text-right">Variance Cost ({getCurrencySymbol()})</th>
                      <th className="p-3 text-center">Status</th>
                      <th className="p-3 text-right">Slip</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredHistory.map(rec => {
                      const isMatch = rec.discrepancy === 0;
                      const isGain = rec.discrepancy > 0;
                      return (
                        <tr key={rec.count_id} className="hover:bg-slate-50 transition-colors">
                          <td className="p-3 font-mono whitespace-nowrap">
                            <div className="font-bold text-slate-900">{rec.count_id}</div>
                            <div className="text-[10px] text-slate-500 font-normal mt-0.5">{rec.date_time}</div>
                            <div className="text-[10px] text-slate-600 flex items-center space-x-1 mt-0.5 font-sans">
                              <UserCheck className="w-3 h-3 text-emerald-600" />
                              <span>{rec.staff_name || 'Supervisor'}</span>
                            </div>
                          </td>
                          <td className="p-3">
                            <div className="font-bold text-slate-900">{rec.item_name || rec.item_sn}</div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              {rec.item_sn} • {rec.product_category}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate max-w-xs mt-0.5">{rec.reason}</div>
                          </td>
                          <td className="p-3 text-right font-mono text-slate-700 whitespace-nowrap">
                            {rec.system_qty} <span className="text-[10px] text-slate-400">{rec.unit}</span>
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-amber-700 whitespace-nowrap">
                            {rec.counted_qty} <span className="text-[10px] text-amber-500">{rec.unit}</span>
                          </td>
                          <td className="p-3 text-right font-mono whitespace-nowrap">
                            <div
                              className={`font-black ${
                                isMatch ? 'text-emerald-600' : isGain ? 'text-blue-600' : 'text-rose-600'
                              }`}
                            >
                              {isGain ? `+${rec.discrepancy}` : rec.discrepancy} {rec.unit}
                            </div>
                            {!isMatch && (
                              <div className="text-[10px] font-sans font-semibold text-slate-500">
                                {isGain ? `Surplus of ${rec.abs_discrepancy}` : `Shortage of ${rec.abs_discrepancy}`}
                              </div>
                            )}
                          </td>
                          <td className="p-3 text-right font-mono text-slate-600 whitespace-nowrap">
                            {getCurrencySymbol()}{rec.unit_cost.toLocaleString()}
                          </td>
                          <td className="p-3 text-right font-mono font-black whitespace-nowrap">
                            <span
                              className={
                                rec.variance_cost === 0
                                  ? 'text-slate-500'
                                  : rec.variance_cost > 0
                                  ? 'text-blue-700'
                                  : 'text-rose-700'
                              }
                            >
                              {rec.variance_cost > 0
                                ? `+${getCurrencySymbol()}${Math.round(rec.variance_cost).toLocaleString()}`
                                : rec.variance_cost < 0
                                ? `-${getCurrencySymbol()}${Math.round(Math.abs(rec.variance_cost)).toLocaleString()}`
                                : `${getCurrencySymbol()}0`}
                            </span>
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            {rec.adjusted ? (
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Reconciled
                              </span>
                            ) : (
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                                Audited Only
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handlePrintSlip(rec)}
                              title="Print Stock Reconciliation Slip"
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                            >
                              <Printer className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-slate-900 text-white font-mono text-xs font-bold">
                    <tr>
                      <td className="p-3.5" colSpan={2}>
                        GRAND TOTALS ({filteredHistory.length} records)
                        <div className="text-[10px] font-sans font-normal text-slate-300 mt-0.5">
                          Shortage Loss: -{getCurrencySymbol()}{stats.rowShortageCost.toLocaleString()} • Surplus Gain: +{getCurrencySymbol()}{stats.rowSurplusCost.toLocaleString()}
                        </div>
                      </td>
                      <td className="p-3.5 text-right">{stats.rowTotalSystem.toLocaleString()}</td>
                      <td className="p-3.5 text-right text-amber-300">{stats.rowTotalCounted.toLocaleString()}</td>
                      <td className="p-3.5 text-right">
                        <div className={stats.rowNetVarianceQty < 0 ? 'text-rose-300' : stats.rowNetVarianceQty > 0 ? 'text-blue-300' : 'text-emerald-300'}>
                          {stats.rowNetVarianceQty > 0 ? `+${stats.rowNetVarianceQty}` : stats.rowNetVarianceQty}
                        </div>
                        <div className="text-[10px] font-normal text-slate-300">
                          Abs: {stats.rowAbsVarianceQty}
                        </div>
                      </td>
                      <td className="p-3.5 text-right text-slate-400">—</td>
                      <td
                        className={`p-3.5 text-right text-sm ${
                          stats.rowNetVarianceCost < 0
                            ? 'text-rose-300'
                            : stats.rowNetVarianceCost > 0
                            ? 'text-emerald-300'
                            : 'text-white'
                        }`}
                      >
                        {stats.rowNetVarianceCost > 0
                          ? `+${getCurrencySymbol()}${stats.rowNetVarianceCost.toLocaleString()}`
                          : stats.rowNetVarianceCost < 0
                          ? `-${getCurrencySymbol()}${Math.abs(stats.rowNetVarianceCost).toLocaleString()}`
                          : `${getCurrencySymbol()}0`}
                      </td>
                      <td className="p-3.5" colSpan={2} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: BATCH PHYSICAL STOCKTAKE ENTRY SHEET                       */}
        {/* ================================================================= */}
        {activeSubTab === 'BATCH_SHEET' && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
                  <Layers className="w-4 h-4 text-emerald-600" />
                  <span>Batch Physical Stocktake Entry Sheet</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Print the blank count sheet, count items on the shelves, and enter actual physical numbers below. Only items with an entered count will be committed.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadBlankSheetPdf}
                  className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Blank Sheet PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handlePrintBlankSheet}
                  className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Blank Count Sheet</span>
                </button>
              </div>
            </div>

            {batchFeedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
                  batchFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <div className="flex items-center space-x-2 font-semibold">
                  {batchFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{batchFeedback.msg}</span>
                </div>
                {batchFeedback.type === 'success' && (
                  <button
                    type="button"
                    onClick={() => {
                      setScheduleRange('today');
                      setVarianceFilter('DISCREPANCY');
                      setActiveSubTab('DISCREPANCY_REPORT');
                    }}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-bold text-xs shrink-0 cursor-pointer"
                  >
                    View Today's Discrepancy Report →
                  </button>
                )}
              </div>
            )}

            {/* Filters & Batch Summary Bar */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div className="relative md:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={batchSearch}
                  onChange={e => setBatchSearch(e.target.value)}
                  placeholder="Filter stocktake sheet by product name, SKU, or barcode..."
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                />
              </div>
              <select
                value={batchCategory}
                onChange={e => setBatchCategory(e.target.value)}
                className="py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-700"
              >
                {categoriesList.map(cat => (
                  <option key={cat} value={cat}>{cat === 'All' ? 'All Categories' : cat}</option>
                ))}
              </select>
              <label className="flex items-center space-x-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={batchOnlyEntered}
                  onChange={e => setBatchOnlyEntered(e.target.checked)}
                  className="rounded text-emerald-600"
                />
                <span className="font-semibold text-slate-700">Entered only ({batchSummary.entered})</span>
              </label>
            </div>

            {/* Live Batch Discrepancy Preview Strip */}
            <div className="p-3.5 bg-slate-900 text-white rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-4 font-mono">
                <span>Entered: <strong className="text-amber-300">{batchSummary.entered}</strong> items</span>
                <span>Variances: <strong className="text-rose-300">{batchSummary.discrepancies}</strong></span>
                <span>Shortages: <strong className="text-rose-400">-{getCurrencySymbol()}{batchSummary.shortageLoss.toLocaleString()}</strong></span>
                <span>Surpluses: <strong className="text-blue-300">+{getCurrencySymbol()}{batchSummary.surplusGain.toLocaleString()}</strong></span>
                <span>
                  Net Impact:{' '}
                  <strong className={batchSummary.netCost < 0 ? 'text-rose-300' : 'text-emerald-300'}>
                    {batchSummary.netCost >= 0 ? `+${getCurrencySymbol()}${batchSummary.netCost.toLocaleString()}` : `-${getCurrencySymbol()}${Math.abs(batchSummary.netCost).toLocaleString()}`}
                  </strong>
                </span>
              </div>
              {batchSummary.entered > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setBatchInputs({});
                    setBatchNotes({});
                  }}
                  className="text-[11px] text-slate-300 hover:text-white underline cursor-pointer"
                >
                  Clear All Entries
                </button>
              )}
            </div>

            {/* Batch Entry Table */}
            <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-700 uppercase tracking-wider font-bold text-[10px] sticky top-0 z-10 border-b border-slate-200">
                  <tr>
                    <th className="p-3">SKU & Product</th>
                    <th className="p-3">Category</th>
                    <th className="p-3 text-right">System Stock</th>
                    <th className="p-3 text-right w-36">Physical Count</th>
                    <th className="p-3 text-right">Live Variance</th>
                    <th className="p-3 text-right">Cost Impact ({getCurrencySymbol()})</th>
                    <th className="p-3">Optional Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batchProducts.map(prod => {
                    const rawVal = batchInputs[prod.item_sn] ?? '';
                    const hasVal = rawVal.trim() !== '' && !isNaN(parseFloat(rawVal));
                    const sys = roundQty(prod.quantity);
                    const phy = hasVal ? roundQty(parseFloat(rawVal)) : null;
                    const diff = phy !== null ? roundQty(phy - sys) : null;
                    const costImpact = diff !== null ? Math.round(diff * (Number(prod.item_cost) || 0)) : null;

                    return (
                      <tr
                        key={prod.item_sn}
                        className={
                          diff !== null && diff < 0
                            ? 'bg-rose-50/40'
                            : diff !== null && diff > 0
                            ? 'bg-blue-50/40'
                            : hasVal
                            ? 'bg-emerald-50/30'
                            : 'hover:bg-slate-50'
                        }
                      >
                        <td className="p-2.5">
                          <div className="font-bold text-slate-900">{prod.item_name}</div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {prod.item_sn} • Cost: {getCurrencySymbol()}{(Number(prod.item_cost) || 0).toLocaleString()}/{prod.product_measure_unit}
                          </div>
                        </td>
                        <td className="p-2.5 text-slate-600">{prod.product_category || 'General'}</td>
                        <td className="p-2.5 text-right font-mono font-bold text-slate-800 whitespace-nowrap">
                          {sys} <span className="text-[10px] font-normal text-slate-400">{prod.product_measure_unit}</span>
                        </td>
                        <td className="p-2.5 text-right">
                          <input
                            type="number"
                            step="any"
                            min="0"
                            placeholder={String(sys)}
                            value={rawVal}
                            onChange={e =>
                              setBatchInputs(prev => ({
                                ...prev,
                                [prod.item_sn]: e.target.value,
                              }))
                            }
                            className="w-28 text-right px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono font-bold text-slate-900 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                          />
                        </td>
                        <td className="p-2.5 text-right font-mono font-black whitespace-nowrap">
                          {diff === null ? (
                            <span className="text-slate-300 font-normal">—</span>
                          ) : diff === 0 ? (
                            <span className="text-emerald-600">0 (Match)</span>
                          ) : diff < 0 ? (
                            <span className="text-rose-600">{diff} (Short {Math.abs(diff)})</span>
                          ) : (
                            <span className="text-blue-600">+{diff} (Surplus)</span>
                          )}
                        </td>
                        <td className="p-2.5 text-right font-mono font-bold whitespace-nowrap">
                          {costImpact === null ? (
                            <span className="text-slate-300 font-normal">—</span>
                          ) : costImpact === 0 ? (
                            <span className="text-slate-500">{getCurrencySymbol()}0</span>
                          ) : costImpact < 0 ? (
                            <span className="text-rose-700">-{getCurrencySymbol()}{Math.abs(costImpact).toLocaleString()}</span>
                          ) : (
                            <span className="text-blue-700">+{getCurrencySymbol()}{costImpact.toLocaleString()}</span>
                          )}
                        </td>
                        <td className="p-2.5">
                          <input
                            type="text"
                            placeholder="Optional remark..."
                            value={batchNotes[prod.item_sn] ?? ''}
                            onChange={e =>
                              setBatchNotes(prev => ({
                                ...prev,
                                [prod.item_sn]: e.target.value,
                              }))
                            }
                            className="w-full min-w-[140px] px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-700"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Batch Reason, Reconcile Toggle & Commit Button */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Stocktake Schedule / Reason *
                </label>
                <select
                  value={batchReason}
                  onChange={e => setBatchReason(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs text-slate-800"
                >
                  <option value="Daily physical stocktake audit">Daily physical stocktake audit</option>
                  <option value="Weekly physical stocktake audit">Weekly physical stocktake audit</option>
                  <option value="Monthly physical stocktake audit">Monthly physical stocktake audit</option>
                  <option value="Quarterly physical stocktake audit">Quarterly physical stocktake audit</option>
                  <option value="Scheduled physical stocktake & shelf count">Scheduled physical stocktake & shelf count</option>
                  <option value="Shrinkage / discrepancy investigation">Shrinkage / discrepancy investigation</option>
                </select>
              </div>
              <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl flex items-start space-x-3">
                <input
                  type="checkbox"
                  id="batchAdjustStockCheckbox"
                  checked={batchAdjustStock}
                  onChange={e => setBatchAdjustStock(e.target.checked)}
                  className="w-4 h-4 mt-0.5 text-amber-600 rounded border-slate-300 cursor-pointer"
                />
                <label htmlFor="batchAdjustStockCheckbox" className="text-xs text-slate-700 cursor-pointer">
                  <span className="font-bold text-slate-900 block">Reconcile Database Stock Immediately</span>
                  Update SQLite inventory quantities for all entered items and log variances to the Discrepancy Report.
                </label>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={batchSummary.entered === 0}
                onClick={handleCommitBatch}
                className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-bold text-xs shadow-md flex items-center space-x-2 cursor-pointer"
              >
                <ClipboardCheck className="w-4 h-4" />
                <span>Commit Batch Physical Count ({batchSummary.entered} Items)</span>
              </button>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: SINGLE ITEM AUDIT FORM                                     */}
        {/* ================================================================= */}
        {activeSubTab === 'AUDIT_FORM' && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-sm text-slate-900">
                  Conduct Single-Item Physical Count & Scale Inspection
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Compare actual counted store inventory or scale weight against central SQLite balance.
                </p>
              </div>
              <div className="text-xs text-slate-500 font-mono bg-white px-3 py-1.5 rounded-lg border border-slate-200">
                Inspector: <strong className="text-slate-800">{activeStaff.staff_name}</strong> ({activeStaff.role})
              </div>
            </div>

            <div className="p-6">
              {formError && (
                <div className="mb-5 p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-center space-x-2 text-xs text-rose-800">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{formError}</span>
                </div>
              )}

              {formSuccess && (
                <div className="mb-5 p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex flex-col space-y-2 text-xs text-emerald-900">
                  <div className="flex items-center space-x-2 font-bold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{formSuccess}</span>
                  </div>
                  {lastCommittedCount && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => handlePrintSlip(lastCommittedCount)}
                        className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-xs flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>Print Reconciliation Slip</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setScheduleRange('today');
                          setActiveSubTab('DISCREPANCY_REPORT');
                        }}
                        className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-bold text-xs cursor-pointer"
                      >
                        Open Discrepancy Report →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFormSuccess(null);
                          setLastCommittedCount(null);
                        }}
                        className="px-3 py-1.5 bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100/50 rounded-lg font-semibold text-xs transition-colors cursor-pointer"
                      >
                        Count Another Item
                      </button>
                    </div>
                  )}
                </div>
              )}

              {products.length === 0 ? (
                <div className="text-center py-16 text-slate-400 space-y-2">
                  <Package className="w-12 h-12 mx-auto text-slate-300" />
                  <h4 className="font-bold text-slate-700 text-sm">No Inventory Products Found</h4>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    Add or import inventory items before conducting physical cycle count audits.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleExecuteCount} className="space-y-6">
                  {/* Searchable Product Selection */}
                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Search & Select Product to Audit *
                    </label>
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={singleSearch}
                        onChange={e => setSingleSearch(e.target.value)}
                        placeholder="Quick search SKU, product name, or barcode..."
                        className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                      />
                    </div>
                    <select
                      value={currentProduct?.item_sn || ''}
                      onChange={e => handleProductSelect(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl p-3 text-xs font-semibold text-slate-900 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                    >
                      {singleFilteredProducts.map(p => (
                        <option key={p.item_sn} value={p.item_sn}>
                          {p.item_sn} — {p.item_name} ({roundQty(p.quantity)} {p.product_measure_unit || 'units'} in system, Cost: {getCurrencySymbol()}{(p.item_cost || 0).toLocaleString()})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Variance Comparison Cards */}
                  {currentProduct && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-50 p-5 rounded-2xl border border-slate-200">
                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                          Current System Stock
                        </span>
                        <div className="text-2xl font-black text-slate-900 font-mono mt-1">
                          {systemQty}{' '}
                          <span className="text-xs font-normal text-slate-500">
                            {currentProduct.product_measure_unit || 'units'}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400">Recorded in central database</span>
                      </div>

                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                          Actual Physical Count / Scale Reading
                        </span>
                        <div className="text-2xl font-black text-amber-600 font-mono mt-1">
                          {countedQty}{' '}
                          <span className="text-xs font-normal text-amber-500">
                            {currentProduct.product_measure_unit || 'units'}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400">Physically verified quantity</span>
                      </div>

                      <div>
                        <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                          Variance & Financial Impact
                        </span>
                        <div
                          className={`text-2xl font-black font-mono mt-1 flex items-center space-x-1.5 ${
                            discrepancy === 0
                              ? 'text-emerald-600'
                              : discrepancy > 0
                              ? 'text-blue-600'
                              : 'text-rose-600'
                          }`}
                        >
                          {discrepancy === 0 ? (
                            <Minus className="w-5 h-5 shrink-0" />
                          ) : discrepancy > 0 ? (
                            <TrendingUp className="w-5 h-5 shrink-0" />
                          ) : (
                            <TrendingDown className="w-5 h-5 shrink-0" />
                          )}
                          <span>
                            {discrepancy > 0 ? `+${discrepancy}` : discrepancy}{' '}
                            <span className="text-xs font-normal">{currentProduct.product_measure_unit || 'units'}</span>
                          </span>
                        </div>
                        <span className="text-[11px] font-bold block mt-0.5">
                          {financialVariance === 0 ? (
                            <span className="text-emerald-600 font-semibold">Zero Financial Variance</span>
                          ) : financialVariance > 0 ? (
                            <span className="text-blue-600">+{getCurrencySymbol()}{financialVariance.toLocaleString()} stock gain (Mag: {Math.abs(discrepancy)})</span>
                          ) : (
                            <span className="text-rose-600">-{getCurrencySymbol()}{Math.abs(financialVariance).toLocaleString()} shortage loss (Mag: {Math.abs(discrepancy)})</span>
                          )}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Counted Quantity Input */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2 flex items-center justify-between">
                      <span>Physical Counted Quantity / Weight ({currentProduct?.product_measure_unit || 'units'}) *</span>
                      <span className="text-[11px] text-amber-800 font-medium">Physical count / digital scale reading</span>
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={countedQty}
                        onChange={e => setCountedQty(parseFloat(e.target.value) || 0)}
                        required
                        className="w-full bg-white border border-slate-300 rounded-xl p-3 pr-16 text-base font-bold font-mono text-slate-900 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                      />
                      <span className="absolute right-4 top-3.5 text-xs font-bold text-slate-500">
                        {currentProduct?.product_measure_unit || 'units'}
                      </span>
                    </div>
                  </div>

                  {/* Audit Reason Category & Specific Notes */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                        Audit Reason Category *
                      </label>
                      <select
                        value={reason}
                        onChange={e => setReason(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl p-3 text-xs text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                      >
                        <option value="Routine physical audit & scale calibration">Routine physical audit & scale calibration</option>
                        <option value="Daily / Weekly / Monthly stocktake variance">Daily / Weekly / Monthly stocktake variance</option>
                        <option value="Packaging damage or shrinkage discrepancy">Packaging damage or shrinkage discrepancy</option>
                        <option value="Trimming, handling, or portioning loss">Trimming, handling, or portioning loss</option>
                        <option value="Damaged / expired stock write-off">Damaged / expired stock write-off</option>
                        <option value="Data entry / cashier miscount correction">Cashier miscount correction</option>
                        <option value="Suspected theft / inventory shrinkage investigation">Suspected theft / inventory shrinkage investigation</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                        Specific Notes & Scale Observation
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Shelf count verified; 5 packs missing"
                        value={customNotes}
                        onChange={e => setCustomNotes(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl p-3 text-xs text-slate-800 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                      />
                    </div>
                  </div>

                  {/* Stock Reconcile Option Checkbox */}
                  <div className="p-4 bg-amber-50/70 border border-amber-200 rounded-xl flex items-start space-x-3">
                    <input
                      type="checkbox"
                      id="adjustStockCheckbox"
                      checked={adjustStock}
                      onChange={e => setAdjustStock(e.target.checked)}
                      className="w-4 h-4 mt-0.5 text-amber-600 rounded border-slate-300 focus:ring-amber-500 cursor-pointer"
                    />
                    <label htmlFor="adjustStockCheckbox" className="text-xs text-slate-700 font-medium cursor-pointer">
                      <span className="font-bold text-slate-900 block">
                        Reconcile Database Stock Immediately (Commit to SQLite)
                      </span>
                      Update the current inventory level in SQLite to match the counted {countedQty}{' '}
                      {currentProduct?.product_measure_unit || 'units'}. Discrepancy details and cost impact will be logged permanently.
                    </label>
                  </div>

                  {/* Submit Action Button */}
                  <div className="pt-2 flex justify-end space-x-3">
                    <button
                      type="submit"
                      className="px-6 py-3 rounded-xl bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white font-bold text-xs shadow-md transition-all flex items-center space-x-2 cursor-pointer"
                    >
                      <Scale className="w-4 h-4" />
                      <span>Commit Physical Count to SQLite Ledger</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* PRINTABLE REPORT 1: OFFICIAL STOCK COUNT DISCREPANCY REPORT (A4)      */}
      {/* ===================================================================== */}
      <div id="printable-cycle-count-report" className="hidden print:block bg-white text-black p-6 font-sans text-xs space-y-4">
        <div className="border-b-2 border-slate-900 pb-3 flex justify-between items-end">
          <div>
            <h2 className="text-lg font-black uppercase tracking-wide">
              {receiptSettings?.business_name || 'SMARTSALES LTD'} — STOCK COUNT DISCREPANCY REPORT
            </h2>
            <p className="text-[11px] text-slate-700">
              Schedule Period: <strong>{scheduleRangeLabel}</strong> • Filter: <strong>{varianceFilter}</strong> • Printed: {new Date().toLocaleString('en-GB')}
            </p>
            <p className="text-[10px] text-slate-500">
              Generated by: {activeStaff.staff_name} ({activeStaff.role}) • Total Rows: {filteredHistory.length}
            </p>
          </div>
          <div className="text-right font-mono text-[11px] space-y-0.5">
            <div>Shortages Loss: <strong className="text-rose-700">-{getCurrencySymbol()}{stats.rowShortageCost.toLocaleString()}</strong></div>
            <div>Surpluses Gain: <strong className="text-blue-700">+{getCurrencySymbol()}{stats.rowSurplusCost.toLocaleString()}</strong></div>
            <div>
              Net Cost Impact:{' '}
              <strong>
                {stats.rowNetVarianceCost >= 0
                  ? `+${getCurrencySymbol()}${stats.rowNetVarianceCost.toLocaleString()}`
                  : `-${getCurrencySymbol()}${Math.abs(stats.rowNetVarianceCost).toLocaleString()}`}
              </strong>
            </div>
          </div>
        </div>

        <table className="w-full text-left text-[10px] border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 bg-slate-100">
              <th className="py-1.5 px-2">Count Ref</th>
              <th className="py-1.5 px-2">Date</th>
              <th className="py-1.5 px-2">SKU</th>
              <th className="py-1.5 px-2">Product Name</th>
              <th className="py-1.5 px-2 text-right">System Stock</th>
              <th className="py-1.5 px-2 text-right">Physical Count</th>
              <th className="py-1.5 px-2 text-right">Variance</th>
              <th className="py-1.5 px-2 text-right">Unit Cost</th>
              <th className="py-1.5 px-2 text-right">Variance Cost</th>
              <th className="py-1.5 px-2">Inspector / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filteredHistory.map(r => (
              <tr key={r.count_id}>
                <td className="py-1 px-2 font-mono">{r.count_id}</td>
                <td className="py-1 px-2 font-mono">{r.date_time}</td>
                <td className="py-1 px-2 font-mono">{r.item_sn}</td>
                <td className="py-1 px-2 font-bold">{r.item_name}</td>
                <td className="py-1 px-2 text-right font-mono">{r.system_qty} {r.unit}</td>
                <td className="py-1 px-2 text-right font-mono font-bold">{r.counted_qty} {r.unit}</td>
                <td className="py-1 px-2 text-right font-mono font-bold">
                  {r.discrepancy > 0 ? `+${r.discrepancy}` : r.discrepancy} {r.unit}
                </td>
                <td className="py-1 px-2 text-right font-mono">{getCurrencySymbol()}{r.unit_cost.toLocaleString()}</td>
                <td className="py-1 px-2 text-right font-mono font-bold">
                  {r.variance_cost > 0
                    ? `+${getCurrencySymbol()}${Math.round(r.variance_cost).toLocaleString()}`
                    : r.variance_cost < 0
                    ? `-${getCurrencySymbol()}${Math.round(Math.abs(r.variance_cost)).toLocaleString()}`
                    : `${getCurrencySymbol()}0`}
                </td>
                <td className="py-1 px-2">
                  {r.staff_name} — {r.reason}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-900 bg-slate-100 font-bold font-mono">
              <td className="py-2 px-2" colSpan={4}>
                GRAND TOTALS ({filteredHistory.length} Items • Shortages: -${getCurrencySymbol()}{stats.rowShortageCost.toLocaleString()} • Surpluses: +${getCurrencySymbol()}{stats.rowSurplusCost.toLocaleString()})
              </td>
              <td className="py-2 px-2 text-right">{stats.rowTotalSystem.toLocaleString()}</td>
              <td className="py-2 px-2 text-right">{stats.rowTotalCounted.toLocaleString()}</td>
              <td className="py-2 px-2 text-right">
                {stats.rowNetVarianceQty > 0 ? `+${stats.rowNetVarianceQty}` : stats.rowNetVarianceQty} (Abs {stats.rowAbsVarianceQty})
              </td>
              <td className="py-2 px-2 text-right">—</td>
              <td className="py-2 px-2 text-right">
                {stats.rowNetVarianceCost >= 0
                  ? `+${getCurrencySymbol()}${stats.rowNetVarianceCost.toLocaleString()}`
                  : `-${getCurrencySymbol()}${Math.abs(stats.rowNetVarianceCost).toLocaleString()}`}
              </td>
              <td className="py-2 px-2" />
            </tr>
          </tfoot>
        </table>

        <div className="pt-8 grid grid-cols-3 gap-8 text-center text-[10px]">
          <div className="border-t border-slate-500 pt-1">Stock Auditor / Counter Signature & Date</div>
          <div className="border-t border-slate-500 pt-1">Store Supervisor Signature & Date</div>
          <div className="border-t border-slate-500 pt-1">Store Manager Approval & Date</div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* PRINTABLE REPORT 2: BLANK PHYSICAL STOCKTAKE COUNT WORKSHEET (A4)     */}
      {/* ===================================================================== */}
      <div id="printable-stock-count-sheet" className="hidden print:block bg-white text-black p-6 font-sans text-xs space-y-4">
        <div className="border-b-2 border-slate-900 pb-3 flex justify-between items-end">
          <div>
            <h2 className="text-lg font-black uppercase tracking-wide">
              {receiptSettings?.business_name || 'SMARTSALES LTD'} — PHYSICAL STOCK COUNT WORKSHEET
            </h2>
            <p className="text-[11px] text-slate-600">
              Printed: {new Date().toLocaleString('en-GB')} • Active SKUs: {products.length} • Count Date: ___________________ • Counter: ___________________
            </p>
          </div>
          <div className="text-right text-[10px] font-mono">
            Write actual counted stock in "Physical Count" column &amp; record differences in Cycle Count Audit.
          </div>
        </div>

        <table className="w-full text-left text-[10px] border-collapse">
          <thead>
            <tr className="border-b-2 border-slate-800 bg-slate-100">
              <th className="py-1.5 px-2">SKU</th>
              <th className="py-1.5 px-2">Product Name</th>
              <th className="py-1.5 px-2">Category</th>
              <th className="py-1.5 px-2">Unit</th>
              <th className="py-1.5 px-2 text-right">System Stock</th>
              <th className="py-1.5 px-2 text-right">Unit Cost</th>
              <th className="py-1.5 px-2 text-center w-24">Physical Count</th>
              <th className="py-1.5 px-2 text-center w-20">Variance</th>
              <th className="py-1.5 px-2 w-36">Remarks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-300">
            {products.map(p => (
              <tr key={p.item_sn}>
                <td className="py-1.5 px-2 font-mono">{p.item_sn}</td>
                <td className="py-1.5 px-2 font-bold">{p.item_name}</td>
                <td className="py-1.5 px-2">{p.product_category || 'General'}</td>
                <td className="py-1.5 px-2">{p.product_measure_unit || 'units'}</td>
                <td className="py-1.5 px-2 text-right font-mono font-bold">{roundQty(p.quantity)}</td>
                <td className="py-1.5 px-2 text-right font-mono">{getCurrencySymbol()}{(Number(p.item_cost) || 0).toLocaleString()}</td>
                <td className="py-1.5 px-2 border-l border-r border-slate-300" />
                <td className="py-1.5 px-2 border-r border-slate-300" />
                <td className="py-1.5 px-2" />
              </tr>
            ))}
          </tbody>
        </table>

        <div className="pt-8 grid grid-cols-2 gap-12 text-center text-[10px]">
          <div className="border-t border-slate-500 pt-1">Physical Counter Signature & Date</div>
          <div className="border-t border-slate-500 pt-1">Supervisor / Manager Verification & Date</div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* PRINTABLE REPORT 3: INDIVIDUAL RECONCILIATION SLIP                    */}
      {/* ===================================================================== */}
      {printingSlip && (() => {
        // Resolve enriched cost/variance fields for legacy records missing saved valuation columns
        const enrichedSlip = enrichedCounts.find(c => c.count_id === printingSlip.count_id) || {
          ...printingSlip,
          unit_cost: printingSlip.unit_cost ?? (productMap.get(printingSlip.item_sn)?.item_cost || 0),
          variance_cost:
            printingSlip.variance_cost ??
            Math.round((Number(printingSlip.discrepancy) || 0) * (productMap.get(printingSlip.item_sn)?.item_cost || 0)),
        };
        return (
          <div id="printable-cycle-count-slip" className="hidden print:block bg-white p-8 text-slate-900 font-mono text-xs">
            <div className="text-center pb-4 border-b border-dashed border-slate-400">
              <h1 className="text-base font-bold uppercase">{receiptSettings.business_name || 'SMARTSALES'}</h1>
              <p className="text-[10px]">{receiptSettings.tagline}</p>
              <p className="text-[10px]">{receiptSettings.address_line1}</p>
              <p className="text-[10px]">Tel: {receiptSettings.phone_numbers}</p>
              <h2 className="text-sm font-black mt-2 uppercase tracking-wider">STOCK RECONCILIATION SLIP</h2>
            </div>

            <div className="py-3 border-b border-dashed border-slate-400 space-y-1">
              <div className="flex justify-between">
                <span>Count Reference:</span>
                <span className="font-bold">{enrichedSlip.count_id}</span>
              </div>
              <div className="flex justify-between">
                <span>Date &amp; Time:</span>
                <span>{enrichedSlip.date_time}</span>
              </div>
              <div className="flex justify-between">
                <span>Auditing Inspector:</span>
                <span>{enrichedSlip.staff_name} ({enrichedSlip.role || 'Supervisor'})</span>
              </div>
            </div>

            <div className="py-3 border-b border-dashed border-slate-400 space-y-1.5">
              <div className="flex justify-between">
                <span className="font-bold">Item:</span>
                <span className="font-bold">{enrichedSlip.item_name} ({enrichedSlip.item_sn})</span>
              </div>
              <div className="flex justify-between">
                <span>Pre-Audit System Qty:</span>
                <span>{enrichedSlip.system_qty} {enrichedSlip.unit}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span>Physical Count:</span>
                <span>{enrichedSlip.counted_qty} {enrichedSlip.unit}</span>
              </div>
              <div className="flex justify-between font-black">
                <span>Discrepancy / Variance:</span>
                <span>
                  {(Number(enrichedSlip.discrepancy) || 0) > 0 ? `+${enrichedSlip.discrepancy}` : enrichedSlip.discrepancy}{' '}
                  {enrichedSlip.unit} (Mag: {Math.abs(Number(enrichedSlip.discrepancy) || 0)})
                </span>
              </div>
              <div className="flex justify-between">
                <span>Unit Cost:</span>
                <span>{getCurrencySymbol()}{(Number(enrichedSlip.unit_cost) || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between font-black">
                <span>Variance Cost Impact:</span>
                <span>
                  {(Number(enrichedSlip.variance_cost) || 0) >= 0
                    ? `+${getCurrencySymbol()}${Math.round(Number(enrichedSlip.variance_cost) || 0).toLocaleString()}`
                    : `-${getCurrencySymbol()}${Math.round(Math.abs(Number(enrichedSlip.variance_cost) || 0)).toLocaleString()}`}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Database Stock Reconciled:</span>
                <span>{enrichedSlip.adjusted ? 'YES (Committed to SQLite)' : 'NO (Audited Only)'}</span>
              </div>
            </div>

            <div className="py-3 border-b border-dashed border-slate-400">
              <span className="block font-bold">Reason / Notes:</span>
              <p className="text-[11px] text-slate-700 mt-0.5">{enrichedSlip.reason}</p>
            </div>

            <div className="pt-6 space-y-4 text-center">
              <div className="flex justify-between pt-6 text-[10px]">
                <div className="border-t border-slate-400 w-36 pt-1">Auditor Signature</div>
                <div className="border-t border-slate-400 w-36 pt-1">Manager Signature</div>
              </div>
              <p className="text-[9px] text-slate-500">Official Physical Inventory Audit Document — Committed to SQLite WAL Ledger</p>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
