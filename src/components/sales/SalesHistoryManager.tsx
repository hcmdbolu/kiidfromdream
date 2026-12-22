/**
 * SalesHistoryManager.tsx
 * Multi-tab Sales Transactions, Customer Refunds, and Voided Orders audit view
 * for SmartSales POS. Uses SQLite-backed server pagination (`/api/sales`) with
 * instant in-memory fallback, debounced search, O(1) customer/staff lookup maps,
 * cross-format date filtering, legacy data migration triggers, receipt reprinting,
 * refund voucher printing, and voided checkout inspection modals.
 */
import React, { useState, useMemo, useEffect } from 'react';
import { usePos } from '../../context/PosContext';
import { SaleTransaction, RefundRecord, VoidedOrderRecord } from '../../types';
import { getCurrencySymbol } from '../../utils/currency';
import { RefundVoucherModal } from '../refund/RefundVoucherModal';
import { 
  Search, 
  RotateCcw, 
  Receipt, 
  Calendar, 
  Clock, 
  Download, 
  Filter, 
  Eye, 
  CheckCircle, 
  AlertCircle,
  Database,
  RefreshCw,
  Wifi,
  Trash2,
  ShieldCheck,
  Ban,
  X,
  Package,
  Printer
} from 'lucide-react';

/** Callbacks provided by the parent view to open receipt reprints and refund workflows. */
interface SalesHistoryManagerProps {
  onViewReceipt: (tx: SaleTransaction) => void;
  onOpenRefundForTx: (tx: SaleTransaction) => void;
}

/**
 * Full-page transaction history workspace featuring three filterable tabs
 * (Sales Log, Refunds & Returns, Voided Orders) plus live cloud sync indicators.
 */
