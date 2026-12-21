/**
 * CustomerBalanceAuditModal
 *
 * Manager/Admin forensic reconciliation dialog for SmartSales POS customer credit accounts.
 * Compares each customer's stored balance against their reconstructed Unified Financial Ledger,
 * pinpoints balance jumps across settlement receipt chains, and executes PIN-authorized
 * reconciliations (either syncing stored balances to receipts or posting audited adjustments).
 */
import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Customer, CustomerDebtRepayment, Employee, RefundRecord, SaleTransaction } from '../../types';
import {
  analyzeCustomerReconciliation,
  CustomerReconciliationAudit,
  formatLedgerDateTime,
} from '../../utils/customerLedger';
import { PinAuthModal } from '../security/PinAuthModal';

import { getCurrencySymbol } from '../../utils/currency';
/** Props for the CustomerBalanceAuditModal reconciliation workflow. */
interface CustomerBalanceAuditModalProps {
  isOpen: boolean;
  onClose: () => void;
  focusCustomerId?: string | null;
  customers: Customer[];
  sales: SaleTransaction[];
  repayments: CustomerDebtRepayment[];
  refunds: RefundRecord[];
  staffNameMap: Map<string, string>;
  activeStaff: Employee;
  onReconcile: (params: {
    customer_id: string;
    mode: 'SYNC_TO_LEDGER' | 'DEBIT_ADJUSTMENT' | 'CREDIT_ADJUSTMENT';
    target_balance: number;
    adjustment_amount: number;
    ledger_balance_at_time: number;
    reason: string;
    authorized_by?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  onOpenCustomerLedger?: (customer: Customer) => void;
}

/**
 * Displays balance discrepancy diagnostics across all customer accounts and
 * provides PIN-gated resolution actions that write permanent audit entries.
 */
export const CustomerBalanceAuditModal: React.FC<CustomerBalanceAuditModalProps> = ({
  isOpen,
  onClose,
  focusCustomerId,
  customers,
  sales,
  repayments,
  refunds,
  staffNameMap,
  activeStaff,
  onReconcile,
  onOpenCustomerLedger,
}) => {
  // Filter, search, accordion expansion, per-customer verification notes, and status banner state
  const [filterMode, setFilterMode] = useState<'flagged' | 'all'>('flagged');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(focusCustomerId || null);
  const [reasonsByCust, setReasonsByCust] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Pending reconciliation payload held while awaiting Manager/Admin PIN approval
  const [pendingAction, setPendingAction] = useState<{
    audit: CustomerReconciliationAudit;
    mode: 'SYNC_TO_LEDGER' | 'DEBIT_ADJUSTMENT' | 'CREDIT_ADJUSTMENT';
    target_balance: number;
    adjustment_amount: number;
    reason: string;
  } | null>(null);

  // Restrict balance reconciliation controls to senior staff roles
  const canDirectlyReconcile = ['Manager', 'Admin', 'Super Admin'].includes(activeStaff.role);

  // Run reconciliation analysis for every customer; prioritize focused account, then largest variance
  const audits = useMemo(() => {
    return customers
      .map(c => analyzeCustomerReconciliation(c, sales, repayments, refunds, staffNameMap))
      .sort((a, b) => {
        if (focusCustomerId && a.customer.customer_id === focusCustomerId) return -1;
        if (focusCustomerId && b.customer.customer_id === focusCustomerId) return 1;
        if (a.hasDiscrepancy !== b.hasDiscrepancy) return a.hasDiscrepancy ? -1 : 1;
        return Math.abs(b.gap) - Math.abs(a.gap);
      });
  }, [customers, sales, repayments, refunds, staffNameMap, focusCustomerId]);

  // Summary counts and total absolute variance shown in the KPI strip
  const flaggedAudits = useMemo(() => audits.filter(a => a.hasDiscrepancy), [audits]);
  const healthyCount = audits.length - flaggedAudits.length;
  const totalAbsVariance = useMemo(
    () => Math.round(flaggedAudits.reduce((sum, a) => sum + Math.abs(a.gap), 0) * 100) / 100,
    [flaggedAudits]
  );

  // Apply flagged/all tab filter and free-text customer search
  const visibleAudits = useMemo(() => {
    const base = filterMode === 'flagged' ? flaggedAudits : audits;
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      a =>
        a.customer.full_name.toLowerCase().includes(q) ||
        a.customer.customer_id.toLowerCase().includes(q) ||
        (a.customer.phone_number || '').toLowerCase().includes(q)
    );
  }, [filterMode, flaggedAudits, audits, search]);

  // Do not mount modal markup while closed
  if (!isOpen) return null;

  /**
   * Validates the audit verification note, computes the target balance and adjustment mode,
   * and stages the action for Manager/Admin PIN confirmation.
   */
  const initiateReconciliation = (
    audit: CustomerReconciliationAudit,
    actionType: 'sync' | 'adjustment'
  ) => {
    setStatusMessage(null);
    const reasonText = (reasonsByCust[audit.customer.customer_id] || '').trim();
    if (reasonText.length < 5) {
      setStatusMessage({
        type: 'error',
        text: `Please enter a short verification note (at least 5 characters) for ${audit.customer.full_name} before reconciling.`,
      });
      return;
    }

    const absGap = Math.round(Math.abs(audit.gap) * 100) / 100;
    let mode: 'SYNC_TO_LEDGER' | 'DEBIT_ADJUSTMENT' | 'CREDIT_ADJUSTMENT';
    let targetBalance: number;
    let adjustmentAmount: number;

    if (actionType === 'sync') {
      mode = 'SYNC_TO_LEDGER';
      targetBalance = Math.max(0, audit.ledgerBalance);
      adjustmentAmount = absGap;
    } else {
      // Keep stored balance and record an explicit ledger adjustment line for the gap
      targetBalance = Math.max(0, audit.storedBalance);
      adjustmentAmount = absGap;
      mode = audit.gap > 0 ? 'DEBIT_ADJUSTMENT' : 'CREDIT_ADJUSTMENT';
    }

    setPendingAction({
      audit,
      mode,
      target_balance: targetBalance,
      adjustment_amount: adjustmentAmount,
      reason: reasonText,
    });
  };

  /**
   * Commits the staged balance reconciliation once a Manager/Admin PIN is verified,
   * then displays the resulting success or error feedback banner.
   */
  const executeReconciliation = async (authorizer: Employee) => {
    if (!pendingAction) return;
    const { audit, mode, target_balance, adjustment_amount, reason } = pendingAction;
    setPendingAction(null);
    setSubmittingId(audit.customer.customer_id);
    setStatusMessage(null);

    try {
      const res = await onReconcile({
        customer_id: audit.customer.customer_id,
        mode,
        target_balance,
        adjustment_amount,
        ledger_balance_at_time: audit.ledgerBalance,
        reason,
        authorized_by: `${authorizer.staff_name} (${authorizer.role})`,
      });

      if (!res.success) {
        setStatusMessage({
          type: 'error',
          text: res.error || 'Failed to reconcile customer balance.',
        });
      } else {
        setReasonsByCust(prev => ({ ...prev, [audit.customer.customer_id]: '' }));
        setStatusMessage({
          type: 'success',
          text:
            mode === 'SYNC_TO_LEDGER'
              ? `${audit.customer.full_name}'s balance was synced to ${getCurrencySymbol()}${target_balance.toLocaleString()} and logged in the Audit Trail.`
              : `Posted audited adjustment (${getCurrencySymbol()}${adjustment_amount.toLocaleString()}) for ${audit.customer.full_name}. Statement and balance now match at ${getCurrencySymbol()}${target_balance.toLocaleString()}.`,
        });
      }
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-5xl w-full shadow-2xl overflow-hidden border border-slate-200 my-6">
        {/* Top Header */}
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <span>Audit & Reconcile Customer Balances</span>
                {flaggedAudits.length > 0 ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                    {flaggedAudits.length} Flagged
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                    All Accounts Matched
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Compares each customer&apos;s stored balance against their full transaction history and pinpoints exact receipt jumps.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div className="p-5 bg-slate-50 border-b border-slate-200 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <div className="p-3 bg-white rounded-xl border border-slate-200">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">Accounts Scanned</span>
              <span className="text-lg font-black text-slate-900 font-mono">{audits.length}</span>
            </div>
            <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200">
              <span className="text-[10px] uppercase font-bold text-emerald-800 block">Matched & Healthy</span>
              <span className="text-lg font-black text-emerald-700 font-mono">{healthyCount}</span>
            </div>
            <div
              className={`p-3 rounded-xl border ${
                flaggedAudits.length > 0
                  ? 'bg-rose-50 border-rose-200'
                  : 'bg-white border-slate-200'
              }`}
            >
              <span
                className={`text-[10px] uppercase font-bold block ${
                  flaggedAudits.length > 0 ? 'text-rose-800' : 'text-slate-500'
                }`}
              >
                Flagged Discrepancies
              </span>
              <span
                className={`text-lg font-black font-mono ${
                  flaggedAudits.length > 0 ? 'text-rose-700' : 'text-slate-800'
                }`}
              >
                {flaggedAudits.length}
              </span>
            </div>
            <div className="p-3 bg-amber-50 rounded-xl border border-amber-200">
              <span className="text-[10px] uppercase font-bold text-amber-800 block">Total Variance</span>
              <span className="text-lg font-black text-amber-900 font-mono">
                {getCurrencySymbol()}{totalAbsVariance.toLocaleString()}
              </span>
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex bg-white p-1 rounded-xl border border-slate-200 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setFilterMode('flagged')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  filterMode === 'flagged'
                    ? 'bg-slate-900 text-white font-bold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Flagged Only ({flaggedAudits.length})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  filterMode === 'all'
                    ? 'bg-slate-900 text-white font-bold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All Customers ({audits.length})
              </button>
            </div>

            <div className="relative flex-1 sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search customer name, ID, phone..."
                className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>
          </div>

          {/* Reconciliation Status Feedback Banner */}
          {statusMessage && (
            <div
              className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                statusMessage.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {statusMessage.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{statusMessage.text}</span>
            </div>
          )}
        </div>

        {/* Account List Body */}
        <div className="p-5 max-h-[60vh] overflow-y-auto space-y-3">
          {visibleAudits.length === 0 ? (
            <div className="p-10 text-center bg-emerald-50/50 border border-emerald-200 rounded-2xl space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
              <div className="text-sm font-bold text-emerald-900">
                {filterMode === 'flagged'
                  ? 'Every customer account is 100% reconciled!'
                  : 'No customer accounts match your search.'}
              </div>
              <p className="text-xs text-emerald-700">
                {filterMode === 'flagged'
                  ? 'All stored balances match their itemized Unified Financial Ledger with zero discrepancy.'
                  : 'Try clearing the search box to view all customers.'}
              </p>
            </div>
          ) : (
            visibleAudits.map(audit => {
              const cid = audit.customer.customer_id;
              const isExpanded = expandedId === cid || (focusCustomerId === cid && expandedId === null);
              const absGap = Math.abs(audit.gap);
              const reasonVal = reasonsByCust[cid] || '';
              const isBusy = submittingId === cid;

              return (
                <div
                  key={cid}
                  className={`rounded-xl border transition-all overflow-hidden ${
                    audit.hasDiscrepancy
                      ? 'border-amber-300 bg-amber-50/30 shadow-xs'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  {/* Summary Row */}
                  <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center flex-wrap gap-2">
                        <span className="font-bold text-sm text-slate-900">{audit.customer.full_name}</span>
                        <span className="font-mono text-[11px] text-slate-500">{cid}</span>
                        {audit.hasDiscrepancy ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            {audit.gap > 0
                              ? `Stored Balance +${getCurrencySymbol()}${absGap.toLocaleString()} Higher`
                              : `Ledger Balance +${getCurrencySymbol()}${absGap.toLocaleString()} Higher`}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            ✓ Matched
                          </span>
                        )}
                        {audit.legacyCreditReturnsCount > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                            {audit.legacyCreditReturnsCount} Pre-v3.1.1 Return(s) Handled
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono">
                        <span>
                          Stored Balance: <strong className="text-slate-900">{getCurrencySymbol()}{audit.storedBalance.toLocaleString()}</strong>
                        </span>
                        <span>
                          Receipt Ledger: <strong className="text-blue-800">{getCurrencySymbol()}{audit.ledgerBalance.toLocaleString()}</strong>
                        </span>
                        <span>
                          Difference:{' '}
                          <strong className={audit.hasDiscrepancy ? 'text-rose-700' : 'text-emerald-700'}>
                            {audit.gap > 0 ? '+' : ''}{getCurrencySymbol()}{audit.gap.toLocaleString()}
                          </strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center flex-wrap gap-2 shrink-0">
                      {onOpenCustomerLedger && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenCustomerLedger(audit.customer);
                          }}
                          className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" />
                          <span>View Ledger</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : cid)}
                        className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <span>{audit.hasDiscrepancy ? 'Investigate & Fix' : 'Details'}</span>
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Forensic Inspector & Reconciliation Controls */}
                  {isExpanded && (
                    <div className="border-t border-slate-200 bg-white p-4 space-y-4 text-xs">
                      {/* Jump Inspector */}
                      <div className="space-y-2">
                        <div className="font-bold text-slate-800 flex items-center gap-1.5">
                          <AlertTriangle className="w-4 h-4 text-amber-600" />
                          <span>Balance Jump Analysis ({audit.jumps.length} detected across {audit.repaymentChainCount} settlement receipts)</span>
                        </div>

                        {audit.jumps.length === 0 ? (
                          <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-slate-600">
                            {audit.hasDiscrepancy
                              ? `No jump detected inside repayment receipts. The ${audit.gap > 0 ? '+' : ''}${getCurrencySymbol()}${audit.gap.toLocaleString()} gap likely comes from an opening/migrated balance or a balance edit prior to recorded repayments.`
                              : 'All repayment receipt chains (previous balance → remaining balance) match recorded sales cleanly.'}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {audit.jumps.map(j => (
                              <div
                                key={j.id}
                                className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-1.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-bold text-amber-950">
                                    Window: {j.fromDate} → {j.toDate}
                                  </span>
                                  <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-mono font-bold text-[11px]">
                                    Jump: {j.delta > 0 ? '+' : ''}{getCurrencySymbol()}{j.delta.toLocaleString()}
                                  </span>
                                </div>
                                <p className="text-slate-700 leading-relaxed">{j.explanation}</p>
                                {j.suspectReceipt && (
                                  <div className="p-2 bg-white rounded-lg border border-amber-200/80 font-mono text-[11px] text-slate-700 flex flex-wrap gap-x-4 gap-y-1">
                                    <span>
                                      <strong>Receipt:</strong> {j.suspectReceipt.repayment_id}
                                    </span>
                                    <span>
                                      <strong>Amount:</strong> {getCurrencySymbol()}{j.suspectReceipt.amount_paid.toLocaleString()}
                                    </span>
                                    <span>
                                      <strong>Channel:</strong> {j.suspectReceipt.channel_details}
                                    </span>
                                    <span>
                                      <strong>Saved Balance:</strong> {getCurrencySymbol()}{j.suspectReceipt.previous_balance.toLocaleString()} → {getCurrencySymbol()}{j.suspectReceipt.remaining_balance.toLocaleString()}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Previous Adjustments History */}
                      {Array.isArray(audit.customer.balance_adjustments) &&
                        audit.customer.balance_adjustments.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="font-bold text-slate-700 text-[11px] uppercase">
                              Previous Audited Reconciliations
                            </div>
                            <div className="space-y-1">
                              {audit.customer.balance_adjustments.map(adj => (
                                <div
                                  key={adj.adjustment_id}
                                  className="p-2 bg-indigo-50/70 border border-indigo-200 rounded-lg text-[11px] flex flex-wrap justify-between gap-2"
                                >
                                  <div>
                                    <span className="font-mono font-bold text-indigo-900">{adj.adjustment_id}</span>{' '}
                                    <span className="text-slate-600">({formatLedgerDateTime(adj.date_time)})</span>:{' '}
                                    <span className="font-medium text-slate-800">{adj.reason}</span>
                                  </div>
                                  <span className="font-mono font-bold text-indigo-800">
                                    {getCurrencySymbol()}{adj.previous_balance.toLocaleString()} → {getCurrencySymbol()}{adj.new_balance.toLocaleString()}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                      {/* Resolution Actions (Managers / Admins / Super Admins) */}
                      {audit.hasDiscrepancy && canDirectlyReconcile && (
                        <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-emerald-600" />
                            <span>Choose Verified Resolution (Requires Manager/Admin PIN & Audit Note)</span>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                              Verification Note / Reason (Required — recorded permanently in Audit Trail & Statement):
                            </label>
                            <input
                              type="text"
                              value={reasonVal}
                              onChange={e =>
                                setReasonsByCust(prev => ({ ...prev, [cid]: e.target.value }))
                              }
                              placeholder={`e.g. Verified ${getCurrencySymbol()}83,000 OPay transfer on 18 Nov bank statement — synced balance to receipts`}
                              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-emerald-600"
                            />
                          </div>

                          {/* Sync-to-Ledger vs Keep-Stored-Balance Adjustment Actions */}
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => initiateReconciliation(audit, 'sync')}
                              className="p-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-left transition-colors cursor-pointer space-y-1"
                            >
                              <div className="font-bold text-xs flex items-center gap-1.5">
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>
                                  Sync Stored Balance to Receipts (Set to {getCurrencySymbol()}{Math.max(0, audit.ledgerBalance).toLocaleString()})
                                </span>
                              </div>
                              <div className="text-[10px] text-emerald-100">
                                Choose this if bank/cash records confirm all payments on the ledger were truly received.
                              </div>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => initiateReconciliation(audit, 'adjustment')}
                              className="p-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-left transition-colors cursor-pointer space-y-1"
                            >
                              <div className="font-bold text-xs flex items-center gap-1.5">
                                <Scale className="w-3.5 h-3.5" />
                                <span>
                                  Keep {getCurrencySymbol()}{audit.storedBalance.toLocaleString()} & Post Adjustment (
                                  {audit.gap > 0 ? `+${getCurrencySymbol()}${absGap.toLocaleString()}` : `-${getCurrencySymbol()}${absGap.toLocaleString()}`})
                                </span>
                              </div>
                              <div className="text-[10px] text-indigo-100">
                                Choose this if the customer truly owes {getCurrencySymbol()}{audit.storedBalance.toLocaleString()} — adds an explained line to the Statement.
                              </div>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
          <span className="text-slate-500">
            Every reconciliation action requires Manager/Admin PIN approval and writes an immutable entry to the Audit Trail.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-semibold rounded-lg cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>

      {/* PIN Confirmation Modal for Audited Reconciliation */}
      <PinAuthModal
        isOpen={Boolean(pendingAction)}
        onClose={() => setPendingAction(null)}
        onSuccess={executeReconciliation}
        mode="OVERRIDE"
        requiredRole={['Manager', 'Admin', 'Super Admin']}
        title="Authorize Customer Balance Reconciliation"
        subtitle="Enter a Manager, Admin, or Super Admin PIN to confirm and log this reconciliation."
        actionDescription={
          pendingAction
            ? `Confirm ${
                pendingAction.mode === 'SYNC_TO_LEDGER'
                  ? `syncing ${pendingAction.audit.customer.full_name}'s balance to ${getCurrencySymbol()}${pendingAction.target_balance.toLocaleString()}`
                  : `posting an audited ${pendingAction.mode === 'DEBIT_ADJUSTMENT' ? '+' : '-'}${getCurrencySymbol()}${pendingAction.adjustment_amount.toLocaleString()} adjustment for ${pendingAction.audit.customer.full_name}`
              }. Reason: "${pendingAction.reason}"`
            : ''
        }
      />
    </div>
  );
};
