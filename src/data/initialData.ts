/**
 * Baseline seed records and empty collection defaults for SmartSales POS.
 * Used when bootstrapping a fresh installation or after a Super Admin factory reset.
 */
import { 
  Product, 
  Customer, 
  Supplier, 
  Employee, 
  PurchaseOrder, 
  SaleTransaction,
  AuditLogEntry,
  CycleCountRecord,
  StockTransferRecord,
  PosTerminalConfig,
  CashToBankTransfer,
  ReceiptBrandingConfig,
  ProductCategoryItem
} from '../types';

// Default product categories pre-populated for retail and seafood/grocery catalogs
export const INITIAL_PRODUCT_CATEGORIES: ProductCategoryItem[] = [
  { id: 'CAT-001', name: 'Freshwater Fish', description: 'Fresh catfish, tilapia, and carp varieties', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-002', name: 'Saltwater Fish', description: 'Croaker, mackerel, salmon, and sea bass', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-003', name: 'Frozen Fish', description: 'Blast frozen and packaged seafood cuts', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-004', name: 'Dried Fish', description: 'Smoked and sun-dried fish stock', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-005', name: 'General', description: 'General grocery and household items', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-006', name: 'Groceries', description: 'Pantry staples and grains', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-007', name: 'Beverages', description: 'Cold drinks, juices, and water', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-008', name: 'Food & Snacks', description: 'Packaged snacks and edibles', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-009', name: 'Perishables', description: 'Fresh vegetables and perishables', created_at: '2026-01-01T00:00:00.000Z' },
  { id: 'CAT-010', name: 'Frozen Goods', description: 'Frozen foods and poultry', created_at: '2026-01-01T00:00:00.000Z' },
];

// Empty initial product catalog (populated by store inventory setup or migration)
export const INITIAL_PRODUCTS: Product[] = [];


// Empty initial customer directory
export const INITIAL_CUSTOMERS: Customer[] = [];


// Empty initial supplier registry
export const INITIAL_SUPPLIERS: Supplier[] = [];

// Default root Super Admin account seeded so the system is always accessible on first boot
export const INITIAL_EMPLOYEES: Employee[] = [
  {
    staff_id: 'STAFF-SUPER-001',
    staff_name: 'Boluwatife (Super Admin)',
    username: 'Boluwatife',
    password: 'aabfb72998e702ac:e480ff0dbb66e394cd9be2a31b3bc3e358d92305f6ab2614c3c26abc04258028',
    phone_number: '+234 800 000 0001',
    role: 'Super Admin',
    pin: 'aabfb72998e702ac:e480ff0dbb66e394cd9be2a31b3bc3e358d92305f6ab2614c3c26abc04258028',
    shift_time: 'Full Day',
    date_hired: '2023-01-01',
    status: 'Active',
  },
];

// Empty initial physical stock cycle count audit history
export const INITIAL_CYCLE_COUNTS: CycleCountRecord[] = [];

// Empty initial inter-location stock transfer history
export const INITIAL_STOCK_TRANSFERS: StockTransferRecord[] = [];

// Empty initial cryptographic audit log ledger
export const INITIAL_AUDIT_LOG: AuditLogEntry[] = [];

// Empty initial supplier purchase order list
export const INITIAL_PURCHASE_ORDERS: PurchaseOrder[] = [];

// Empty initial sales transaction history
export const INITIAL_SALES: SaleTransaction[] = [];


// Empty initial wireless POS terminals and bank transfer accounts configuration
export const INITIAL_POS_TERMINALS: PosTerminalConfig[] = [];

// Empty initial cash drawer to bank transfer records
export const INITIAL_CASH_TRANSFERS: CashToBankTransfer[] = [];

// Default thermal receipt header, footer, and paper width branding configuration
export const INITIAL_RECEIPT_CONFIG: ReceiptBrandingConfig = {
  id: 'DEFAULT_RECEIPT_CONFIG',
  business_name: 'SMARTSALES LTD',
  tagline: 'Retail & Inventory Management System',
  address_line1: 'Commercial Avenue, Phase 1',
  address_line2: 'Lagos, Nigeria',
  phone_numbers: '+234 800 000 0000',
  email: 'contact@smartsales.com',
  tax_or_cac_number: 'RC: 1984201 | TIN: 248109-0001',
  footer_thank_you: 'Thank you for shopping with us!',
  footer_policy_notice: 'Goods received in good condition. Inspect items before checkout. Return policy: 7 days with valid receipt.',
  custom_notes: 'For wholesale bookings and delivery inquiries, contact our customer desk.',
  logo_base64: null,
  show_logo: true,
  show_barcode: true,
  show_cashier_name: true,
  show_tax_details: true,
  paper_width: '80mm',
  country_code: 'NG',
  country_name: 'Nigeria',
  currency_code: 'NGN',
  currency_symbol: '₦',
  currency_locale: 'en-NG',
  currency_decimals: 2,
  setup_completed: false,
  vat_enabled: true,
  vat_rate: 7.5,
  updated_at: '2026-10-01T00:00:00.000Z',
  updated_by_staff_name: 'System Admin',
};

