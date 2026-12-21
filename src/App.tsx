/**
 * Top-level SmartSales POS application shell.
 * Manages authenticated view routing, role-based tab access enforcement, sidebar
 * visibility/shortcuts, lazy-loaded business modules, and global operational modals.
 */
import React, { useState, useEffect, Suspense, lazy } from 'react';
import { PosProvider, usePos } from './context/PosContext';
import { Sidebar } from './components/Sidebar';
import { AppHeader } from './components/AppHeader';
import { PosTerminal } from './components/pos/PosTerminal';
import { ReceiptModal } from './components/receipt/ReceiptModal';
import { RefundModal } from './components/refund/RefundModal';
import { LoginAuthModal } from './components/auth/LoginAuthModal';
import { CountryCurrencySetupModal } from './components/auth/CountryCurrencySetupModal';
import { CycleCountModal } from './components/inventory/CycleCountModal';
import { StockTransferModal } from './components/inventory/StockTransferModal';
import { SaleTransaction, UserRole } from './types';
import { PanelLeftOpen } from 'lucide-react';
import { ErrorBoundary } from './components/common/ErrorBoundary';

// Lazy-loaded admin, inventory, finance, and reporting modules to keep initial POS startup fast
const StaffManagerModal = lazy(() => import('./components/admin/StaffManagerModal').then(m => ({ default: m.StaffManagerModal })));

const InventoryManager = lazy(() => import('./components/inventory/InventoryManager').then(m => ({ default: m.InventoryManager })));
const SalesHistoryManager = lazy(() => import('./components/sales/SalesHistoryManager').then(m => ({ default: m.SalesHistoryManager })));
const CustomerManager = lazy(() => import('./components/customers/CustomerManager').then(m => ({ default: m.CustomerManager })));
const SupplierAndPOManager = lazy(() => import('./components/suppliers/SupplierAndPOManager').then(m => ({ default: m.SupplierAndPOManager })));
const ReportingDashboard = lazy(() => import('./components/reports/ReportingDashboard').then(m => ({ default: m.ReportingDashboard })));
const AuditLogManager = lazy(() => import('./components/security/AuditLogManager').then(m => ({ default: m.AuditLogManager })));
const StaffAndRolesManager = lazy(() => import('./components/admin/StaffAndRolesManager').then(m => ({ default: m.StaffAndRolesManager })));
const FactoryResetModal = lazy(() => import('./components/admin/FactoryResetModal').then(m => ({ default: m.FactoryResetModal })));
const BackupRestoreModal = lazy(() => import('./components/admin/BackupRestoreModal').then(m => ({ default: m.BackupRestoreModal })));
const LegacyDataMigrationModal = lazy(() => import('./components/admin/LegacyDataMigrationModal').then(m => ({ default: m.LegacyDataMigrationModal })));
const CashDrawerTreasuryManager = lazy(() => import('./components/finance/CashDrawerTreasuryManager').then(m => ({ default: m.CashDrawerTreasuryManager })));
const CycleCountManager = lazy(() => import('./components/inventory/CycleCountManager').then(m => ({ default: m.CycleCountManager })));
const ReceiptBrandingManager = lazy(() => import('./components/admin/ReceiptBrandingManager').then(m => ({ default: m.ReceiptBrandingManager })));

/**
 * Core authenticated workspace layout containing the sidebar, sticky header,
 * active module viewport, and shared global modals.
 */