export const SalesHistoryManager: React.FC<SalesHistoryManagerProps> = ({
  onViewReceipt,
  onOpenRefundForTx,
}) => {
  // Pull sales/refund/void ledgers, directory records, sync status, and migration trigger from context
  const { 
    sales, 
    refunds, 
    voidedOrders,
    customers, 
    employees, 
    activeStaff,
    posTerminals,
    syncStatus, 
    lastSyncTime, 
    serverVersion, 
    forceSync,
    openMigrationModal
  } = usePos();

  // Only Managers and Admins can initiate refunds from the sales ledger
  const canRefund = activeStaff.role === 'Manager' || activeStaff.role === 'Admin';

  // Active tab, filter criteria, and detail/voucher modal selection states
  const [activeTab, setActiveTab] = useState<'sales' | 'refunds' | 'voided'>('sales');
  const [search, setSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<string>('All');
  const [terminalFilter, setTerminalFilter] = useState<string>('All');
  const [dateFilter, setDateFilter] = useState<string>('All');
  const [originFilter, setOriginFilter] = useState<'All' | 'Live' | 'Imported'>('All');
  const [voidReasonFilter, setVoidReasonFilter] = useState<string>('All');
  const [selectedVoidRecord, setSelectedVoidRecord] = useState<VoidedOrderRecord | null>(null);
  const [selectedRefundVoucher, setSelectedRefundVoucher] = useState<RefundRecord | null>(null);

  // Debounced search query, per-tab pagination indices, and server-paginated SQLite cache
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number | 'All'>(50);
  const [refundsPage, setRefundsPage] = useState<number>(1);
  const [voidsPage, setVoidsPage] = useState<number>(1);
  const [serverPageData, setServerPageData] = useState<{
    sales: SaleTransaction[];
    total: number;
    totalPages: number;
    page: number;
  } | null>(null);
  const [isLoadingPage, setIsLoadingPage] = useState(false);

  // Debounce search typing by 220ms so large ledgers never stall per keystroke
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 220);
    return () => clearTimeout(t);
  }, [search]);

  // Reset pagination back to page 1 across all tabs whenever filter criteria change
  useEffect(() => {
    setCurrentPage(1);
    setRefundsPage(1);
    setVoidsPage(1);
  }, [debouncedSearch, paymentFilter, terminalFilter, dateFilter, originFilter, voidReasonFilter]);

  // Precomputed O(1) lookup maps to eliminate O(N*M) linear scans per rendered row
  const customerMap = useMemo(() => {
    const map = new Map<string, typeof customers[number]>();
    customers.forEach(c => map.set(c.customer_id, c));
    return map;
  }, [customers]);

  const staffMap = useMemo(() => {
    const map = new Map<string, typeof employees[number]>();
    employees.forEach(e => map.set(e.staff_id, e));
    return map;
  }, [employees]);

  // Format a Date object into a local calendar YYYY-MM-DD key
  const getLocalDateString = (d: Date = new Date()): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  // Normalize ISO, slash-formatted (DD/MM/YYYY or MM/DD/YYYY), or locale date strings into YYYY-MM-DD
  const extractDateKey = (dateTimeStr?: string | null, preferDayFirst = false): string => {
    if (!dateTimeStr || typeof dateTimeStr !== 'string') return '';
    const trimmed = dateTimeStr.trim();
    if (!trimmed) return '';

    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    }

    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (slashMatch) {
      const part1 = parseInt(slashMatch[1], 10);
      const part2 = parseInt(slashMatch[2], 10);
      const y = slashMatch[3];
      if (part1 > 12) {
        return `${y}-${String(part2).padStart(2, '0')}-${String(part1).padStart(2, '0')}`;
      }
      if (part2 > 12) {
        return `${y}-${String(part1).padStart(2, '0')}-${String(part2).padStart(2, '0')}`;
      }
      if (preferDayFirst) {
        return `${y}-${String(part2).padStart(2, '0')}-${String(part1).padStart(2, '0')}`;
      }
      return `${y}-${String(part1).padStart(2, '0')}-${String(part2).padStart(2, '0')}`;
    }

    try {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
      }
    } catch {}

    return trimmed.split(/[\s,T]+/)[0] || '';
  };

  // Convert preset date filter options ('today', 'yesterday', 'week', 'month') into inclusive YYYY-MM-DD bounds
  const getDateRangeBounds = (filter: string): { startDate: string; endDate: string } | null => {
    if (!filter || filter === 'All') return null;
    const now = new Date();
    const todayKey = getLocalDateString(now);

    if (filter === 'today') {
      return { startDate: todayKey, endDate: todayKey };
    }
    if (filter === 'yesterday') {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const yKey = getLocalDateString(y);
      return { startDate: yKey, endDate: yKey };
    }
    if (filter === 'week') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      return { startDate: getLocalDateString(start), endDate: todayKey };
    }
    if (filter === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return { startDate: getLocalDateString(start), endDate: todayKey };
    }
    return null;
  };

  // Check whether a record timestamp falls inside the active inclusive YYYY-MM-DD date bounds
  const matchesDateRange = (
    dateTimeStr: string | null | undefined,
    range: { startDate: string; endDate: string } | null,
    preferDayFirst = false
  ): boolean => {
    if (!range) return true;
    const key = extractDateKey(dateTimeStr, preferDayFirst);
    if (!key) return false;
    return key >= range.startDate && key <= range.endDate;
  };

  // Fast SQLite-backed paginated sales query (avoids client-side scans on 10,000+ sales)
  useEffect(() => {
    if (activeTab !== 'sales' || pageSize === 'All') {
      setServerPageData(null);
      return;
    }

    const controller = new AbortController();
    const params = new URLSearchParams();
    params.set('page', String(currentPage));
    params.set('limit', String(pageSize));
    if (paymentFilter !== 'All') params.set('paymentMethod', paymentFilter);
    if (terminalFilter !== 'All') params.set('terminalId', terminalFilter);
    if (originFilter !== 'All') params.set('origin', originFilter);
    if (debouncedSearch) params.set('search', debouncedSearch);

    const dateBounds = getDateRangeBounds(dateFilter);
    if (dateBounds) {
      params.set('startDate', dateBounds.startDate);
      params.set('endDate', dateBounds.endDate);
    }

    // Clear stale server cache immediately when querying a new filter so local filteredSales mirrors accurately while loading
    setServerPageData(null);
    setIsLoadingPage(true);
    fetch(`/api/sales?${params.toString()}`, { signal: controller.signal })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (data && data.success && Array.isArray(data.sales)) {
          setServerPageData({
            sales: data.sales,
            total: Number(data.total) || data.sales.length,
            totalPages: Math.max(1, Number(data.totalPages) || 1),
            page: Math.max(1, Number(data.page) || currentPage),
          });
        }
      })
      .catch(() => {
        // Fallback smoothly to in-memory filteredSales if offline or aborted
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoadingPage(false);
      });

    return () => controller.abort();
  }, [activeTab, currentPage, pageSize, paymentFilter, terminalFilter, originFilter, debouncedSearch, dateFilter, serverVersion, sales.length]);

  // Filter sales locally (instant fallback while SQLite page loads or when 'All' is selected)
  const filteredSales = useMemo(() => {
    if (activeTab !== 'sales') return [];
    const q = debouncedSearch.toLowerCase();
    const dateRange = getDateRangeBounds(dateFilter);

    return sales.filter(tx => {
      if (originFilter === 'Live' && tx.is_historical_import) return false;
      if (originFilter === 'Imported' && !tx.is_historical_import) return false;

      if (dateRange && !matchesDateRange(tx.date_time || (tx as any).timestamp, dateRange, false)) {
        return false;
      }

      if (terminalFilter !== 'All') {
        const matchTerminal = tx.pos_terminal_id === terminalFilter || Boolean(tx.payment_splits?.some(s => s.pos_terminal_id === terminalFilter));
        if (!matchTerminal) return false;
      }

      if (paymentFilter !== 'All') {
        let matchPayment = true;
        if (paymentFilter === 'Split Payment') {
          matchPayment = tx.payment_method === 'Split Payment' || Boolean(tx.payment_splits && tx.payment_splits.length > 0);
        } else if (paymentFilter === 'Cash') {
          matchPayment = tx.payment_method === 'Cash' || Boolean(tx.payment_splits && tx.payment_splits.some(s => s.method === 'Cash'));
        } else if (paymentFilter === 'Bank Transfer') {
          matchPayment = tx.payment_method === 'Bank Transfer' || Boolean(tx.payment_splits && tx.payment_splits.some(s => s.method === 'Bank Transfer'));
        } else if (paymentFilter === 'POS') {
          matchPayment = tx.payment_method === 'POS' || tx.payment_method === 'Debit/Credit Card' || Boolean(tx.payment_splits && tx.payment_splits.some(s => s.method === 'POS' || s.method === 'Debit/Credit Card'));
        } else if (paymentFilter === 'Credit / Pay Later') {
          matchPayment = tx.payment_method === 'Credit / Pay Later';
        } else {
          matchPayment = tx.payment_method === paymentFilter;
        }
        if (!matchPayment) return false;
      }

      if (!q) return true;

      const custName = customerMap.get(tx.customer_id)?.full_name?.toLowerCase() || '';
      return (
        tx.transaction_id.toLowerCase().includes(q) ||
        tx.customer_id.toLowerCase().includes(q) ||
        custName.includes(q) ||
        Boolean(tx.item_name && tx.item_name.toLowerCase().includes(q)) ||
        Boolean(tx.items && tx.items.some(it => (it.item_name || '').toLowerCase().includes(q))) ||
        Boolean(tx.pos_terminal_name && tx.pos_terminal_name.toLowerCase().includes(q)) ||
        Boolean(tx.bank_name && tx.bank_name.toLowerCase().includes(q)) ||
        Boolean(tx.payment_reference && tx.payment_reference.toLowerCase().includes(q))
      );
    });
  }, [activeTab, sales, debouncedSearch, paymentFilter, terminalFilter, dateFilter, originFilter, customerMap]);

  // Reconcile server-paginated SQLite results vs local in-memory pagination slice
  const useServerSales = Boolean(serverPageData && pageSize !== 'All' && activeTab === 'sales');
  const totalSalesCount = useServerSales ? serverPageData!.total : filteredSales.length;

  const totalPages = useMemo(() => {
    if (useServerSales) return serverPageData!.totalPages;
    if (pageSize === 'All' || filteredSales.length === 0) return 1;
    return Math.max(1, Math.ceil(filteredSales.length / pageSize));
  }, [useServerSales, serverPageData, filteredSales.length, pageSize]);

  const safeCurrentPage = Math.min(currentPage, totalPages);

  const paginatedSales = useMemo(() => {
    if (useServerSales) return serverPageData!.sales;
    if (pageSize === 'All') return filteredSales;
    const startIdx = (safeCurrentPage - 1) * pageSize;
    return filteredSales.slice(startIdx, startIdx + pageSize);
  }, [useServerSales, serverPageData, filteredSales, safeCurrentPage, pageSize]);

  // Filtered & paginated Refunds (O(1) customer lookup + date filter + memoized slice)
  const filteredRefunds = useMemo(() => {
    if (activeTab !== 'refunds') return [];
    const q = debouncedSearch.toLowerCase();
    const dateRange = getDateRangeBounds(dateFilter);
    return refunds.filter(ref => {
      if (dateRange && !matchesDateRange(ref.date_time || (ref as any).timestamp, dateRange, false)) {
        return false;
      }
      if (!q) return true;
      const custName = customerMap.get(ref.customer_id)?.full_name?.toLowerCase() || '';
      return (
        (ref.refund_id || '').toLowerCase().includes(q) ||
        (ref.original_transaction_id || '').toLowerCase().includes(q) ||
        (ref.customer_id || '').toLowerCase().includes(q) ||
        custName.includes(q) ||
        (ref.item_name || '').toLowerCase().includes(q) ||
        (ref.reason || '').toLowerCase().includes(q)
      );
    });
  }, [activeTab, refunds, debouncedSearch, dateFilter, customerMap]);

  // Compute total pages and active slice for the Refunds tab
  const refundsTotalPages = useMemo(() => {
    if (pageSize === 'All' || filteredRefunds.length === 0) return 1;
    return Math.max(1, Math.ceil(filteredRefunds.length / pageSize));
  }, [filteredRefunds.length, pageSize]);

  const safeRefundsPage = Math.min(refundsPage, refundsTotalPages);

  const paginatedRefunds = useMemo(() => {
    if (pageSize === 'All') return filteredRefunds;
    const startIdx = (safeRefundsPage - 1) * pageSize;
    return filteredRefunds.slice(startIdx, startIdx + pageSize);
  }, [filteredRefunds, safeRefundsPage, pageSize]);

  // Filtered & paginated Voided Orders (date range + keyword + cancellation reason filter)
  const filteredVoidedOrders = useMemo(() => {
    if (activeTab !== 'voided') return [];
    const s = debouncedSearch.toLowerCase();
    const dateRange = getDateRangeBounds(dateFilter);
    return voidedOrders.filter(v => {
      if (dateRange && !matchesDateRange(v.date_time || (v as any).voided_at || (v as any).timestamp, dateRange, true)) {
        return false;
      }
      const matchesSearch = !s ||
        (v.void_id || '').toLowerCase().includes(s) ||
        (v.order_label || '').toLowerCase().includes(s) ||
        (v.customer_name || '').toLowerCase().includes(s) ||
        (v.void_reason || '').toLowerCase().includes(s) ||
        (v.items || []).some(i => (i.item_name || '').toLowerCase().includes(s));

      let matchesReason = true;
      if (voidReasonFilter !== 'All') {
        matchesReason = (v.void_reason || '').toLowerCase().includes(voidReasonFilter.toLowerCase());
      }
      return matchesSearch && matchesReason;
    });
  }, [activeTab, voidedOrders, debouncedSearch, dateFilter, voidReasonFilter]);

  // Compute total pages and active slice for the Voided Orders tab
  const voidsTotalPages = useMemo(() => {
    if (pageSize === 'All' || filteredVoidedOrders.length === 0) return 1;
    return Math.max(1, Math.ceil(filteredVoidedOrders.length / pageSize));
  }, [filteredVoidedOrders.length, pageSize]);

  const safeVoidsPage = Math.min(voidsPage, voidsTotalPages);

  const paginatedVoidedOrders = useMemo(() => {
    if (pageSize === 'All') return filteredVoidedOrders;
    const startIdx = (safeVoidsPage - 1) * pageSize;
    return filteredVoidedOrders.slice(startIdx, startIdx + pageSize);
  }, [filteredVoidedOrders, safeVoidsPage, pageSize]);

  return (
    <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 py-6 space-y-6">
      
      {/* Top Title */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-slate-900 flex items-center flex-wrap gap-2.5">
            <span>Sales Transactions & Audit Log</span>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-mono font-bold">
              {sales.length.toLocaleString()} Transactions
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Complete immutable ledger of all counter sales, payment modes, manager discount authorizations, and customer returns.
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-3 shrink-0">
          <div className="flex items-center gap-1.5 bg-slate-100 p-1.5 rounded-xl text-xs font-semibold">
            <button
              type="button"
              onClick={() => setActiveTab('sales')}
              className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
                activeTab === 'sales'
                  ? 'bg-white text-slate-900 font-bold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sales Log ({sales.length.toLocaleString()})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('refunds')}
              className={`px-3.5 py-1.5 rounded-lg transition-all cursor-pointer ${
                activeTab === 'refunds'
                  ? 'bg-white text-rose-700 font-bold shadow-xs'
                  : 'text-slate-600 hover:text-rose-700'
              }`}
            >
              Refunds & Returns ({refunds.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('voided')}
              className={`px-3.5 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'voided'
                  ? 'bg-white text-rose-700 shadow-xs font-bold'
                  : 'text-slate-600 hover:text-rose-700'
              }`}
            >
              <span>Voided Orders</span>
              {voidedOrders.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-mono font-bold">
                  {voidedOrders.length}
                </span>
              )}
            </button>
          </div>

          {['Manager', 'Admin', 'Super Admin'].includes(activeStaff.role) && (
            <>
              <div className="hidden sm:block h-6 w-px bg-slate-200" />
              <button
                type="button"
                onClick={openMigrationModal}
                className="h-9 inline-flex items-center gap-2 px-3.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-xl text-xs font-semibold shadow-xs transition-all cursor-pointer"
                title="Import Legacy / Third-Party Sales Data into SQLite"
              >
                <Database className="w-4 h-4 text-indigo-600" />
                <span>Import Legacy Sales</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Central Database Live Multi-System Sync Status Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="text-xs font-bold text-slate-100">Centralized Cloud Sales Ledger</span>
              <span className="flex items-center space-x-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-950/60 text-emerald-300 border border-emerald-700/50">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                <span>{syncStatus === 'synced' ? 'Multi-Terminal Live' : syncStatus === 'syncing' ? 'Syncing...' : 'Local Cache'}</span>
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Admins & Supervisors have full visibility of all sales submitted across every cashier terminal and published system.
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 self-end sm:self-center text-xs">
          <span className="text-[10px] text-slate-400 font-mono hidden md:inline">
            Version {serverVersion} • Last Sync: {lastSyncTime}
          </span>
          <button
            onClick={() => forceSync()}
            className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium transition-colors"
            title="Force immediate refresh of all transactions from central database"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
            <span>Sync Live Sales</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 text-xs">
          
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search TXN, item..."
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800"
            />
          </div>

          <div>
            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="All">All Payment Modes</option>
              <option value="Cash">Cash Payments</option>
              <option value="Bank Transfer">Bank Transfers</option>
              <option value="POS">POS Terminal Card</option>
              <option value="Credit / Pay Later">Credit / Pay Later (Debt)</option>
              <option value="Split Payment">Split Payments</option>
            </select>
          </div>

          <div>
            <select
              value={terminalFilter}
              onChange={(e) => setTerminalFilter(e.target.value)}
              className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="All">All POS Terminals / Banks</option>
              {posTerminals.map(term => (
                <option key={term.id} value={term.id}>
                  {term.name} ({term.provider})
                </option>
              ))}
            </select>
          </div>

          <div>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 font-medium"
            >
              <option value="All">All Dates</option>
              <option value="today">Today Only ({new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })})</option>
              <option value="yesterday">Yesterday</option>
              <option value="week">Last 7 Days</option>
              <option value="month">This Month ({new Date().toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })})</option>
            </select>
          </div>

          <div>
            <select
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as any)}
              className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 font-medium"
            >
              <option value="All">All Sources (Live & Migrated)</option>
              <option value="Live">Live POS Counter Sales</option>
              <option value="Imported">Migrated Archives Only</option>
            </select>
          </div>

        </div>
      </div>

      {/* View 1: Sales Transactions Table */}
      {activeTab === 'sales' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider font-semibold border-b border-slate-200 text-[10px]">
                <tr>
                  <th className="py-3 px-4">Txn ID & Date</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Cashier</th>
                  <th className="py-3 px-4">Items Summary</th>
                  <th className="py-3 px-4">Subtotal</th>
                  <th className="py-3 px-4">Discount</th>
                  <th className="py-3 px-4">Net Total</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Payment</th>
                  <th className="py-3 px-4">Discount Auth</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {paginatedSales.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-12 text-center text-slate-400">
                      {isLoadingPage ? 'Loading sales page from SQLite...' : 'No sales records found matching filter.'}
                    </td>
                  </tr>
                ) : (
                  paginatedSales.map(tx => {
                    const customer = customerMap.get(tx.customer_id);
                    const staff = staffMap.get(tx.staff_id);

                    return (
                      <tr key={tx.transaction_id} className="hover:bg-slate-50 transition-colors">
                        {/* ID & Date */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{tx.transaction_id}</span>
                            {tx.is_historical_import && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200" title={`Historical Migration Batch: ${tx.migration_batch_id || 'Legacy Archive'}`}>
                                📦 Migrated
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono">{tx.date_time}</div>
                        </td>

                        {/* Customer */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-bold text-slate-800">
                            {customer ? customer.full_name : 'Walk-in Customer'}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">{tx.customer_id}</div>
                        </td>

                        {/* Cashier */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="font-medium text-slate-700">
                            {staff ? staff.staff_name : tx.staff_id}
                          </span>
                        </td>

                        {/* Items */}
                        <td className="py-3 px-4">
                          {tx.items && tx.items.length > 0 ? (
                            <div className="space-y-0.5">
                              {tx.items.slice(0, 2).map((item, idx) => (
                                <div key={idx} className="text-[11px] text-slate-600 line-clamp-1">
                                  {item.quantity_sold} {item.unit} × {item.item_name}
                                </div>
                              ))}
                              {tx.items.length > 2 && (
                                <div className="text-[10px] text-slate-400 italic">
                                  +{tx.items.length - 2} more items...
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-600">
                              {tx.quantity_sold} KG × {tx.item_name}
                            </div>
                          )}
                        </td>

                        {/* Subtotal */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono text-slate-600">
                          {getCurrencySymbol()}{tx.total_amount.toLocaleString()}
                        </td>

                        {/* Discount */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {tx.discount_applied > 0 ? (
                            <div>
                              <span className="font-bold text-emerald-600 font-mono">
                                -{getCurrencySymbol()}{tx.discount_applied.toLocaleString()}
                              </span>
                              <div className="text-[9px] text-slate-400">{tx.discount_reason}</div>
                            </div>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        {/* Net Total */}
                        <td className="py-3 px-4 whitespace-nowrap font-bold text-slate-950 font-mono text-sm">
                          <div>{getCurrencySymbol()}{tx.final_amount.toLocaleString()}</div>
                          {tx.status === 'REFUNDED' && (
                            <div className="text-[10px] text-rose-600 font-semibold font-mono">
                              -{getCurrencySymbol()}{tx.final_amount.toLocaleString()} Refunded
                            </div>
                          )}
                          {tx.status === 'PARTIALLY_REFUNDED' && (
                            <div className="text-[10px] text-amber-600 font-semibold font-mono">
                              Partially Refunded
                            </div>
                          )}
                        </td>

                        {/* Status Badge */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {tx.status === 'REFUNDED' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-800 border border-rose-300">
                              Fully Refunded
                            </span>
                          ) : tx.status === 'PARTIALLY_REFUNDED' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                              Partially Refunded
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
                              Completed
                            </span>
                          )}
                        </td>

                        {/* Payment Method */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {tx.payment_splits && tx.payment_splits.length > 0 ? (
                            <div className="space-y-0.5">
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                                Split Payment
                              </span>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {tx.payment_splits.map(s => `${s.method === 'Bank Transfer' ? 'Transfer' : s.method}: ${getCurrencySymbol()}${(s.amount).toLocaleString()}`).join(' + ')}
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                                tx.payment_method === 'Cash' 
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' 
                                  : tx.payment_method === 'Bank Transfer' 
                                  ? 'bg-blue-50 text-blue-800 border border-blue-200' 
                                  : tx.payment_method === 'Credit / Pay Later'
                                  ? 'bg-amber-100 text-amber-900 border border-amber-300 font-bold'
                                  : 'bg-slate-100 text-slate-800 border border-slate-200'
                              }`}>
                                {tx.payment_method}
                              </span>
                              {tx.payment_method === 'Credit / Pay Later' && (
                                <div className="text-[10px] space-y-0.5 mt-0.5">
                                  <div className="text-emerald-700 font-semibold font-mono">
                                    Dep: {getCurrencySymbol()}{(tx.deposit_amount || 0).toLocaleString()}
                                  </div>
                                  <div className="text-rose-700 font-bold font-mono">
                                    Debt: {getCurrencySymbol()}{(tx.balance_due ?? (tx.final_amount - (tx.deposit_amount || 0))).toLocaleString()}
                                  </div>
                                  {tx.payment_due_date && (
                                    <div className="text-[9px] text-slate-500">
                                      Due: {tx.payment_due_date}
                                    </div>
                                  )}
                                </div>
                              )}
                              {tx.pos_terminal_name && (
                                <div className="text-[10px] text-purple-700 font-medium font-mono">
                                  {tx.pos_terminal_name}
                                </div>
                              )}
                              {tx.bank_name && !tx.pos_terminal_name && (
                                <div className="text-[10px] text-blue-700 font-medium font-mono">
                                  {tx.bank_name}
                                </div>
                              )}
                              {tx.payment_reference && tx.payment_reference !== 'CASH-DRAWER' && (
                                <div className="text-[9px] text-slate-400 font-mono">
                                  Ref: {tx.payment_reference}
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Discount Authorization */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {tx.discount_applied > 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              {tx.discount_authorized_by || 'Manager Approved'}
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[11px]">No Discount</span>
                          )}
                        </td>

                        {/* Actions */}
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end space-x-1.5">
                            <button
                              onClick={() => onViewReceipt(tx)}
                              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-semibold flex items-center space-x-1 cursor-pointer"
                              title="View and reprint receipt"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              <span>Receipt</span>
                            </button>

                            {canRefund && (
                              tx.status === 'REFUNDED' ? (
                                <span 
                                  className="px-2.5 py-1 bg-slate-100 text-slate-400 border border-slate-200 rounded text-[11px] font-semibold select-none cursor-not-allowed"
                                  title="This transaction has been fully refunded"
                                >
                                  Refunded
                                </span>
                              ) : (
                                <button
                                  onClick={() => onOpenRefundForTx(tx)}
                                  className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded text-[11px] font-semibold flex items-center space-x-1 cursor-pointer"
                                  title="Process return or item refund (Manager/Admin)"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>{tx.status === 'PARTIALLY_REFUNDED' ? 'Refund More' : 'Refund'}</span>
                                </button>
                              )
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Fast Pagination Control Footer */}
          {totalSalesCount > 0 && (
            <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center space-x-2">
                <span>
                  Showing <strong>{pageSize === 'All' ? 1 : (safeCurrentPage - 1) * pageSize + 1}</strong>–
                  <strong>{pageSize === 'All' ? totalSalesCount : Math.min(safeCurrentPage * pageSize, totalSalesCount)}</strong> of{' '}
                  <strong>{totalSalesCount.toLocaleString()}</strong> transactions
                  {isLoadingPage && <span className="ml-2 text-emerald-600 font-semibold">Refreshing...</span>}
                </span>
                <span className="text-slate-300">|</span>
                <label className="flex items-center space-x-1">
                  <span>Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPageSize(val === 'All' ? 'All' : Number(val));
                      setCurrentPage(1);
                    }}
                    className="px-2 py-1 bg-white border border-slate-300 rounded font-semibold text-slate-800"
                  >
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={250}>250</option>
                    <option value="All">All</option>
                  </select>
                </label>
              </div>

              {pageSize !== 'All' && totalPages > 1 && (
                <div className="flex items-center space-x-1.5">
                  <button
                    type="button"
                    disabled={safeCurrentPage <= 1}
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    ← Prev
                  </button>
                  <span className="px-2 font-mono font-bold text-slate-800">
                    Page {safeCurrentPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeCurrentPage >= totalPages}
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    Next →
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* View 2: Refunds Log */}
      {activeTab === 'refunds' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-rose-50/50 text-slate-600 uppercase tracking-wider font-semibold border-b border-slate-200 text-[10px]">
                <tr>
                  <th className="py-3 px-4">Refund ID</th>
                  <th className="py-3 px-4">Original Txn</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Item(s) Returned</th>
                  <th className="py-3 px-4">Qty Restored</th>
                  <th className="py-3 px-4">Amount Refunded</th>
                  <th className="py-3 px-4">Deduction Target</th>
                  <th className="py-3 px-4">Reason</th>
                  <th className="py-3 px-4">Authorized By</th>
                  <th className="py-3 px-4 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {paginatedRefunds.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-12 text-center text-slate-400">
                      No customer refunds recorded matching filter.
                    </td>
                  </tr>
                ) : (
                  paginatedRefunds.map(ref => {
                    const staff = staffMap.get(ref.staff_id);
                    const authorizer = ref.authorized_by ? staffMap.get(ref.authorized_by) : null;
                    return (
                      <tr key={ref.refund_id} className="hover:bg-rose-50/20 transition-colors">
                        <td className="py-3 px-4 font-mono font-bold text-rose-700">
                          <div>{ref.refund_id}</div>
                          {ref.is_full_refund && (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[9px] font-bold uppercase rounded bg-rose-100 text-rose-800 border border-rose-200">
                              Full Return
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-slate-800">
                          {ref.original_transaction_id}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {ref.date_time}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-800">
                          {customerMap.get(ref.customer_id)?.full_name || ref.customer_id}
                        </td>
                        <td className="py-3 px-4">
                          {ref.items && ref.items.length > 0 ? (
                            <div className="space-y-0.5">
                              {ref.items.map((it, idx) => (
                                <div key={idx} className="text-[11px] text-slate-800">
                                  <span className="font-bold">{it.quantity_refunded} {it.unit || 'KG'}</span> × {it.item_name}
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div>
                              <span className="font-bold text-slate-900">{ref.item_name}</span>
                              <span className="font-mono text-[10px] text-slate-400 block">{ref.item_sn}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-bold text-emerald-700 whitespace-nowrap">
                          +{ref.quantity_refunded} KG Restored
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-rose-700 whitespace-nowrap text-sm">
                          -{getCurrencySymbol()}{ref.refund_amount.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold border ${
                            ref.payment_method === 'Cash'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : ref.pos_terminal_name
                              ? 'bg-purple-50 text-purple-800 border-purple-200'
                              : 'bg-blue-50 text-blue-800 border-blue-200'
                          }`}>
                            {ref.payment_method === 'Cash'
                              ? 'Cash Drawer Float'
                              : ref.pos_terminal_name || ref.bank_name || ref.payment_method || 'Settlement Account'
                            }
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">
                            {ref.reason}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                          {authorizer ? authorizer.staff_name : staff ? staff.staff_name : ref.staff_id}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setSelectedRefundVoucher(ref)}
                            className="px-2.5 py-1 text-xs font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg transition-colors flex items-center space-x-1 mx-auto"
                            title="Print Official Refund Slip / Voucher"
                          >
                            <Printer className="w-3 h-3" />
                            <span>Voucher</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {/* Refunds Pagination Footer */}
          {filteredRefunds.length > 0 && pageSize !== 'All' && refundsTotalPages > 1 && (
            <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing <strong>{(safeRefundsPage - 1) * pageSize + 1}</strong>–
                <strong>{Math.min(safeRefundsPage * pageSize, filteredRefunds.length)}</strong> of{' '}
                <strong>{filteredRefunds.length.toLocaleString()}</strong> refunds
              </span>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  disabled={safeRefundsPage <= 1}
                  onClick={() => setRefundsPage(p => Math.max(1, p - 1))}
                  className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  ← Prev
                </button>
                <span className="px-2 font-mono font-bold text-slate-800">
                  Page {safeRefundsPage} of {refundsTotalPages}
                </span>
                <button
                  type="button"
                  disabled={safeRefundsPage >= refundsTotalPages}
                  onClick={() => setRefundsPage(p => Math.min(refundsTotalPages, p + 1))}
                  className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  Next →
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* View 3: Canceled & Voided Orders Log */}
      {activeTab === 'voided' && (
        <div className="space-y-4">
          {/* Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                {dateFilter !== 'All' ? 'Voided Orders (Filtered)' : 'Total Voided Orders'}
              </span>
              <div className="text-xl font-bold font-mono text-slate-900 mt-1">
                {filteredVoidedOrders.length}
              </div>
              <span className="text-[10px] text-slate-400 mt-0.5 block">Aborted walk-in checkouts</span>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                {dateFilter !== 'All' ? 'Aborted Value (Filtered)' : 'Total Aborted Value'}
              </span>
              <div className="text-xl font-bold font-mono text-rose-600 mt-1">
                {getCurrencySymbol()}{filteredVoidedOrders.reduce((sum, v) => sum + v.total_amount, 0).toLocaleString()}
              </div>
              <span className="text-[10px] text-slate-400 mt-0.5 block">Excluded from gross revenue</span>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                Inventory Stock Protection
              </span>
              <div className="text-xl font-bold text-emerald-600 mt-1 flex items-center space-x-1.5">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <span>100% Intact</span>
              </div>
              <span className="text-[10px] text-slate-400 mt-0.5 block">Zero discrepancies caused</span>
            </div>

            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                Top Abort Reason
              </span>
              <div className="text-sm font-bold text-slate-800 mt-1 truncate">
                {filteredVoidedOrders.length > 0 ? filteredVoidedOrders[0].void_reason : 'None'}
              </div>
              <span className="text-[10px] text-slate-400 mt-0.5 block">Logged in audit ledger</span>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="relative flex-1 w-full">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search voided orders by Void ID, Order label, customer, or items..."
                className="w-full pl-9 pr-4 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-rose-500 text-slate-800"
              />
            </div>

            <div className="flex items-center space-x-2 w-full sm:w-auto">
              <span className="text-xs text-slate-500 whitespace-nowrap">Filter Reason:</span>
              <select
                value={voidReasonFilter}
                onChange={(e) => setVoidReasonFilter(e.target.value)}
                className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 focus:outline-none"
              >
                <option value="All">All Reasons</option>
                <option value="walked away">Customer walked away</option>
                <option value="declined">Payment declined</option>
                <option value="timed out">Bank transfer timed out</option>
                <option value="mistake">Cashier mistake / wrong item</option>
                <option value="dispute">Pricing dispute</option>
              </select>
            </div>
          </div>

          {/* Voided Orders Table */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-rose-50/60 text-slate-700 uppercase tracking-wider font-semibold border-b border-slate-200 text-[10px]">
                  <tr>
                    <th className="py-3 px-4">Void ID</th>
                    <th className="py-3 px-4">Order Label</th>
                    <th className="py-3 px-4">Date & Time</th>
                    <th className="py-3 px-4">Cashier / Staff</th>
                    <th className="py-3 px-4">Customer</th>
                    <th className="py-3 px-4">Items Breakdown</th>
                    <th className="py-3 px-4">Aborted Amount</th>
                    <th className="py-3 px-4">Cancellation Reason</th>
                    <th className="py-3 px-4 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {paginatedVoidedOrders.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        No canceled or voided orders matching filter.
                      </td>
                    </tr>
                  ) : (
                    paginatedVoidedOrders.map(v => (
                        <tr key={v.void_id} className="hover:bg-rose-50/20 transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-rose-700">
                            {v.void_id}
                          </td>
                          <td className="py-3 px-4 font-bold text-slate-900">
                            {v.order_label}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">
                            {v.date_time}
                          </td>
                          <td className="py-3 px-4">
                            <span className="font-semibold text-slate-800">{v.voided_by_staff_name}</span>
                            <span className="text-[10px] text-slate-400 block">{v.voided_by_role}</span>
                          </td>
                          <td className="py-3 px-4 text-slate-700 font-medium">
                            {v.customer_name}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap gap-1 max-w-xs">
                              {v.items.length === 0 ? (
                                <span className="text-slate-400 italic">Empty Basket</span>
                              ) : (
                                v.items.slice(0, 2).map((item, idx) => (
                                  <span key={idx} className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded text-[10px]">
                                    {item.quantity_sold}{item.unit} {item.item_name}
                                  </span>
                                ))
                              )}
                              {v.items.length > 2 && (
                                <span className="text-[10px] text-slate-400">+{v.items.length - 2} more</span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-rose-600">
                            {getCurrencySymbol()}{v.total_amount.toLocaleString()}
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-medium inline-block">
                              {v.void_reason}
                            </span>
                            {v.void_notes && (
                              <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1 italic">
                                "{v.void_notes}"
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <button
                              type="button"
                              onClick={() => setSelectedVoidRecord(v)}
                              className="px-2.5 py-1 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors flex items-center space-x-1 mx-auto"
                            >
                              <Eye className="w-3 h-3 text-slate-500" />
                              <span>Details</span>
                            </button>
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </div>
            {/* Voided Orders Pagination Footer */}
            {filteredVoidedOrders.length > 0 && pageSize !== 'All' && voidsTotalPages > 1 && (
              <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Showing <strong>{(safeVoidsPage - 1) * pageSize + 1}</strong>–
                  <strong>{Math.min(safeVoidsPage * pageSize, filteredVoidedOrders.length)}</strong> of{' '}
                  <strong>{filteredVoidedOrders.length.toLocaleString()}</strong> voided orders
                </span>
                <div className="flex items-center space-x-1.5">
                  <button
                    type="button"
                    disabled={safeVoidsPage <= 1}
                    onClick={() => setVoidsPage(p => Math.max(1, p - 1))}
                    className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    ← Prev
                  </button>
                  <span className="px-2 font-mono font-bold text-slate-800">
                    Page {safeVoidsPage} of {voidsTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeVoidsPage >= voidsTotalPages}
                    onClick={() => setVoidsPage(p => Math.min(voidsTotalPages, p + 1))}
                    className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    Next →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Void Details Modal */}
      {selectedVoidRecord && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full border border-slate-200 overflow-hidden animate-fadeIn">
            <div className="bg-rose-600 px-6 py-4 text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <Trash2 className="w-5 h-5 text-white" />
                <div>
                  <h3 className="font-bold text-base">Voided Order Audit Record</h3>
                  <span className="text-xs text-rose-100 font-mono">{selectedVoidRecord.void_id}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedVoidRecord(null)}
                className="text-white/80 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Order Label</span>
                  <span className="font-bold text-slate-900">{selectedVoidRecord.order_label}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Date & Time</span>
                  <span className="font-mono text-slate-700">{selectedVoidRecord.date_time}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Cashier Operator</span>
                  <span className="font-semibold text-slate-800">{selectedVoidRecord.voided_by_staff_name} ({selectedVoidRecord.voided_by_role})</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block uppercase">Customer</span>
                  <span className="font-semibold text-slate-800">{selectedVoidRecord.customer_name}</span>
                </div>
              </div>

              {/* Reason */}
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl space-y-1">
                <span className="text-[10px] font-bold text-rose-800 uppercase tracking-wider block">
                  Cancellation Reason
                </span>
                <p className="font-semibold text-rose-900">{selectedVoidRecord.void_reason}</p>
                {selectedVoidRecord.void_notes && (
                  <p className="text-[11px] text-rose-700 italic mt-1">
                    Notes: {selectedVoidRecord.void_notes}
                  </p>
                )}
              </div>

              {/* Items List */}
              <div className="space-y-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Aborted Basket Items ({selectedVoidRecord.items.length})
                </span>
                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl p-2 bg-slate-50/50">
                  {selectedVoidRecord.items.map((item, idx) => (
                    <div key={idx} className="py-1.5 flex items-center justify-between text-xs">
                      <div className="flex items-center space-x-2">
                        <Package className="w-3.5 h-3.5 text-emerald-600" />
                        <div>
                          <span className="font-semibold text-slate-800">{item.item_name}</span>
                          <span className="text-[10px] text-slate-400 block">{item.quantity_sold} {item.unit} @ {getCurrencySymbol()}{item.unit_price.toLocaleString()}</span>
                        </div>
                      </div>
                      <span className="font-mono font-bold text-slate-800">{getCurrencySymbol()}{item.total_amount.toLocaleString()}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-2 flex items-center justify-between font-bold text-xs text-slate-900 px-1">
                  <span>Total Potential Amount:</span>
                  <span className="font-mono text-rose-600 text-sm">{getCurrencySymbol()}{selectedVoidRecord.total_amount.toLocaleString()}</span>
                </div>
              </div>

              {/* Inventory status */}
              <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 flex items-center space-x-2 text-[11px]">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>All items were preserved in inventory stock. Discrepancy prevented.</span>
              </div>
            </div>

            <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedVoidRecord(null)}
                className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-semibold hover:bg-slate-800 transition-colors"
              >
                Close Audit Detail
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Official Printable Refund Voucher Modal */}
      {selectedRefundVoucher && (
        <RefundVoucherModal
          refund={selectedRefundVoucher}
          onClose={() => setSelectedRefundVoucher(null)}
        />
      )}

    </div>
  );
};