function MainApp() {
  const { 
    activeStaff,
    products,
    sales,
    receiptSettings,
    activeReceipt, 
    setActiveReceipt,
    setSelectedCustomerId,
    isAuthenticated,
    isAuthModalOpen,
    authModalMode,
    closeLoginModal,
    isBackupModalOpen,
    closeBackupModal,
    isFactoryResetModalOpen,
    closeFactoryResetModal,
  } = usePos();

  // Active workspace tab (Super Admins start on Executive Reports; other roles start on POS)
  const [currentTab, setCurrentTab] = useState<string>(() => {
    return activeStaff?.role === 'Super Admin' ? 'reports' : 'pos';
  });
  // Mobile drawer visibility and flag to jump straight into held orders when switching to POS
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [shouldOpenHeldOrders, setShouldOpenHeldOrders] = useState(false);
  const [isCurrencySetupDismissed, setIsCurrencySetupDismissed] = useState(false);

  // Show one-time Country & Currency setup ONLY on a fresh installation (zero sales & zero products)
  const shouldShowFirstRunCurrencySetup =
    !isCurrencySetupDismissed &&
    isAuthenticated &&
    (activeStaff?.role === 'Super Admin' || activeStaff?.role === 'Admin') &&
    !receiptSettings?.setup_completed &&
    sales.length === 0 &&
    products.length === 0;
  
  // Persist desktop sidebar collapsed state across sessions in localStorage
  const [sidebarHidden, setSidebarHidden] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('smartsales_sidebar_hidden_v1');
      return saved === 'true';
    } catch {
      return false;
    }
  });

  // Sync sidebar collapsed preference back to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem('smartsales_sidebar_hidden_v1', String(sidebarHidden));
    } catch {}
  }, [sidebarHidden]);

  // Global keyboard shortcut ([ or Ctrl/Cmd+B) to collapse or expand the side panel
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarHidden(prev => !prev);
      }
      if (e.key === '[') {
        e.preventDefault();
        setSidebarHidden(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Toggle the mobile drawer on small viewports or collapse/expand the desktop sidebar
  const handleToggleSidebar = () => {
    if (window.innerWidth < 768) {
      setMobileMenuOpen(prev => !prev);
    } else {
      setSidebarHidden(prev => !prev);
    }
  };

  // Visibility and context state for global operational modals
  const [isRefundModalOpen, setIsRefundModalOpen] = useState(false);
  const [selectedTxForRefund, setSelectedTxForRefund] = useState<SaleTransaction | null>(null);
  const [isCycleCountOpen, setIsCycleCountOpen] = useState(false);
  const [isStockTransferOpen, setIsStockTransferOpen] = useState(false);
  const [isStaffManagerOpen, setIsStaffManagerOpen] = useState(false);

  // Cross-module handoff state for pre-filling a purchase order from Inventory or Reports
  const [prefilledPo, setPrefilledPo] = useState<{ supplierId?: string; itemSn?: string }>({});

  // Navigate to Suppliers & PO with a specific supplier and item pre-selected for reordering
  const handleQuickReorder = (supplierId: string, itemSn: string) => {
    setPrefilledPo({ supplierId, itemSn });
    setCurrentTab('suppliers');
  };

  // Attach a chosen customer to the active POS cart and switch straight to the checkout terminal
  const handleSelectCustomerForSale = (customerId: string) => {
    setSelectedCustomerId(customerId);
    setCurrentTab('pos');
  };

  // Open the Refund modal for a specific sale transaction (restricted to Managers and Admins)
  const handleOpenRefundForTx = (tx: SaleTransaction) => {
    if (activeStaff.role !== 'Manager' && activeStaff.role !== 'Admin') {
      return;
    }
    setSelectedTxForRefund(tx);
    setIsRefundModalOpen(true);
  };

  // STRICT ACCESS REDIRECTION:
  // "and all module other user can not access should not show at all for the user"
  // If the user's role does not allow the currentTab, immediately redirect to 'pos'
  useEffect(() => {
    const role = activeStaff.role;
    const restrictedTabsForRole: Record<UserRole, string[]> = {
      Cashier: ['inventory', 'suppliers', 'reports', 'audit', 'staff', 'treasury', 'reconciliation', 'pos_setup', 'customers', 'receipt_settings'],
      Supervisor: ['reports', 'audit', 'staff', 'treasury', 'reconciliation', 'pos_setup', 'receipt_settings'],
      Manager: ['staff'],
      Admin: [],
      'Super Admin': ['pos', 'shift_register'],
    };
    if (restrictedTabsForRole[role]?.includes(currentTab)) {
      setCurrentTab(role === 'Super Admin' ? 'reports' : 'pos');
    }
  }, [activeStaff.role, currentTab]);

  // Role convenience flags used to guard tab rendering in the main viewport
  const isCashier = activeStaff.role === 'Cashier';
  const isSupervisor = activeStaff.role === 'Supervisor';

  // When not authenticated, render ONLY the login page (no app shell, no background)
  if (!isAuthenticated) {
    return (
      <LoginAuthModal
        isOpen={true}
        onClose={closeLoginModal}
        mode="LOGIN"
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#f4f7fb] text-slate-800 flex flex-col md:flex-row font-sans antialiased selection:bg-emerald-500 selection:text-white">
      {/* Side Navigation Bar (By the Sides) */}
      <Sidebar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        onOpenRefundModal={() => {
          if (['Manager', 'Admin', 'Super Admin'].includes(activeStaff.role)) {
            setSelectedTxForRefund(null);
            setIsRefundModalOpen(true);
          }
        }}
        onOpenCycleCount={() => setIsCycleCountOpen(true)}
        onOpenStockTransfer={() => setIsStockTransferOpen(true)}
        onOpenStaffAdmin={() => setIsStaffManagerOpen(true)}
        onOpenParkedOrders={() => {
          setCurrentTab('pos');
          setShouldOpenHeldOrders(true);
        }}
        isHidden={sidebarHidden}
        onToggleHide={() => {
          if (window.innerWidth < 768) {
            setMobileMenuOpen(false);
          } else {
            setSidebarHidden(true);
          }
        }}
        mobileMenuOpen={mobileMenuOpen}
        setMobileMenuOpen={setMobileMenuOpen}
      />

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden transition-all duration-300">
        {/* App Header */}
        <AppHeader
          currentTab={currentTab}
          setCurrentTab={setCurrentTab}
          sidebarHidden={sidebarHidden}
          onToggleSidebar={handleToggleSidebar}
          onToggleMobileMenu={() => setMobileMenuOpen(!mobileMenuOpen)}
        />

        {/* Main Tab Content */}
        <main className="flex-1 overflow-y-auto min-h-0 pb-12">
          <ErrorBoundary
            fallbackTitle="View Display Error"
            fallbackMessage="An unexpected issue occurred while rendering this module. You can return to the POS register safely."
            onReset={() => setCurrentTab('pos')}
          >
            <Suspense fallback={
              <div className="flex items-center justify-center py-24 text-slate-500 text-xs font-medium">
                Loading SmartSales module...
              </div>
            }>
            {currentTab === 'pos' && (
              <PosTerminal
                onOpenCustomerModal={() => setCurrentTab('customers')}
                openParkedOrdersDirectly={shouldOpenHeldOrders}
                onClearOpenParkedOrdersDirectly={() => setShouldOpenHeldOrders(false)}
              />
            )}

            {currentTab === 'inventory' && !isCashier && (
              <InventoryManager
                onQuickOrderPO={handleQuickReorder}
              />
            )}

            {currentTab === 'sales' && (
              <SalesHistoryManager
                onViewReceipt={(tx) => setActiveReceipt(tx)}
                onOpenRefundForTx={handleOpenRefundForTx}
              />
            )}

            {currentTab === 'customers' && !isCashier && (
              <CustomerManager
                onSelectCustomerForSale={handleSelectCustomerForSale}
              />
            )}

            {currentTab === 'suppliers' && !isCashier && (
              <SupplierAndPOManager
                initialTab={prefilledPo.itemSn ? 'orders' : 'orders'}
                prefilledSupplierId={prefilledPo.supplierId}
                prefilledItemSn={prefilledPo.itemSn}
              />
            )}

            {currentTab === 'reports' && !isCashier && !isSupervisor && (
              <ReportingDashboard
                onQuickReorder={handleQuickReorder}
              />
            )}

            {currentTab === 'audit' && !isCashier && !isSupervisor && (
              <AuditLogManager />
            )}

            {(currentTab === 'treasury' || currentTab === 'reconciliation') && !isCashier && !isSupervisor && (
              <CashDrawerTreasuryManager initialTab="drawers" />
            )}

            {currentTab === 'pos_setup' && !isCashier && !isSupervisor && (
              <CashDrawerTreasuryManager initialTab="terminals_banks" />
            )}

            {currentTab === 'receipt_settings' && !isCashier && !isSupervisor && (
              <ReceiptBrandingManager />
            )}

            {currentTab === 'cycle_count' && !isCashier && (
              <CycleCountManager />
            )}

            {currentTab === 'staff' && !isCashier && !isSupervisor && (activeStaff.role === 'Admin' || activeStaff.role === 'Super Admin') && (
              <StaffAndRolesManager />
            )}
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Login Authentication Modal (for Operator Switch or Screen Lock) */}
      {isAuthModalOpen && (
        <LoginAuthModal
          isOpen={isAuthModalOpen}
          onClose={closeLoginModal}
          mode={authModalMode}
        />
      )}

      {/* One-Time Country & Currency Setup Wizard (Fresh Installations Only) */}
      {shouldShowFirstRunCurrencySetup && (
        <CountryCurrencySetupModal
          isOpen={shouldShowFirstRunCurrencySetup}
          onComplete={() => setIsCurrencySetupDismissed(true)}
        />
      )}

      {/* Thermal Receipt Modal (Auto-triggered after checkout or viewed from sales) */}
      {activeReceipt && (
        <ReceiptModal
          transaction={activeReceipt}
          onClose={() => {
            setActiveReceipt(null);
          }}
        />
      )}

      {/* Refund / Returns Processing Modal */}
      {isRefundModalOpen && (
        <RefundModal
          initialTransaction={selectedTxForRefund}
          onClose={() => {
            setIsRefundModalOpen(false);
            setSelectedTxForRefund(null);
          }}
        />
      )}

      {/* Cycle Count Modal (Supervisor, Manager, Admin) */}
      <ErrorBoundary fallbackTitle="Cycle Count Error" fallbackMessage="Unable to render Cycle Count Modal.">
        <CycleCountModal
          isOpen={isCycleCountOpen}
          onClose={() => setIsCycleCountOpen(false)}
        />
      </ErrorBoundary>

      {/* Stock Transfer Modal (Manager, Admin) */}
      <StockTransferModal
        isOpen={isStockTransferOpen}
        onClose={() => setIsStockTransferOpen(false)}
      />

      <Suspense fallback={null}>
        {/* Staff & Role Admin Modal (Admin) */}
        <StaffManagerModal
          isOpen={isStaffManagerOpen}
          onClose={() => setIsStaffManagerOpen(false)}
        />

        {/* Factory Data Reset Confirmation Modal (Admin Only) */}
        <FactoryResetModal
          isOpen={isFactoryResetModalOpen}
          onClose={closeFactoryResetModal}
        />

        {/* Accessible Data Backup & Restore Modal (All Staff) */}
        <BackupRestoreModal
          isOpen={isBackupModalOpen}
          onClose={closeBackupModal}
        />

        {/* Legacy Data Migration & Third-Party Import Module */}
        <LegacyDataMigrationModal />
      </Suspense>
    </div>
  );
}

/**
 * Root application component that wraps the POS workspace in global PosProvider state.
 */
export default function App() {
  return (
    <PosProvider>
      <MainApp />
    </PosProvider>
  );
}
