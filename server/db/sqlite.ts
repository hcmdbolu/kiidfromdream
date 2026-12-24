/**
 * SmartSales POS — SQLite Persistence & Transaction Engine (`PosDatabase`)
 *
 * This module owns all local database storage for the SmartSales POS backend,
 * built on Node's synchronous `node:sqlite` (`DatabaseSync`) driver.
 *
 * Core responsibilities:
 *  - SQLite WAL Persistence: Opens `pos_database.db` in Write-Ahead Logging (WAL)
 *    mode with foreign keys, a 5-second busy timeout, NORMAL sync durability, and
 *    a 16 MB page cache for fast concurrent reads alongside reliable writes.
 *  - Hybrid Relational + JSON Storage: Every domain table indexes key query columns
 *    (IDs, timestamps, statuses, totals) while storing the full serialized domain
 *    object in a `data` JSON column so rich POS records round-trip cleanly.
 *  - Automated Backups: Creates a daily rolling `VACUUM INTO` snapshot (7-day
 *    retention), supports mirroring snapshots to an external/USB/cloud directory,
 *    and creates tagged point-in-time backups before bulk migrations.
 *  - Schema Migrations & Seeding: Initializes all 20 tables on startup, safely
 *    adds evolved columns via `safeAddColumn`, normalizes mixed date strings into
 *    indexed `date_key`/`sort_ts` columns, and performs a guarded one-time import
 *    from legacy JSON files (`pos_database.json` or `seedData.json`).
 *  - Atomic ACID Transactions & Versioning: Wraps multi-table operations (sales,
 *    refunds, debt repayments, balance reconciliations, cycle counts, bulk imports,
 *    and factory resets) in re-entrant `BEGIN IMMEDIATE` transactions, bumping a
 *    monotonic metadata version counter (`touchVersion`) after mutations.
 */

import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

// Resolve ESM equivalents of CommonJS __filename and __dirname for relative path lookups
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Tracks the database's global change revision (`version`) and timestamp
 * (`lastUpdated`) so connected POS terminals know when to refresh cached state.
 */
export interface DatabaseMetadata {
  version: number;
  lastUpdated: string;
}

// ============================================================================
// DEFAULT SEED CONFIGURATIONS & STARTER CATALOGS
// Used on fresh database initialization and after a Super Admin factory reset.
// ============================================================================

/**
 * Default thermal receipt branding, business contact info, policy notices,
 * and print toggles applied until customized by store management.
 */
export const DEFAULT_RECEIPT_CONFIG = {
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
  currency_code: 'NGN',
  currency_symbol: '₦',
  vat_enabled: true,
  vat_rate: 7.5,
  updated_at: '2026-10-01T00:00:00.000Z',
  updated_by_staff_name: 'System Admin',
};

/**
 * Default manager discount authorization policy: salted SHA-256 PIN hash,
 * discount stacking strategy, maximum percentage cap, and cost-floor guard.
 */
export const DEFAULT_DISCOUNT_SECURITY_CONFIG = {
  id: 'DISCOUNT_SECURITY_CONFIG',
  discount_pin: '8e889b7fae446d1b:0d9bebb9f3a3469d4186b3e1b20b325d3651a98bf1c3ffb69000bec8cdefa73c', // Salted SHA-256 for 8888
  is_configured: true,
  stacking_policy: 'BEST_DISCOUNT',
  max_discount_percent_cap: 25,
  enforce_cost_floor: true,
  updated_at: '2026-10-01T00:00:00.000Z',
  updated_by_staff_name: 'Store Manager',
};

/**
 * Starter promotional and manager-override discount rules seeded on fresh
 * installations (bulk weight, basket volume, wholesale subtotal, loyalty, clearance).
 */
export const DEFAULT_MANAGEMENT_DISCOUNT_RULES = [
  {
    rule_id: 'RULE_BULK_10KG',
    name: 'Bulk Purchase (≥10kg Single Item)',
    description: '5% discount on qualifying fish/perishable items when purchasing 10kg or more of that item',
    condition_type: 'ITEM_WEIGHT_THRESHOLD',
    threshold_value: 10,
    discount_type: 'PERCENT',
    discount_value: 5,
    scope: 'QUALIFYING_ITEM',
    max_discount_cap: 20000,
    requires_manager_approval: false,
    is_active: true,
  },
  {
    rule_id: 'RULE_BULK_25KG',
    name: 'High Volume Basket (≥25kg Total)',
    description: '8% discount for orders totaling 25kg or more across all items',
    condition_type: 'CART_QUANTITY_THRESHOLD',
    threshold_value: 25,
    discount_type: 'PERCENT',
    discount_value: 8,
    scope: 'BASKET',
    max_discount_cap: 35000,
    requires_manager_approval: false,
    is_active: true,
  },
  {
    rule_id: 'RULE_SUBTOTAL_100K',
    name: 'Wholesale Tier (≥₦100,000)',
    description: 'Flat ₦5,000 instant discount on basket subtotal over ₦100,000',
    condition_type: 'CART_SUBTOTAL_THRESHOLD',
    threshold_value: 100000,
    discount_type: 'FIXED',
    discount_value: 5000,
    scope: 'BASKET',
    requires_manager_approval: false,
    is_active: true,
  },
  {
    rule_id: 'RULE_LOYALTY_5',
    name: 'Frequent Buyer Reward (≥5 Visits)',
    description: '5% discount for registered customers with 5 or more previous visits',
    condition_type: 'CUSTOMER_LOYALTY',
    threshold_value: 5,
    discount_type: 'PERCENT',
    discount_value: 5,
    scope: 'BASKET',
    max_discount_cap: 15000,
    requires_manager_approval: false,
    is_active: true,
  },
  {
    rule_id: 'RULE_MANAGER_CLEARANCE',
    name: 'Manager Clearance / Promo Override',
    description: '10% special clearance or promotional discount (Requires Manager PIN)',
    condition_type: 'GENERAL_OVERRIDE',
    threshold_value: 0,
    discount_type: 'PERCENT',
    discount_value: 10,
    scope: 'BASKET',
    max_discount_cap: 50000,
    requires_manager_approval: true,
    is_active: true,
  },
];

/**
 * Starter product category taxonomy covering general retail and fish-market lines,
 * seeded automatically when the `categories` table is empty.
 */
export const DEFAULT_CATEGORIES = [
  { id: 'CAT-GEN', name: 'General', description: 'General merchandise and sundries' },
  { id: 'CAT-GROC', name: 'Groceries', description: 'Packaged foods and kitchen essentials' },
  { id: 'CAT-BEV', name: 'Beverages', description: 'Drinks, juices, and water' },
  { id: 'CAT-SNK', name: 'Food & Snacks', description: 'Ready-to-eat snacks and biscuits' },
  { id: 'CAT-PER', name: 'Perishables', description: 'Fresh produce and short shelf-life items' },
  { id: 'CAT-FRZ', name: 'Frozen Goods', description: 'Frozen foods and cold storage items' },
  { id: 'CAT-ELEC', name: 'Electronics', description: 'Small appliances and accessories' },
  { id: 'CAT-APP', name: 'Apparel & Clothing', description: 'Clothing and garments' },
  { id: 'CAT-HOU', name: 'Household', description: 'Cleaning supplies and home goods' },
  { id: 'CAT-PERC', name: 'Personal Care', description: 'Toiletries and hygiene products' },
  { id: 'CAT-HDW', name: 'Hardware', description: 'Tools and maintenance supplies' },
  { id: 'CAT-FISH-FW', name: 'Freshwater Fish', description: 'Catfish, Tilapia, and river varieties' },
  { id: 'CAT-FISH-SW', name: 'Saltwater Fish', description: 'Mackerel, Croaker, and sea fish' },
  { id: 'CAT-FISH-FZ', name: 'Frozen Fish', description: 'Cold packaged fish stock' },
  { id: 'CAT-FISH-DR', name: 'Dried Fish', description: 'Smoked and sun-dried fish varieties' },
];

// ============================================================================
// POS DATABASE ENGINE
// ============================================================================

/**
 * Primary SQLite data-access layer for SmartSales POS.
 * Encapsulates connection setup, schema evolution, point-in-time backups,
 * atomic business transactions, paginated queries, and full-database snapshots.
 */
export class PosDatabase {
  /** Underlying synchronous SQLite connection handle. */
  private db: DatabaseSync;
  /** Absolute filesystem path to the active `pos_database.db` file. */
  private dbPath: string;
  /** When true, suppresses per-row `touchVersion()` calls inside bulk batches so version increments once. */
  private suppressVersionTouch = false;

  /**
   * Opens (or creates) the SQLite database in the resolved data directory, configures
   * WAL concurrency pragmas, runs the daily backup, initializes and migrates the schema,
   * performs any one-time legacy JSON migration, and guarantees the Super Admin exists.
   */
  constructor(dataDir?: string) {
    // Resolve storage directory in priority order: explicit arg -> POS_DATA_DIR env -> Windows APPDATA -> ./data
    const defaultDataDir = process.env.POS_DATA_DIR || (
      process.env.APPDATA
        ? path.resolve(process.env.APPDATA, 'smart-sales', 'data')
        : path.resolve(process.cwd(), 'data')
    );
    const resolvedDataDir = dataDir || defaultDataDir;
    if (!fs.existsSync(resolvedDataDir)) {
      fs.mkdirSync(resolvedDataDir, { recursive: true });
    }

    this.dbPath = path.resolve(resolvedDataDir, 'pos_database.db');
    console.log(`[SQLITE] Initializing database at: ${this.dbPath}`);

    this.db = new DatabaseSync(this.dbPath);

    // Performance and concurrency pragmas:
    // - WAL allows readers and a writer to operate concurrently without blocking each other.
    // - NORMAL syncs WAL safely without per-transaction full disk fsync overhead.
    // - foreign_keys enforces referential integrity where constraints exist.
    // - busy_timeout waits up to 5s on transient write locks before throwing SQLITE_BUSY.
    // - cache_size = -16000 allocates ~16 MB of in-memory page cache for faster queries.
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA cache_size = -16000;');

    // Execute startup lifecycle in order: backup -> DDL -> migrations -> legacy JSON seed -> root admin check
    this.createDailyBackup(resolvedDataDir);
    this.initSchema();
    this.runAutoMigrations();
    this.autoMigrateFromJson(resolvedDataDir);
    this.ensureSuperAdmin();
  }

  // ==========================================================================
  // SCHEMA AUTO-MIGRATIONS & DATE NORMALIZATION
  // ==========================================================================

  /**
   * Automated Database Schema Migrations executed on every application launch.
   * Dynamically inspects all tables, ensures missing columns are created safely
   * without dropping existing data, normalizes legacy schema evolutions and v3.0
   * branding/credentials, backfills indexed sales date fields, and guarantees zero
   * runtime crashes or lost records across upgrades.
   */
  public runAutoMigrations() {
    console.log('[SQLITE] Running automated schema migrations across all tables...');
    try {
      // 1. Products table migrations: pricing, units, reorder thresholds, bulk-to-loose conversions, expiry, and barcodes
      this.safeAddColumn('products', 'item_cost', 'REAL DEFAULT 0');
      this.safeAddColumn('products', 'selling_price', 'REAL DEFAULT 0');
      this.safeAddColumn('products', 'quantity', 'REAL DEFAULT 0');
      this.safeAddColumn('products', 'product_measure_unit', "TEXT DEFAULT 'PCS'");
      this.safeAddColumn('products', 'quantity_per_unit', 'REAL DEFAULT 1');
      this.safeAddColumn('products', 'product_category', "TEXT DEFAULT 'General'");
      this.safeAddColumn('products', 'reorder_level', 'REAL DEFAULT 10');
      this.safeAddColumn('products', 'supplier_id', 'TEXT');
      this.safeAddColumn('products', 'item_picture', 'TEXT');
      this.safeAddColumn('products', 'status', "TEXT DEFAULT 'Active'");
      this.safeAddColumn('products', 'expiry_date', 'TEXT');
      this.safeAddColumn('products', 'bulk_unit', 'TEXT');
      this.safeAddColumn('products', 'conversion_factor', 'REAL DEFAULT 1');
      this.safeAddColumn('products', 'bulk_selling_price', 'REAL');
      this.safeAddColumn('products', 'bulk_item_cost', 'REAL');
      this.safeAddColumn('products', 'allow_loose_sales', 'INTEGER DEFAULT 1');
      this.safeAddColumn('products', 'barcode', 'TEXT');
      this.safeAddColumn('products', 'is_vatable', 'INTEGER DEFAULT 0');

      // 2. Sales table migrations: invoicing, terminal/bank metadata, split payments, discounts, historical import tags, and sortable date indexes
      this.safeAddColumn('sales', 'invoice_number', 'TEXT');
      this.safeAddColumn('sales', 'pos_terminal_id', 'TEXT');
      this.safeAddColumn('sales', 'pos_terminal_name', 'TEXT');
      this.safeAddColumn('sales', 'bank_name', 'TEXT');
      this.safeAddColumn('sales', 'bank_account_number', 'TEXT');
      this.safeAddColumn('sales', 'payment_reference', 'TEXT');
      this.safeAddColumn('sales', 'payment_splits', 'TEXT');
      this.safeAddColumn('sales', 'discount_applied', 'REAL DEFAULT 0');
      this.safeAddColumn('sales', 'discount_reason', 'TEXT');
      this.safeAddColumn('sales', 'discount_authorized_by', 'TEXT');
      this.safeAddColumn('sales', 'discount_rule_id', 'TEXT');
      this.safeAddColumn('sales', 'status', "TEXT DEFAULT 'COMPLETED'");
      this.safeAddColumn('sales', 'is_historical_import', 'INTEGER DEFAULT 0');
      this.safeAddColumn('sales', 'migration_batch_id', 'TEXT');
      this.safeAddColumn('sales', 'date_key', 'TEXT');
      this.safeAddColumn('sales', 'sort_ts', 'INTEGER DEFAULT 0');
      this.safeAddColumn('sales', 'total_vat_amount', 'REAL DEFAULT 0');

      // 3. Refunds table migrations: disbursement channels, manager authorization, multi-item payload, and partial-refund tracking
      this.safeAddColumn('refunds', 'payment_method', "TEXT DEFAULT 'Cash'");
      this.safeAddColumn('refunds', 'pos_terminal_id', 'TEXT');
      this.safeAddColumn('refunds', 'pos_terminal_name', 'TEXT');
      this.safeAddColumn('refunds', 'bank_name', 'TEXT');
      this.safeAddColumn('refunds', 'bank_account_number', 'TEXT');
      this.safeAddColumn('refunds', 'payment_reference', 'TEXT');
      this.safeAddColumn('refunds', 'authorized_by', 'TEXT');
      this.safeAddColumn('refunds', 'items', 'TEXT');
      this.safeAddColumn('refunds', 'is_full_refund', 'INTEGER DEFAULT 1');
      this.safeAddColumn('refunds', 'disbursement_channel', "TEXT DEFAULT 'ORIGINAL_CHANNEL'");
      this.safeAddColumn('refunds', 'cashier_staff_id', 'TEXT');
      this.safeAddColumn('refunds', 'bank_account_id', 'TEXT');
      this.safeAddColumn('refunds', 'total_vat_reversed', 'REAL DEFAULT 0');

      // 4. Discount rules table migrations: item vs. basket scope, monetary cap, and manager PIN approval flag
      this.safeAddColumn('discount_rules', 'scope', "TEXT DEFAULT 'BASKET'");
      this.safeAddColumn('discount_rules', 'max_discount_cap', 'REAL');
      this.safeAddColumn('discount_rules', 'requires_manager_approval', 'INTEGER DEFAULT 0');

      // 5. Receipt settings migrations: thermal paper width support (e.g. 58mm vs 80mm)
      this.safeAddColumn('receipt_settings', 'paper_width', "TEXT DEFAULT '80mm'");
      this.safeAddColumn('receipt_settings', 'vat_rate', 'REAL DEFAULT 7.5');

      // 6. POS Terminals & Bank accounts migrations: default flag, provider metadata, settlement account info, and counter location
      this.safeAddColumn('pos_terminals', 'is_default', 'INTEGER DEFAULT 0');
      this.safeAddColumn('pos_terminals', 'provider', 'TEXT');
      this.safeAddColumn('pos_terminals', 'terminal_id', 'TEXT');
      this.safeAddColumn('pos_terminals', 'account_name', 'TEXT');
      this.safeAddColumn('pos_terminals', 'account_number', 'TEXT');
      this.safeAddColumn('pos_terminals', 'bank_name', 'TEXT');
      this.safeAddColumn('pos_terminals', 'assigned_location', 'TEXT');

      // 7. Customers migrations: custom VIP discount rules and cached loyalty/spend aggregates
      this.safeAddColumn('customers', 'discount_percent', 'REAL DEFAULT 0');
      this.safeAddColumn('customers', 'discount_notes', 'TEXT');
      this.safeAddColumn('customers', 'total_spent', 'REAL DEFAULT 0');
      this.safeAddColumn('customers', 'purchase_count', 'INTEGER DEFAULT 0');
      this.safeAddColumn('customers', 'last_purchase_date', 'TEXT');
      this.safeAddColumn('customers', 'preferred_product', 'TEXT');

      // 8. Purchase orders migrations: PO numbering, supplier links, fulfillment status, delivery dates, and notes
      this.safeAddColumn('purchase_orders', 'po_number', 'TEXT');
      this.safeAddColumn('purchase_orders', 'supplier_id', 'TEXT');
      this.safeAddColumn('purchase_orders', 'status', "TEXT DEFAULT 'PENDING'");
      this.safeAddColumn('purchase_orders', 'expected_delivery_date', 'TEXT');
      this.safeAddColumn('purchase_orders', 'actual_delivery_date', 'TEXT');
      this.safeAddColumn('purchase_orders', 'notes', 'TEXT');

      // 9. Automated SmartSales v3.0 rebranding & credentials sync:
      //    Updates legacy "KIID FROM DREAM" receipt branding strings and upgrades
      //    the Super Admin PIN hash only if still matching the legacy pre-v3.0 hash.
      try {
        const rc = this.db.prepare("SELECT data FROM receipt_settings WHERE id = 'DEFAULT_RECEIPT_CONFIG'").get();
        if (rc && typeof rc.data === 'string' && rc.data.includes('KIID')) {
          let updatedRc = rc.data
            .replace(/KIID FROM DREAM LTD/gi, 'SMARTSALES LTD')
            .replace(/KIID FROM DREAM/gi, 'SMARTSALES')
            .replace(/kiidfromdream/gi, 'smartsales');
          this.db.prepare("UPDATE receipt_settings SET data = ? WHERE id = 'DEFAULT_RECEIPT_CONFIG'").run(updatedRc);
          console.log('[SQLITE] Automatically migrated receipt settings to SMARTSALES LTD');
        }

        // Migrate Super Admin Boluwatife to new hash if on old hash
        const oldSuperHash = 'aabfb72998e702ac:1704901f463374828109bf14aeb1fbaec12e17621c1f1ec749f1dbf77c38ea67';
        const newSuperHash = 'aabfb72998e702ac:e480ff0dbb66e394cd9be2a31b3bc3e358d92305f6ab2614c3c26abc04258028';
        const emp = this.db.prepare("SELECT staff_id, pin, data FROM employees WHERE LOWER(username) = 'boluwatife'").get();
        if (emp && (emp.pin === oldSuperHash || (typeof emp.data === 'string' && emp.data.includes(oldSuperHash)))) {
          let updatedData = typeof emp.data === 'string' ? emp.data.replaceAll(oldSuperHash, newSuperHash) : emp.data;
          this.db.prepare("UPDATE employees SET pin = ?, data = ? WHERE staff_id = ?").run(newSuperHash, updatedData, emp.staff_id);
          console.log('[SQLITE] Migrated Super Admin Boluwatife credentials to SmartSales format');
        }
      } catch (e: any) {
        console.warn('[SQLITE] Non-fatal notice during v3.0 rebranding auto-sync:', e.message);
      }

      // 10. Normalized date_key (YYYY-MM-DD) & sort_ts (epoch ms) indexes + backfill for sales:
      //     Ensures fast, reliable date-range filtering and chronological ordering even across mixed legacy timestamp formats.
      try {
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_sales_date_key ON sales(date_key);');
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_sales_sort_ts ON sales(sort_ts);');
        const missing = this.db
          .prepare("SELECT transaction_id, timestamp, data FROM sales WHERE date_key IS NULL OR date_key = '' OR sort_ts IS NULL OR sort_ts = 0")
          .all() as Array<{ transaction_id: string; timestamp: string; data: string }>;
        if (missing.length > 0) {
          const updateStmt = this.db.prepare('UPDATE sales SET date_key = ?, sort_ts = ? WHERE transaction_id = ?');
          // Backfill all legacy rows in a single atomic transaction for speed and consistency
          this.transaction(() => {
            for (const row of missing) {
              let rawTs = row.timestamp;
              // Fall back to the JSON payload if the top-level timestamp column was empty
              if (!rawTs && row.data) {
                try {
                  const parsed = JSON.parse(row.data);
                  rawTs = parsed.date_time || parsed.timestamp || '';
                } catch {}
              }
              const { dateKey, sortTs } = this.parseDateMetadata(rawTs);
              updateStmt.run(dateKey, sortTs, row.transaction_id);
            }
          })();
          console.log(`[SQLITE] Backfilled normalized date_key & sort_ts for ${missing.length} sales records.`);
        }
      } catch (e: any) {
        console.warn('[SQLITE] Non-fatal warning backfilling sales date_key:', e.message);
      }

      console.log('[SQLITE] Automated schema migrations completed successfully.');
    } catch (err: any) {
      console.warn('[SQLITE] Non-fatal warning during schema auto-migration:', err.message);
    }
  }

  /**
   * Parses mixed POS date strings (US "12/12/2026, 05:40 PM", UK "27/11/2026 14:30", or ISO "2026-12-12T...")
   * into a normalized `YYYY-MM-DD` `dateKey` and numeric epoch-millisecond `sortTs`.
   * This lets SQLite execute indexed date-range queries and exact chronological sorting
   * regardless of which locale or spreadsheet import generated the original timestamp string.
   */
  private parseDateMetadata(rawDate?: string | null): { dateKey: string; sortTs: number } {
    if (!rawDate || typeof rawDate !== 'string') return { dateKey: '', sortTs: 0 };
    const trimmed = rawDate.trim();
    if (!trimmed) return { dateKey: '', sortTs: 0 };

    const pad = (n: number) => String(n).padStart(2, '0');

    // 1. ISO format: YYYY-MM-DD[T| ]HH:mm... (uses native Date.parse when valid, else builds local Date with AM/PM conversion)
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*(AM|PM))?)?/i);
    if (isoMatch) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10);
      const d = parseInt(isoMatch[3], 10);
      const dateKey = `${y}-${pad(m)}-${pad(d)}`;
      const nativeParsed = Date.parse(trimmed);
      if (!isNaN(nativeParsed)) {
        return { dateKey, sortTs: nativeParsed };
      }
      let h = isoMatch[4] ? parseInt(isoMatch[4], 10) : 0;
      const min = isoMatch[5] ? parseInt(isoMatch[5], 10) : 0;
      const sec = isoMatch[6] ? parseInt(isoMatch[6], 10) : 0;
      const ampm = isoMatch[7]?.toUpperCase();
      // Convert 12-hour clock hours into 24-hour clock when AM/PM suffix is present
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      return { dateKey, sortTs: new Date(y, m - 1, d, h, min, sec).getTime() || 0 };
    }

    // 2. Slash format: MM/DD/YYYY (live POS toLocaleString('en-US')) or DD/MM/YYYY (disambiguated when part1 > 12)
    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i);
    if (slashMatch) {
      const p1 = parseInt(slashMatch[1], 10);
      const p2 = parseInt(slashMatch[2], 10);
      const y = parseInt(slashMatch[3], 10);
      // If the first number exceeds 12 it cannot be a month, so interpret as DD/MM/YYYY
      const m = p1 > 12 ? p2 : p1;
      const d = p1 > 12 ? p1 : p2;
      let h = slashMatch[4] ? parseInt(slashMatch[4], 10) : 0;
      const min = slashMatch[5] ? parseInt(slashMatch[5], 10) : 0;
      const sec = slashMatch[6] ? parseInt(slashMatch[6], 10) : 0;
      const ampm = slashMatch[7]?.toUpperCase();
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      const dateKey = `${y}-${pad(m)}-${pad(d)}`;
      const sortTs = new Date(y, m - 1, d, h, min, sec).getTime() || 0;
      return { dateKey, sortTs };
    }

    // 3. Fallback native parser for human-readable formats (e.g. "Dec 12, 2026")
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      const dateKey = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
      return { dateKey, sortTs: parsed.getTime() };
    }

    // 4. Last-resort fallback: preserve leading date token with sortTs = 0 so row never crashes indexing
    return { dateKey: trimmed.split(/[\s,T]+/)[0] || '', sortTs: 0 };
  }

  /**
   * Safe, idempotent column migration helper to prevent runtime exceptions on schema evolution.
   * Checks `PRAGMA table_info` before running `ALTER TABLE ADD COLUMN` so repeated launches
   * never fail with "duplicate column name" errors.
   */
  public safeAddColumn(tableName: string, columnName: string, columnDef: string) {
    try {
      const tableInfo = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
      const exists = tableInfo.some((col) => col.name.toLowerCase() === columnName.toLowerCase());
      if (!exists) {
        this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef};`);
        console.log(`[SQLITE] Migrated schema: Added column ${columnName} to ${tableName}`);
      }
    } catch (e: any) {
      console.warn(`[SQLITE] safeAddColumn (${tableName}.${columnName}) error:`, e.message);
    }
  }

  // ==========================================================================
  // BACKUP & POINT-IN-TIME SNAPSHOT MANAGEMENT
  // ==========================================================================

  /**
   * Daily rolling point-in-time database backup using atomic `VACUUM INTO`.
   * Runs once per calendar day on startup, optionally copies the snapshot to a
   * configured external mirror folder (USB/cloud drive), and automatically retains
   * only the most recent 7 daily backups to bound disk usage.
   */
  private createDailyBackup(resolvedDataDir: string) {
    try {
      const backupDir = path.resolve(resolvedDataDir, 'backups');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }
      const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
      const backupPath = path.resolve(backupDir, `pos_database_backup_${today}.db`);

      // Step 1: Create today's clean, defragmented snapshot if it does not already exist
      if (!fs.existsSync(backupPath)) {
        console.log(`[SQLITE] Performing daily database backup snapshot to: ${backupPath}`);
        const escapedPath = backupPath.replace(/'/g, "''");
        this.db.exec(`VACUUM INTO '${escapedPath}';`);
        console.log('[SQLITE] Daily backup snapshot completed successfully.');
      }

      // Step 2: Mirror daily snapshot to external off-disk folder if previously configured
      try {
        const cfgPath = path.resolve(resolvedDataDir, 'backup_mirror_config.json');
        if (fs.existsSync(cfgPath)) {
          const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
          if (cfg?.mirrorDir && fs.existsSync(cfg.mirrorDir)) {
            const mirrorTarget = path.resolve(cfg.mirrorDir, `smartsales_backup_${today}.db`);
            if (!fs.existsSync(mirrorTarget)) {
              fs.copyFileSync(backupPath, mirrorTarget);
              console.log(`[SQLITE] Mirrored daily backup to external folder: ${mirrorTarget}`);
            }
          }
        }
      } catch (mirrorErr: any) {
        console.warn('[SQLITE] External backup mirror skipped:', mirrorErr.message);
      }

      // Step 3: Rolling retention policy — keep the 7 newest daily backups and prune older files
      const files = fs.readdirSync(backupDir);
      const backupFiles = files
        .filter((f) => f.startsWith('pos_database_backup_') && f.endsWith('.db'))
        .sort();

      if (backupFiles.length > 7) {
        const toDelete = backupFiles.slice(0, backupFiles.length - 7);
        for (const file of toDelete) {
          try {
            fs.unlinkSync(path.resolve(backupDir, file));
            console.log(`[SQLITE] Pruned old backup file: ${file}`);
          } catch (err: any) {
            console.warn(`[SQLITE] Failed to prune backup ${file}:`, err.message);
          }
        }
      }
    } catch (err: any) {
      console.warn('[SQLITE] Backup creation failed non-fatally:', err.message);
    }
  }

  /**
   * Immediately writes a clean, self-contained `VACUUM INTO` snapshot to an external,
   * USB, or cloud-synced directory and persists that directory in `backup_mirror_config.json`
   * so subsequent daily backups also mirror there automatically.
   */
  public mirrorBackupToDir(mirrorDir: string): { success: boolean; targetPath?: string; error?: string } {
    try {
      if (!mirrorDir || !fs.existsSync(mirrorDir)) {
        return { success: false, error: 'Selected external backup folder does not exist or is disconnected.' };
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const targetPath = path.resolve(mirrorDir, `smartsales_backup_${stamp}.db`);
      const escaped = targetPath.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escaped}';`);

      // Remember the mirror target directory so createDailyBackup() can reuse it on future startups
      const dataDir = path.dirname(this.dbPath);
      fs.writeFileSync(
        path.resolve(dataDir, 'backup_mirror_config.json'),
        JSON.stringify({ mirrorDir, updatedAt: new Date().toISOString(), lastMirroredAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );
      return { success: true, targetPath };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to write backup mirror' };
    }
  }

  // ==========================================================================
  // SQL SCHEMA DEFINITION & DEFAULT DATA BOOTSTRAPPING
  // ==========================================================================

  /**
   * Creates all 20 SQLite tables and secondary indexes if they do not exist, then seeds
   * mandatory singleton configurations (metadata, receipt branding, discount security,
   * starter categories, starter discount rules, and the genesis audit log entry).
   *
   * Table Catalog (each operational table stores indexed columns + full JSON in `data`):
   *  1. `metadata`                 — Key-value store for `db_info` version counter and `is_seeded` guard.
   *  2. `products`                 — Inventory catalog (`item_sn` PK; indexed by `item_name`, `status`).
   *  3. `customers`                — Customer directory & credit balances (`customer_id` PK; indexed by `phone`).
   *  4. `suppliers`                — Vendor profiles (`supplier_id` PK).
   *  5. `employees`                — Staff accounts, roles & hashed credentials (`staff_id` PK; indexed by `role`, `username`).
   *  6. `purchase_orders`          — Supplier POs & partial receiving logs (`id` PK).
   *  7. `sales`                    — Live & imported sales (`transaction_id` PK; indexed by `timestamp`, `cashier_id`,
   *                                  `pos_terminal_id`, `customer_id`, `payment_method`, `status`, `invoice_number`,
   *                                  plus `date_key` and `sort_ts` created during auto-migrations).
   *  8. `refunds`                  — Full & partial refund records (`refund_id` PK; indexed by `original_transaction_id`, `date_time`).
   *  9. `audit_logs`               — Immutable operational/security ledger (`id` PK; indexed by `timestamp`, `category`).
   * 10. `cycle_counts`             — Physical stocktake snapshots (`count_id` PK; indexed by `date_time`, `item_sn`).
   * 11. `stock_transfers`          — Inter-store/warehouse stock movements (`transfer_id` PK).
   * 12. `parked_orders`            — Temporarily held POS carts awaiting checkout (`id` PK).
   * 13. `voided_orders`            — Cancelled/abandoned order logs (`void_id` PK; indexed by `voided_at`, `cashier_id`).
   * 14. `pos_terminals`            — Configured card POS terminals & settlement bank accounts (`id` PK).
   * 15. `cash_transfers`           — Cash drawer / POS-to-bank transfer logs (`id` PK; indexed by `cashier_staff_id`).
   * 16. `customer_debt_repayments` — Pay Later settlement receipts (`repayment_id` PK; indexed by `customer_id`, `date_time`).
   * 17. `receipt_settings`         — Store receipt branding & thermal printer config (`id` PK).
   * 18. `discount_settings`        — Manager discount PIN & discount guardrails (`id` PK).
   * 19. `categories`               — Product category definitions (`id` PK).
   * 20. `discount_rules`           — Promotional/bulk/loyalty discount rules (`rule_id` PK).
   */
  private initSchema() {
    // Execute idempotent DDL for all 20 core tables and their lookup indexes
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
        item_sn TEXT PRIMARY KEY,
        item_name TEXT,
        quantity REAL,
        selling_price REAL,
        status TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_products_name ON products(item_name);
      CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);

      CREATE TABLE IF NOT EXISTS customers (
        customer_id TEXT PRIMARY KEY,
        name TEXT,
        phone TEXT,
        balance REAL,
        status TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

      CREATE TABLE IF NOT EXISTS suppliers (
        supplier_id TEXT PRIMARY KEY,
        supplier_name TEXT,
        status TEXT,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS employees (
        staff_id TEXT PRIMARY KEY,
        staff_name TEXT,
        username TEXT,
        role TEXT,
        pin TEXT,
        status TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_employees_role ON employees(role);
      CREATE INDEX IF NOT EXISTS idx_employees_username ON employees(username);

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id TEXT PRIMARY KEY,
        po_number TEXT,
        supplier_id TEXT,
        status TEXT,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sales (
        transaction_id TEXT PRIMARY KEY,
        invoice_number TEXT,
        timestamp TEXT,
        cashier_id TEXT,
        pos_terminal_id TEXT,
        customer_id TEXT,
        final_amount REAL,
        payment_method TEXT,
        status TEXT,
        date_key TEXT,
        sort_ts INTEGER DEFAULT 0,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sales_timestamp ON sales(timestamp);
      CREATE INDEX IF NOT EXISTS idx_sales_cashier ON sales(cashier_id);
      CREATE INDEX IF NOT EXISTS idx_sales_terminal ON sales(pos_terminal_id);
      CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id);
      CREATE INDEX IF NOT EXISTS idx_sales_payment ON sales(payment_method);
      CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status);
      CREATE INDEX IF NOT EXISTS idx_sales_invoice ON sales(invoice_number);

      CREATE TABLE IF NOT EXISTS refunds (
        refund_id TEXT PRIMARY KEY,
        original_transaction_id TEXT,
        item_sn TEXT,
        date_time TEXT,
        staff_id TEXT,
        refund_amount REAL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_refunds_orig_tx ON refunds(original_transaction_id);
      CREATE INDEX IF NOT EXISTS idx_refunds_date ON refunds(date_time);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        timestamp TEXT,
        user_id TEXT,
        action TEXT,
        category TEXT,
        severity TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_audit_category ON audit_logs(category);
      CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_logs(severity);
      CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);

      CREATE TABLE IF NOT EXISTS cycle_counts (
        count_id TEXT PRIMARY KEY,
        date_time TEXT,
        item_sn TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cycle_counts_date ON cycle_counts(date_time);
      CREATE INDEX IF NOT EXISTS idx_cycle_counts_item ON cycle_counts(item_sn);

      CREATE TABLE IF NOT EXISTS stock_transfers (
        transfer_id TEXT PRIMARY KEY,
        date_time TEXT,
        item_sn TEXT,
        status TEXT,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stock_movements (
        movement_id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        item_sn TEXT NOT NULL,
        movement_type TEXT NOT NULL,
        reference_id TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stock_movements_item_ts ON stock_movements(item_sn, timestamp);
      CREATE INDEX IF NOT EXISTS idx_stock_movements_ts ON stock_movements(timestamp);

      CREATE TABLE IF NOT EXISTS parked_orders (
        id TEXT PRIMARY KEY,
        created_at TEXT,
        cashier_id TEXT,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS voided_orders (
        void_id TEXT PRIMARY KEY,
        voided_at TEXT,
        cashier_id TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_voided_date ON voided_orders(voided_at);
      CREATE INDEX IF NOT EXISTS idx_voided_cashier ON voided_orders(cashier_id);

      CREATE TABLE IF NOT EXISTS pos_terminals (
        id TEXT PRIMARY KEY,
        name TEXT,
        type TEXT,
        status TEXT,
        is_default INTEGER,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cash_transfers (
        id TEXT PRIMARY KEY,
        timestamp TEXT,
        cashier_staff_id TEXT,
        amount REAL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cash_transfers_cashier ON cash_transfers(cashier_staff_id);

      CREATE TABLE IF NOT EXISTS customer_debt_repayments (
        repayment_id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        customer_name TEXT,
        amount_paid REAL NOT NULL,
        payment_method TEXT NOT NULL,
        date_time TEXT NOT NULL,
        staff_id TEXT,
        staff_name TEXT,
        previous_balance REAL,
        remaining_balance REAL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_debt_repayments_cust ON customer_debt_repayments(customer_id);
      CREATE INDEX IF NOT EXISTS idx_debt_repayments_date ON customer_debt_repayments(date_time);

      CREATE TABLE IF NOT EXISTS receipt_settings (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS discount_settings (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS discount_rules (
        rule_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        condition_type TEXT NOT NULL,
        threshold_value REAL NOT NULL,
        discount_type TEXT NOT NULL,
        discount_value REAL NOT NULL,
        scope TEXT NOT NULL DEFAULT 'BASKET',
        requires_manager_approval INTEGER NOT NULL DEFAULT 0,
        max_discount_cap REAL,
        is_active INTEGER NOT NULL DEFAULT 1,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    // Seed 1: Ensure global database metadata row (`db_info`) exists for version tracking
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get('db_info') as { value: string } | undefined;
    if (!row) {
      const initialMeta: DatabaseMetadata = {
        version: 1,
        lastUpdated: new Date().toISOString(),
      };
      this.db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?)').run('db_info', JSON.stringify(initialMeta));
    }

    // Seed 2: Ensure default thermal receipt branding configuration exists
    const receiptRow = this.db.prepare('SELECT id FROM receipt_settings WHERE id = ?').get('DEFAULT_RECEIPT_CONFIG');
    if (!receiptRow) {
      this.db.prepare(`
        INSERT INTO receipt_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run('DEFAULT_RECEIPT_CONFIG', JSON.stringify(DEFAULT_RECEIPT_CONFIG), DEFAULT_RECEIPT_CONFIG.updated_at);
    }

    // Seed 3: Ensure default manager discount security policy (PIN hash, cap, floor) exists
    const discountRow = this.db.prepare('SELECT id FROM discount_settings WHERE id = ?').get('DISCOUNT_SECURITY_CONFIG');
    if (!discountRow) {
      this.db.prepare(`
        INSERT INTO discount_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run('DISCOUNT_SECURITY_CONFIG', JSON.stringify(DEFAULT_DISCOUNT_SECURITY_CONFIG), DEFAULT_DISCOUNT_SECURITY_CONFIG.updated_at);
    }

    // Seed 4: Populate starter product categories only when the table is completely empty
    const catCount = (this.db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number }).count;
    if (catCount === 0) {
      const insertCat = this.db.prepare('INSERT INTO categories (id, name, data) VALUES (?, ?, ?)');
      for (const c of DEFAULT_CATEGORIES) {
        insertCat.run(c.id, c.name, JSON.stringify({ ...c, created_at: new Date().toISOString() }));
      }
    }

    // Seed 5: Populate starter management discount rules on fresh DBs, or ensure newer columns exist on upgrades
    const ruleCount = (this.db.prepare('SELECT COUNT(*) as count FROM discount_rules').get() as { count: number }).count;
    if (ruleCount === 0) {
      const insertRule = this.db.prepare(`
        INSERT INTO discount_rules (
          rule_id, name, description, condition_type, threshold_value,
          discount_type, discount_value, scope, requires_manager_approval,
          max_discount_cap, is_active, data, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of DEFAULT_MANAGEMENT_DISCOUNT_RULES) {
        const now = new Date().toISOString();
        const ruleData = { ...r, updated_at: now };
        insertRule.run(
          r.rule_id,
          r.name,
          r.description,
          r.condition_type,
          r.threshold_value,
          r.discount_type,
          r.discount_value,
          r.scope || 'BASKET',
          r.requires_manager_approval ? 1 : 0,
          r.max_discount_cap ?? null,
          r.is_active ? 1 : 0,
          JSON.stringify(ruleData),
          now
        );
      }
    } else {
      // Safe column additions for existing installations upgrading from earlier schema versions
      this.safeAddColumn('discount_rules', 'scope', "TEXT DEFAULT 'BASKET'");
      this.safeAddColumn('discount_rules', 'max_discount_cap', 'REAL');
      this.safeAddColumn('cash_transfers', 'transfer_type', "TEXT DEFAULT 'POS_TO_BANK'");
    }

    // Seed 6: Write the initial genesis audit log block when the ledger is empty so the trail starts cleanly
    try {
      const auditCount = (this.db.prepare('SELECT COUNT(*) as count FROM audit_logs').get() as { count: number }).count;
      if (auditCount === 0) {
        this.addAuditLog({
          id: 'AUDIT-GENESIS-001',
          timestamp: new Date().toISOString(),
          staff_id: 'STAFF-SUPER-001',
          staff_name: 'Boluwatife (Super Admin)',
          role: 'Super Admin',
          category: 'System',
          action: 'SYSTEM_BOOT',
          details: 'Cryptographic immutable audit trail ledger initialized with SQLite WAL engine.',
          severity: 'SUCCESS',
          metadata: { engine: 'SQLite WAL', integrity: 'SHA-256' },
          tamper_hash: 'GENESIS_BLOCK_000000000000'
        });
      }
    } catch {}
  }

  /**
   * Ensures the root Super Admin account (`Boluwatife`) is always present in `employees`
   * so administrators can never be locked out of a fresh or migrated install.
   * If the account already exists, its password/PIN is left untouched to respect user changes.
   */
  private ensureSuperAdmin() {
    try {
      const superAdmin = {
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
      };

      const exists = this.db.prepare("SELECT staff_id FROM employees WHERE LOWER(username) = 'boluwatife'").get();
      if (!exists) {
        this.db.prepare(`
          INSERT INTO employees (staff_id, staff_name, username, role, pin, status, data)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          superAdmin.staff_id,
          superAdmin.staff_name,
          superAdmin.username,
          superAdmin.role,
          superAdmin.pin,
          superAdmin.status,
          JSON.stringify(superAdmin)
        );
        console.log('[SQLITE] Super Admin Boluwatife auto-seeded successfully.');
      } else {
        // Super Admin account already exists; preserve user-configured passwords/PINs
        console.log('[SQLITE] Super Admin Boluwatife already present; preserving existing credentials.');
      }
    } catch {
      // Table will be seeded by autoMigrateFromJson if fresh
    }
  }

  // ==========================================================================
  // ACID TRANSACTIONS, LEGACY JSON SEEDING, FACTORY RESET & VERSIONING
  // ==========================================================================

  /** Re-entrancy flag preventing nested `BEGIN IMMEDIATE` calls from failing inside an active transaction. */
  private inTransaction = false;

  /**
   * Wraps a synchronous callback in an atomic SQLite ACID transaction (`BEGIN IMMEDIATE`).
   * Using `BEGIN IMMEDIATE` acquires the write lock up front so concurrent WAL readers
   * cannot cause mid-transaction lock-upgrade deadlocks. Nested calls execute directly
   * inside the enclosing transaction, and any thrown error triggers an automatic `ROLLBACK`.
   */
  public transaction<T>(fn: () => T): () => T {
    return () => {
      // If already inside an active transaction, run directly as part of the outer unit of work
      if (this.inTransaction) {
        return fn();
      }
      this.inTransaction = true;
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const result = fn();
        this.db.exec('COMMIT;');
        return result;
      } catch (err) {
        // Undo every partial write in this unit of work before propagating the error
        this.db.exec('ROLLBACK;');
        throw err;
      } finally {
        this.inTransaction = false;
      }
    };
  }

  /**
   * Performs a guarded, one-time migration from legacy `pos_database.json` (if present in the
   * data directory) or fallback `seedData.json` on a brand-new database.
   * Skips immediately if `metadata.is_seeded` is already `'true'` or if any operational table
   * already holds records, preventing accidental overwrites of live store data.
   */
  private autoMigrateFromJson(resolvedDataDir: string) {
    // Fast exit if this database was already seeded/initialized on an earlier run
    const seededRow = this.db.prepare("SELECT value FROM metadata WHERE key = 'is_seeded'").get() as { value: string } | undefined;
    if (seededRow && seededRow.value === 'true') {
      return;
    }

    // Safety guard: if sales, products, employees, customers, suppliers, or categories already exist, NEVER overwrite with seed data!
    try {
      const salesCount = (this.db.prepare('SELECT COUNT(*) as count FROM sales').get() as { count: number }).count;
      const productsCount = (this.db.prepare('SELECT COUNT(*) as count FROM products').get() as { count: number }).count;
      const employeesCount = (this.db.prepare('SELECT COUNT(*) as count FROM employees').get() as { count: number }).count;
      const customersCount = (this.db.prepare('SELECT COUNT(*) as count FROM customers').get() as { count: number }).count;
      const suppliersCount = (this.db.prepare('SELECT COUNT(*) as count FROM suppliers').get() as { count: number }).count;
      const categoriesCount = (this.db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number }).count;
      if (salesCount > 0 || productsCount > 0 || employeesCount > 1 || customersCount > 0 || suppliersCount > 0 || categoriesCount > 0) {
        console.log(`[SQLITE] Database already contains records (Sales: ${salesCount}, Products: ${productsCount}, Staff: ${employeesCount}). Skipping JSON auto-migration.`);
        this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('is_seeded', 'true')").run();
        return;
      }
    } catch {
      // If tables don't exist yet, proceed with normal initialization
    }

    console.log('[SQLITE] Fresh database detected. Checking for JSON source data to migrate...');
    const jsonDbPath = path.resolve(resolvedDataDir, 'pos_database.json');
    const seedPath = process.env.POS_SEED_FILE || path.resolve(process.cwd(), 'src', 'data', 'seedData.json');

    let sourceData: any = null;

    // Prefer upgrading from a legacy pos_database.json file if one exists in the data folder
    if (fs.existsSync(jsonDbPath)) {
      try {
        console.log(`[SQLITE] Migrating data from existing JSON file: ${jsonDbPath}`);
        sourceData = JSON.parse(fs.readFileSync(jsonDbPath, 'utf-8'));
      } catch (e: any) {
        console.warn('[SQLITE] Failed reading pos_database.json, falling back to seedData:', e.message);
      }
    }

    // Fall back to starter seedData.json when no legacy JSON database was loaded
    if (!sourceData && fs.existsSync(seedPath)) {
      try {
        console.log(`[SQLITE] Seeding database from: ${seedPath}`);
        sourceData = JSON.parse(fs.readFileSync(seedPath, 'utf-8'));
      } catch (e: any) {
        console.warn('[SQLITE] Failed reading seedData.json:', e.message);
      }
    }

    if (sourceData) {
      this.importSnapshot(sourceData);
      console.log('[SQLITE] Migration complete! All records securely stored in SQLite.');
    }

    // Mark database as initialized/seeded so future restarts do not overwrite custom data or empty catalogs
    this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('is_seeded', 'true')").run();
  }

  /**
   * Secure Factory Data Reset executed strictly by Super Admin inside one atomic transaction.
   * Wipes all operational and transactional tables (sales, refunds, products, customers,
   * customer_debt_repayments, suppliers, purchase_orders, audit_logs, cycle_counts,
   * stock_transfers, parked_orders, voided_orders, cash_transfers, pos_terminals,
   * categories, discount_rules, discount_settings, receipt_settings).
   * Restores clean default receipt branding (logo_base64: null), discount settings,
   * starter categories, and starter discount rules.
   * Removes all employees except Super Admin (Boluwatife), resets Super Admin credentials
   * to standard defaults, records an ALERT security audit log, bumps version, and marks seeded.
   */
  public factoryReset(): { version: number; lastUpdated: string } {
    const defaultReceiptConfig = {
      ...DEFAULT_RECEIPT_CONFIG,
      updated_at: new Date().toISOString(),
      updated_by_staff_name: 'Boluwatife (Super Admin)',
    };

    const superAdmin = {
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
    };

    const initialAuditLog = {
      id: `AUD-RESET-${Date.now()}`,
      timestamp: new Date().toISOString(),
      user_id: superAdmin.staff_id,
      action: 'FACTORY_DATA_RESET',
      category: 'Security',
      severity: 'ALERT',
      data: JSON.stringify({
        id: `AUD-RESET-${Date.now()}`,
        timestamp: new Date().toISOString(),
        staff_id: superAdmin.staff_id,
        staff_name: superAdmin.staff_name,
        role: superAdmin.role,
        category: 'Security',
        action: 'FACTORY_DATA_RESET',
        details: 'System Factory Data Reset completed. All operational data purged. Clean state restored.',
        severity: 'ALERT',
      }),
    };

    return this.transaction(() => {
      // 1. Wipe all operational, transactional, inventory, customer, purchasing, transfer, and audit data
      this.db.exec(`
        DELETE FROM sales;
        DELETE FROM refunds;
        DELETE FROM products;
        DELETE FROM customers;
        DELETE FROM customer_debt_repayments;
        DELETE FROM suppliers;
        DELETE FROM purchase_orders;
        DELETE FROM cycle_counts;
        DELETE FROM stock_transfers;
        DELETE FROM parked_orders;
        DELETE FROM voided_orders;
        DELETE FROM cash_transfers;
        DELETE FROM categories;
        DELETE FROM discount_rules;
        DELETE FROM discount_settings;
        DELETE FROM receipt_settings;
        DELETE FROM pos_terminals;
        DELETE FROM audit_logs;
        DELETE FROM stock_movements;
      `);

      // 2. Insert clean receipt branding config (wipes custom logo completely)
      this.db.prepare(`
        INSERT INTO receipt_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run(defaultReceiptConfig.id, JSON.stringify(defaultReceiptConfig), defaultReceiptConfig.updated_at);

      // Re-seed default discount security settings
      this.db.prepare(`
        INSERT INTO discount_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run('DISCOUNT_SECURITY_CONFIG', JSON.stringify(DEFAULT_DISCOUNT_SECURITY_CONFIG), DEFAULT_DISCOUNT_SECURITY_CONFIG.updated_at);

      // Re-seed default product categories
      const insertCat = this.db.prepare('INSERT INTO categories (id, name, data) VALUES (?, ?, ?)');
      for (const c of DEFAULT_CATEGORIES) {
        insertCat.run(c.id, c.name, JSON.stringify({ ...c, created_at: new Date().toISOString() }));
      }

      // Re-seed default management discount rules
      const insertRule = this.db.prepare(`
        INSERT INTO discount_rules (
          rule_id, name, description, condition_type, threshold_value,
          discount_type, discount_value, scope, requires_manager_approval,
          max_discount_cap, is_active, data, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of DEFAULT_MANAGEMENT_DISCOUNT_RULES) {
        const now = new Date().toISOString();
        const ruleData = { ...r, updated_at: now };
        insertRule.run(
          r.rule_id,
          r.name,
          r.description,
          r.condition_type,
          r.threshold_value,
          r.discount_type,
          r.discount_value,
          r.scope || 'BASKET',
          r.requires_manager_approval ? 1 : 0,
          r.max_discount_cap ?? null,
          r.is_active ? 1 : 0,
          JSON.stringify(ruleData),
          now
        );
      }

      // 3. Purge all employees EXCEPT Super Admin Boluwatife
      this.db.exec(`DELETE FROM employees WHERE LOWER(username) != 'boluwatife';`);

      // 4. Ensure Boluwatife is present with clean standard credentials
      const exists = this.db.prepare("SELECT staff_id FROM employees WHERE LOWER(username) = 'boluwatife'").get();
      if (!exists) {
        this.db.prepare(`
          INSERT INTO employees (staff_id, staff_name, username, role, pin, status, data)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          superAdmin.staff_id,
          superAdmin.staff_name,
          superAdmin.username,
          superAdmin.role,
          superAdmin.pin,
          superAdmin.status,
          JSON.stringify(superAdmin)
        );
      } else {
        this.db.prepare(`
          UPDATE employees 
          SET staff_name = ?, pin = ?, status = 'Active', data = ?
          WHERE LOWER(username) = 'boluwatife'
        `).run(superAdmin.staff_name, superAdmin.pin, JSON.stringify(superAdmin));
      }

      // 5. Insert audit log for the factory reset
      this.db.prepare(`
        INSERT INTO audit_logs (id, timestamp, user_id, action, category, severity, data)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        initialAuditLog.id,
        initialAuditLog.timestamp,
        initialAuditLog.user_id,
        initialAuditLog.action,
        initialAuditLog.category,
        initialAuditLog.severity,
        initialAuditLog.data
      );

      // 6. Touch metadata version & ensure marked as seeded
      const now = new Date().toISOString();
      const meta = this.getMetadata();
      meta.version = (meta.version || 0) + 1;
      meta.lastUpdated = now;
      this.db.prepare("UPDATE metadata SET value = ? WHERE key = 'db_info'").run(JSON.stringify(meta));
      this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('is_seeded', 'true')").run();

      console.log(`[SQLITE] Strict Factory Data Reset executed successfully. Version bumped to ${meta.version}`);
      return { version: meta.version, lastUpdated: now };
    })();
  }

  /**
   * Reads the current database metadata (`version` and `lastUpdated`) from `metadata.db_info`.
   * Falls back to `{ version: 1, lastUpdated: <now> }` if the row is somehow absent.
   */
  public getMetadata(): DatabaseMetadata {
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get('db_info') as { value: string } | undefined;
    if (row) {
      return JSON.parse(row.value);
    }
    return { version: 1, lastUpdated: new Date().toISOString() };
  }

  /**
   * Increments the global database revision number and refreshes `lastUpdated` after any mutation.
   * Frontend terminals poll or compare this version to know when to re-sync state.
   * When `suppressVersionTouch` is enabled (inside bulk batch imports), returns the current
   * version without issuing redundant UPDATE statements per row.
   */
  public touchVersion(): number {
    if (this.suppressVersionTouch) {
      return this.getMetadata().version || 1;
    }
    const meta = this.getMetadata();
    meta.version = (meta.version || 0) + 1;
    meta.lastUpdated = new Date().toISOString();
    this.db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run(JSON.stringify(meta), 'db_info');
    return meta.version;
  }

  // ==========================================================================
  // GENERIC TABLE READERS & CORE CATALOG CRUD
  // ==========================================================================

  /**
   * Retrieves all records from a given table as parsed domain objects.
   * Applies table-specific chronological sorting and backward-compatibility normalization
   * for `sales`, `refunds`, `audit_logs`, `cycle_counts`, and `voided_orders`, while
   * silently dropping malformed JSON rows so a single corrupt row cannot crash hydration.
   */
  public getTable<T = any>(tableName: string): T[] {
    // Sales: sort newest-first using normalized epoch `sort_ts` and ensure both `date_time` and `timestamp` are populated
    if (tableName === 'sales') {
      const rows = this.db.prepare('SELECT timestamp, data FROM sales ORDER BY sort_ts DESC, rowid DESC').all() as Array<{ timestamp: string; data: string }>;
      return rows.map(r => {
        try {
          const item = JSON.parse(r.data);
          if (!item.date_time && r.timestamp) {
            item.date_time = r.timestamp;
          }
          if (!item.timestamp && (item.date_time || r.timestamp)) {
            item.timestamp = item.date_time || r.timestamp;
          }
          return item as T;
        } catch {
          return null as any;
        }
      }).filter(Boolean);
    }

    // Refunds: sort newest-first by `date_time` and keep `date_time`/`timestamp` aligned
    if (tableName === 'refunds') {
      const rows = this.db.prepare('SELECT date_time, data FROM refunds ORDER BY date_time DESC, rowid DESC').all() as Array<{ date_time: string; data: string }>;
      return rows.map(r => {
        try {
          const item = JSON.parse(r.data);
          if (!item.date_time && r.date_time) {
            item.date_time = r.date_time;
          }
          if (!item.timestamp && (item.date_time || r.date_time)) {
            item.timestamp = item.date_time || r.date_time;
          }
          return item as T;
        } catch {
          return null as any;
        }
      }).filter(Boolean);
    }

    // Audit logs: read newest-first and normalize legacy role, severity (LOW/MEDIUM/HIGH), category, and hash fields
    if (tableName === 'audit_logs') {
      // Cap live snapshot hydration to the most recent 500 audit records so app startup and /api/db
      // stay fast even with 100,000+ historical audit entries; full history is queried via /api/audit-logs.
      const rows = this.db.prepare('SELECT data FROM audit_logs ORDER BY rowid DESC LIMIT 500').all() as Array<{ data: string }>;
      return rows.map(r => {
        try {
          const item = JSON.parse(r.data);
          if (!item.role) item.role = item.staff_role || 'Manager';
          if (!item.tamper_hash) item.tamper_hash = item.hash || `LEGACY_HASH_${item.id || Date.now()}`;
          if (!item.details) item.details = '';
          if (!item.action) item.action = 'OPERATION_LOGGED';
          if (!item.staff_name) item.staff_name = item.staff_id || 'Staff';
          if (!item.severity) item.severity = 'INFO';
          if (item.severity === 'LOW') item.severity = 'INFO';
          if (item.severity === 'MEDIUM') item.severity = 'WARNING';
          if (item.severity === 'HIGH') item.severity = 'ALERT';
          if (item.category === 'SALES') item.category = 'Sales';
          if (item.category === 'REFUNDS') item.category = 'Refunds';
          if (item.category === 'CUSTOMERS') item.category = 'Customer';
          return item as T;
        } catch {
          return null as any;
        }
      }).filter(Boolean);
    }

    // Cycle counts: sort newest-first and backfill missing `date_time` from the indexed column
    if (tableName === 'cycle_counts') {
      const ccRows = this.db.prepare('SELECT date_time, data FROM cycle_counts ORDER BY date_time DESC, rowid DESC').all() as Array<{ date_time: string; data: string }>;
      return ccRows.map(r => {
        try {
          const item = JSON.parse(r.data);
          if (!item.date_time && r.date_time) item.date_time = r.date_time;
          return item as T;
        } catch {
          return null as any;
        }
      }).filter(Boolean);
    }

    // Voided orders: sort newest-first by `voided_at`
    if (tableName === 'voided_orders') {
      const vRows = this.db.prepare('SELECT data FROM voided_orders ORDER BY voided_at DESC, rowid DESC').all() as Array<{ data: string }>;
      return vRows.map(r => {
        try {
          return JSON.parse(r.data) as T;
        } catch {
          return null as any;
        }
      }).filter(Boolean);
    }

    // Generic fallback for all remaining tables (products, customers, suppliers, employees, etc.)
    const rows = this.db.prepare(`SELECT data FROM ${tableName}`).all() as Array<{ data: string }>;
    return rows.map(r => {
      try {
        return JSON.parse(r.data) as T;
      } catch {
        return null as any;
      }
    }).filter(Boolean);
  }

  /**
   * Retrieves and JSON-parses a single record by its primary-key column value,
   * returning `null` if no matching row exists.
   */
  public getById<T = any>(tableName: string, pkColumn: string, id: string): T | null {
    const row = this.db.prepare(`SELECT data FROM ${tableName} WHERE ${pkColumn} = ?`).get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  /**
   * Inserts or updates a product in `products`, keeping indexed scalar columns
   * (`item_name`, `quantity`, `selling_price`, `status`) synchronized with the full JSON payload,
   * then bumps the database version.
   */
  public upsertProduct(product: any) {
    const stmt = this.db.prepare(`
      INSERT INTO products (item_sn, item_name, quantity, selling_price, status, data)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(item_sn) DO UPDATE SET
        item_name = excluded.item_name,
        quantity = excluded.quantity,
        selling_price = excluded.selling_price,
        status = excluded.status,
        data = excluded.data
    `);
    stmt.run(
      product.item_sn,
      product.item_name || '',
      Number(product.quantity) || 0,
      Number(product.selling_price) || 0,
      product.status || 'Active',
      JSON.stringify(product)
    );
    this.touchVersion();
  }

  /**
   * Permanently deletes a product by its serial/SKU (`item_sn`) and bumps the database version.
   */
  public deleteProduct(item_sn: string) {
    this.db.prepare('DELETE FROM products WHERE item_sn = ?').run(item_sn);
    this.touchVersion();
  }

  /**
   * Inserts or updates a customer in `customers`, auto-generating a `CUST-*` ID when omitted
   * and keeping both `id` and `customer_id` aliases synchronized inside the stored JSON.
   */
  public upsertCustomer(customer: any) {
    const id = customer.id || customer.customer_id || `CUST-${Date.now()}`;
    customer.id = id;
    customer.customer_id = id;
    const stmt = this.db.prepare(`
      INSERT INTO customers (customer_id, name, phone, balance, status, data)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(customer_id) DO UPDATE SET
        name = excluded.name,
        phone = excluded.phone,
        balance = excluded.balance,
        status = excluded.status,
        data = excluded.data
    `);
    stmt.run(
      id,
      customer.name || '',
      customer.phone || customer.phone_number || '',
      Number(customer.balance) || 0,
      customer.status || 'Active',
      JSON.stringify(customer)
    );
    this.touchVersion();
  }

  /**
   * Inserts or updates a vendor in `suppliers`, normalizing `supplier_id`/`id` aliases
   * and bumping the database version.
   */
  public upsertSupplier(supplier: any) {
    const id = supplier.supplier_id || supplier.id || `SUP-${Date.now()}`;
    supplier.supplier_id = id;
    supplier.id = id;
    const stmt = this.db.prepare(`
      INSERT INTO suppliers (supplier_id, supplier_name, status, data)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(supplier_id) DO UPDATE SET
        supplier_name = excluded.supplier_name,
        status = excluded.status,
        data = excluded.data
    `);
    stmt.run(
      id,
      supplier.supplier_name || supplier.name || '',
      supplier.status || 'Active',
      JSON.stringify(supplier)
    );
    this.touchVersion();
  }

  /**
   * Permanently removes a supplier record by `supplier_id` and bumps the database version.
   */
  public deleteSupplier(supplier_id: string) {
    this.db.prepare('DELETE FROM suppliers WHERE supplier_id = ?').run(supplier_id);
    this.touchVersion();
  }

  /**
   * Permanently removes a customer record by `customer_id` and bumps the database version.
   */
  public deleteCustomer(customer_id: string) {
    this.db.prepare('DELETE FROM customers WHERE customer_id = ?').run(customer_id);
    this.touchVersion();
  }

  /**
   * Inserts or updates a staff account in `employees` (including role, username, and hashed PIN).
   * Also marks `metadata.is_seeded = 'true'` so creating real staff manually prevents any
   * future restart from overwriting accounts with seed data.
   */
  public upsertEmployee(employee: any) {
    const id = employee.staff_id || employee.id || `STAFF-${Date.now()}`;
    employee.staff_id = id;
    employee.id = id;
    const stmt = this.db.prepare(`
      INSERT INTO employees (staff_id, staff_name, username, role, pin, status, data)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(staff_id) DO UPDATE SET
        staff_name = excluded.staff_name,
        username = excluded.username,
        role = excluded.role,
        pin = excluded.pin,
        status = excluded.status,
        data = excluded.data
    `);
    stmt.run(
      id,
      employee.staff_name || '',
      employee.username || '',
      employee.role || 'Cashier',
      employee.pin || '',
      employee.status || 'Active',
      JSON.stringify(employee)
    );
    this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('is_seeded', 'true')").run();
    this.touchVersion();
  }

  /**
   * Permanently removes a staff account by `staff_id` and bumps the database version.
   */
  public deleteEmployee(staff_id: string) {
    this.db.prepare('DELETE FROM employees WHERE staff_id = ?').run(staff_id);
    this.touchVersion();
  }

  /**
   * Inserts or updates a supplier purchase order in `purchase_orders`.
   * Automatically upgrades legacy single-item PO payloads into the normalized multi-item
   * `items[]` format, computes per-item and aggregate pending/received quantities (rounded to
   * 3 decimal places for fractional weights), ensures `receiving_history` exists, and bumps version.
   */
  public upsertPurchaseOrder(po: any) {
    const id = po.id || po.po_id || po.po_number || `PO-${Date.now()}`;
    po.id = id;
    po.po_id = id;

    // Normalize legacy single-item POs into the current multi-item array schema
    if (!Array.isArray(po.items) || po.items.length === 0) {
      const ord = Number(po.quantity_ordered) || 0;
      const rec = po.status === 'RECEIVED' ? ord : (Number(po.quantity_received) || 0);
      const uCost = Number(po.unit_cost) || 0;
      po.items = [{
        item_sn: po.item_sn || 'ITEM-DEFAULT',
        item_name: po.item_name || po.item_sn || 'Stock Item',
        quantity_ordered: ord,
        quantity_received: rec,
        quantity_pending: Math.max(0, Math.round((ord - rec) * 1000) / 1000),
        unit_cost: uCost,
        total_cost: Number(po.total_cost) || Math.round(ord * uCost * 100) / 100,
      }];
    } else {
      // Normalize each line item's ordered, received, pending, and total cost values
      po.items = po.items.map((it: any) => {
        const ord = Number(it.quantity_ordered) || 0;
        const rec = Number(it.quantity_received) || 0;
        const uCost = Number(it.unit_cost) || 0;
        return {
          ...it,
          quantity_ordered: ord,
          quantity_received: rec,
          quantity_pending: Math.max(0, Math.round((ord - rec) * 1000) / 1000),
          unit_cost: uCost,
          total_cost: Number(it.total_cost) || Math.round(ord * uCost * 100) / 100,
        };
      });
    }

    // Recalculate top-level aggregate quantities and total cost from line items
    po.quantity_ordered = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_ordered) || 0), 0);
    po.quantity_received = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_received) || 0), 0);
    po.quantity_pending = Math.max(0, Math.round((po.quantity_ordered - po.quantity_received) * 1000) / 1000);
    po.total_cost = po.items.reduce((sum: number, it: any) => sum + (Number(it.total_cost) || 0), 0);

    // Guarantee a receiving_history array for partial-delivery audit logs
    if (!Array.isArray(po.receiving_history)) {
      po.receiving_history = [];
    }

    const stmt = this.db.prepare(`
      INSERT INTO purchase_orders (id, po_number, supplier_id, status, data)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        po_number = excluded.po_number,
        supplier_id = excluded.supplier_id,
        status = excluded.status,
        data = excluded.data
    `);
    stmt.run(id, po.po_number || po.po_id || '', po.supplier_id || '', po.status || 'PENDING', JSON.stringify(po));
    this.touchVersion();
  }

  /**
   * Permanently removes a purchase order by its primary key `id` and bumps the database version.
   */
  public deletePurchaseOrder(id: string) {
    this.db.prepare('DELETE FROM purchase_orders WHERE id = ?').run(id);
    this.touchVersion();
    return { success: true };
  }

  /**
   * Atomically commits a Purchase Order goods receipt (stock increments + updated PO state +
   * optional audit log) inside a single SQLite WAL transaction so a mid-flight crash or retry
   * can never leave inventory incremented without the PO receiving_history updated.
   */
  public receivePurchaseOrder(
    targetPo: any,
    updatedProducts: any[],
    auditEntry?: any
  ) {
    const runTransaction = this.transaction(() => {
      const effectiveTs = new Date().toISOString();
      for (const prod of updatedProducts) {
        if (!prod || !prod.item_sn) continue;
        const existingRow = this.db.prepare('SELECT quantity FROM products WHERE item_sn = ?').get(prod.item_sn) as { quantity: number } | undefined;
        const openingBal = Math.round((Number(existingRow?.quantity) || 0) * 1000) / 1000;
        const closingBal = Math.round((Number(prod.quantity) || 0) * 1000) / 1000;
        const addedQty = Math.round((closingBal - openingBal) * 1000) / 1000;
        this.upsertProduct(prod);
        if (addedQty > 0) {
          this.addStockMovement({
            timestamp: effectiveTs,
            item_sn: prod.item_sn,
            item_name: prod.item_name || prod.item_sn,
            movement_type: 'PURCHASE_RECEIPT',
            reference_id: targetPo?.po_id || targetPo?.id || 'PO-RECEIPT',
            opening_balance: openingBal,
            additions: addedQty,
            stock_sold: 0,
            other_deductions: 0,
            returns_added: 0,
            closing_balance: closingBal,
            unit: prod.product_measure_unit || 'units',
            staff_id: auditEntry?.staff_id || auditEntry?.user_id || '',
            staff_name: auditEntry?.staff_name || '',
            notes: `Goods received from Purchase Order ${targetPo?.po_id || targetPo?.id || ''}`,
          });
        }
      }
      this.upsertPurchaseOrder(targetPo);
      if (auditEntry) {
        this.addAuditLog(auditEntry);
      }
    });
    runTransaction();
    this.touchVersion();
    return { success: true };
  }

  // ==========================================================================
  // BULK IMPORT & MIGRATION HELPERS
  // ==========================================================================

  /**
   * Creates an on-demand tagged point-in-time safety backup (`VACUUM INTO`) inside the
   * local `backups/` directory prior to bulk imports or data migrations so operators can
   * easily recover if imported data needs to be rolled back.
   */
  public createMigrationBackup(tag: string = 'migration'): string | null {
    try {
      const backupDir = path.resolve(path.dirname(this.dbPath), 'backups');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.resolve(backupDir, `pos_database_pre_${tag}_${timestamp}.db`);
      const escapedPath = backupPath.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escapedPath}';`);
      console.log(`[SQLITE] Migration point-in-time snapshot created: ${backupPath}`);
      return backupPath;
    } catch (err: any) {
      console.warn('[SQLITE] Pre-migration snapshot warning:', err.message);
      return null;
    }
  }

  /**
   * Bulk-imports or updates customers inside a single atomic transaction.
   * Deduplicates against existing records by `customer_id` or non-empty `phone`, normalizes
   * legacy field aliases (`full_name`/`name`, `phone_number`/`phone`), skips rows missing
   * both name and phone, and captures per-row errors in `errors` without aborting valid rows.
   */
  public bulkUpsertCustomers(customers: any[], options: { updateExisting?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      const failedRows: Array<{ index: number; identifier: string; error: string }> = [];

      // Prepare lookup, insert, and update statements once outside the loop for maximum batch speed
      const stmtCheck = this.db.prepare("SELECT customer_id FROM customers WHERE customer_id = ? OR (phone != '' AND phone = ?)");
      const stmtInsert = this.db.prepare(`
        INSERT OR IGNORE INTO customers (customer_id, name, phone, balance, status, data)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const stmtUpdate = this.db.prepare(`
        UPDATE customers SET
          name = ?,
          phone = ?,
          balance = ?,
          status = ?,
          data = ?
        WHERE customer_id = ?
      `);

      for (let i = 0; i < customers.length; i++) {
        const customer = customers[i];
        if (!customer) continue;
        try {
          // Validate required identity fields and normalize name/phone aliases
          const phone = String(customer.phone || customer.phone_number || '').trim();
          const name = String(customer.full_name || customer.name || '').trim();
          if (!name && !phone) {
            failedRows.push({ index: i + 1, identifier: 'Empty Row', error: 'Missing both name and phone' });
            continue;
          }

          const id = customer.customer_id || customer.id || `CUST-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`;
          customer.customer_id = id;
          customer.id = id;
          customer.full_name = name;
          customer.name = name;
          customer.phone_number = phone;
          customer.phone = phone;

          const balanceNum = Number(customer.balance) || 0;
          customer.balance = balanceNum;

          // Match existing customer by ID or phone number to prevent duplicate customer profiles
          const existingRow = stmtCheck.get(id, phone) as { customer_id: string } | undefined;

          if (existingRow) {
            if (updateExisting) {
              const targetId = existingRow.customer_id;
              customer.customer_id = targetId;
              customer.id = targetId;
              stmtUpdate.run(
                name,
                phone,
                balanceNum,
                customer.status || 'Active',
                JSON.stringify(customer),
                targetId
              );
              updated++;
            }
          } else {
            stmtInsert.run(
              id,
              name,
              phone,
              balanceNum,
              customer.status || 'Active',
              JSON.stringify(customer)
            );
            inserted++;
          }
        } catch (rowErr: any) {
          console.error(`[SQLITE] bulkUpsertCustomers row ${i + 1} failed:`, rowErr.message);
          failedRows.push({
            index: i + 1,
            identifier: String(customer?.full_name || customer?.customer_id || `Row ${i + 1}`),
            error: rowErr.message || 'Row insert failed',
          });
        }
      }

      this.touchVersion();
      return { count: inserted + updated, inserted, updated, failed: failedRows.length, errors: failedRows };
    })();
  }

  /**
   * Bulk-imports or updates suppliers inside a single atomic transaction.
   * Deduplicates by `supplier_id` or case-insensitive `supplier_name`, rejects rows with
   * blank names into `errors`, and bumps the database version once at completion.
   */
  public bulkUpsertSuppliers(suppliers: any[], options: { updateExisting?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      const failedRows: Array<{ index: number; identifier: string; error: string }> = [];

      // Prepare statements once for the entire batch
      const stmtCheck = this.db.prepare("SELECT supplier_id FROM suppliers WHERE supplier_id = ? OR (supplier_name != '' AND LOWER(supplier_name) = LOWER(?))");
      const stmtInsert = this.db.prepare(`
        INSERT OR IGNORE INTO suppliers (supplier_id, supplier_name, status, data)
        VALUES (?, ?, ?, ?)
      `);
      const stmtUpdate = this.db.prepare(`
        UPDATE suppliers SET
          supplier_name = ?,
          status = ?,
          data = ?
        WHERE supplier_id = ?
      `);

      for (let i = 0; i < suppliers.length; i++) {
        const supplier = suppliers[i];
        if (!supplier) continue;
        try {
          const name = String(supplier.supplier_name || supplier.name || '').trim();
          if (!name) {
            failedRows.push({ index: i + 1, identifier: 'Empty Row', error: 'Missing supplier name' });
            continue;
          }

          const id = supplier.supplier_id || supplier.id || `SUP-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`;
          supplier.supplier_id = id;
          supplier.id = id;
          supplier.supplier_name = name;
          supplier.name = name;

          // Match existing vendor by ID or case-insensitive name to avoid duplicates
          const existingRow = stmtCheck.get(id, name) as { supplier_id: string } | undefined;

          if (existingRow) {
            if (updateExisting) {
              const targetId = existingRow.supplier_id;
              supplier.supplier_id = targetId;
              supplier.id = targetId;
              stmtUpdate.run(
                name,
                supplier.status || 'Active',
                JSON.stringify(supplier),
                targetId
              );
              updated++;
            }
          } else {
            stmtInsert.run(
              id,
              name,
              supplier.status || 'Active',
              JSON.stringify(supplier)
            );
            inserted++;
          }
        } catch (rowErr: any) {
          console.error(`[SQLITE] bulkUpsertSuppliers row ${i + 1} failed:`, rowErr.message);
          failedRows.push({
            index: i + 1,
            identifier: String(supplier?.supplier_name || supplier?.supplier_id || `Row ${i + 1}`),
            error: rowErr.message || 'Row insert failed',
          });
        }
      }

      this.touchVersion();
      return { count: inserted + updated, inserted, updated, failed: failedRows.length, errors: failedRows };
    })();
  }

  /**
   * Bulk-imports or updates supplier purchase orders inside one atomic transaction.
   * Deduplicates by `id` or `po_number`, upgrades single-item POs to the multi-item format,
   * recalculates totals/pending quantities, and—when `options.updateInventory` is true and a
   * PO has status `RECEIVED`—adds received line-item quantities back onto `products`.
   */
  public bulkUpsertPurchaseOrders(orders: any[], options: { updateExisting?: boolean; updateInventory?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    const updateInventory = options.updateInventory ?? false;

    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      let stockAdjustedItems = 0;

      // Prepare PO lookup/write statements (and optional product stock statements if inventory sync is requested)
      const stmtCheck = this.db.prepare('SELECT id FROM purchase_orders WHERE id = ? OR po_number = ?');
      const stmtInsert = this.db.prepare(`
        INSERT OR IGNORE INTO purchase_orders (id, po_number, supplier_id, status, data)
        VALUES (?, ?, ?, ?, ?)
      `);
      const stmtUpdate = this.db.prepare(`
        UPDATE purchase_orders SET
          po_number = ?,
          supplier_id = ?,
          status = ?,
          data = ?
        WHERE id = ?
      `);

      const stmtGetProd = updateInventory ? this.db.prepare('SELECT data FROM products WHERE item_sn = ?') : null;
      const stmtUpdateProd = updateInventory ? this.db.prepare('UPDATE products SET quantity = ?, data = ? WHERE item_sn = ?') : null;

      const failedRows: Array<{ index: number; identifier: string; error: string }> = [];
      for (let i = 0; i < orders.length; i++) {
        const po = orders[i];
        if (!po) continue;
        try {
        const id = po.id || po.po_id || po.po_number || `PO-${Date.now()}-${i}-${Math.floor(Math.random() * 1000)}`;
        const poNum = po.po_number || po.po_id || id;
        po.id = id;
        po.po_id = id;
        po.po_number = poNum;

        // Multi-item normalization: convert single-item records or clean existing line items
        if (!Array.isArray(po.items) || po.items.length === 0) {
          const ord = Number(po.quantity_ordered) || 0;
          const rec = po.status === 'RECEIVED' ? ord : (Number(po.quantity_received) || 0);
          const uCost = Number(po.unit_cost) || 0;
          po.items = [{
            item_sn: po.item_sn || 'ITEM-DEFAULT',
            item_name: po.item_name || po.item_sn || 'Stock Item',
            quantity_ordered: ord,
            quantity_received: rec,
            quantity_pending: Math.max(0, Math.round((ord - rec) * 1000) / 1000),
            unit_cost: uCost,
            total_cost: Number(po.total_cost) || Math.round(ord * uCost * 100) / 100,
          }];
        } else {
          po.items = po.items.map((it: any) => {
            const ord = Number(it.quantity_ordered) || 0;
            const rec = Number(it.quantity_received) || 0;
            const uCost = Number(it.unit_cost) || 0;
            return {
              ...it,
              quantity_ordered: ord,
              quantity_received: rec,
              quantity_pending: Math.max(0, Math.round((ord - rec) * 1000) / 1000),
              unit_cost: uCost,
              total_cost: Number(it.total_cost) || Math.round(ord * uCost * 100) / 100,
            };
          });
        }

        // Recompute header-level quantity and cost rollups from normalized line items
        po.quantity_ordered = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_ordered) || 0), 0);
        po.quantity_received = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_received) || 0), 0);
        po.quantity_pending = Math.max(0, Math.round((po.quantity_ordered - po.quantity_received) * 1000) / 1000);
        po.total_cost = po.items.reduce((sum: number, it: any) => sum + (Number(it.total_cost) || 0), 0);

        if (!Array.isArray(po.receiving_history)) {
          po.receiving_history = [];
        }

        // Resolve duplicates by PO ID or PO number
        const existingRow = stmtCheck.get(id, poNum) as { id: string } | undefined;

        if (existingRow) {
          if (updateExisting) {
            const targetId = existingRow.id;
            po.id = targetId;
            po.po_id = targetId;
            stmtUpdate.run(
              poNum,
              po.supplier_id || '',
              po.status || 'PENDING',
              JSON.stringify(po),
              targetId
            );
            updated++;
          }
        } else {
          stmtInsert.run(
            id,
            poNum,
            po.supplier_id || '',
            po.status || 'PENDING',
            JSON.stringify(po)
          );
          inserted++;
        }

        // Optional inventory top-up: if requested and PO is already RECEIVED, increment product stock
        if (updateInventory && stmtGetProd && stmtUpdateProd && po.status === 'RECEIVED') {
          for (const it of po.items) {
            if (it.item_sn && it.quantity_received > 0) {
              const prodRow = stmtGetProd.get(it.item_sn) as { data: string } | undefined;
              if (prodRow) {
                try {
                  const pData = JSON.parse(prodRow.data);
                  const newQty = Math.round(((Number(pData.quantity) || 0) + it.quantity_received) * 1000) / 1000;
                  pData.quantity = newQty;
                  stmtUpdateProd.run(newQty, JSON.stringify(pData), it.item_sn);
                  stockAdjustedItems++;
                } catch {}
              }
            }
          }
        }
        } catch (rowErr: any) {
          console.error(`[SQLITE] bulkUpsertPurchaseOrders row ${i + 1} failed:`, rowErr.message);
          failedRows.push({
            index: i + 1,
            identifier: String(po?.po_number || po?.po_id || `PO Row ${i + 1}`),
            error: rowErr.message || 'PO row insert failed',
          });
        }
      }

      this.touchVersion();
      return { count: inserted + updated, inserted, updated, stockAdjustedItems, failed: failedRows.length, errors: failedRows };
    })();
  }

  // ==========================================================================
  // SALES RECORDING, QUERYING & HISTORICAL IMPORTS
  // ==========================================================================

  /**
   * Records a live POS sale atomically across `sales`, `products`, and `customers` in a single
   * SQLite WAL transaction so inventory and customer debt can never drift out of sync on crash.
   *
   * Transaction steps:
   *  1. Normalize `date_time`/`timestamp` and compute indexed `date_key`/`sort_ts`, then upsert `sales`.
   *  2. Deduct each sold line item's quantity in base units (applying `conversion_factor` for bulk packs).
   *  3. Update registered customer spend/visit counters and, for Credit/Pay Later sales, increment
   *     the customer's owed `balance` and prepend an `UNPAID` entry to `credit_history`.
   *  4. Commit and bump the global database version.
   */
  public recordSale(transaction: any) {
    const runTransaction = this.transaction(() => {
      // 1. Ensure date_time and timestamp are always synchronized, then derive indexed date_key/sort_ts
      const effectiveDate = transaction.date_time || transaction.timestamp || new Date().toISOString();
      transaction.date_time = effectiveDate;
      transaction.timestamp = effectiveDate;

      const { dateKey, sortTs } = this.parseDateMetadata(effectiveDate);

      // Insert (or update on replay) the primary sale record
      const stmt = this.db.prepare(`
        INSERT INTO sales (
          transaction_id, invoice_number, timestamp, cashier_id,
          pos_terminal_id, customer_id, final_amount, payment_method, status, date_key, sort_ts, data
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id) DO UPDATE SET
          status = excluded.status,
          date_key = excluded.date_key,
          sort_ts = excluded.sort_ts,
          data = excluded.data
      `);

      stmt.run(
        transaction.transaction_id,
        transaction.invoice_number || '',
        effectiveDate,
        transaction.cashier_id || transaction.staff_id || '',
        transaction.pos_terminal_id || '',
        transaction.customer_id || '',
        Number(transaction.final_amount) || 0,
        transaction.payment_method || 'Cash',
        transaction.status || 'Completed',
        dateKey,
        sortTs,
        JSON.stringify(transaction)
      );

      // 2. Decrement inventory quantities atomically in Base Units (converting bulk/carton units via conversion_factor)
      if (Array.isArray(transaction.items)) {
        for (const item of transaction.items) {
          const itemSn = item.item_sn;
          const factor = Number(item.conversion_factor) || 1;
          const baseQtyPurchased = Number(item.base_quantity_deducted) || (Number(item.quantity_sold ?? item.quantity ?? 0) * factor);
          if (itemSn && baseQtyPurchased > 0) {
            const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(itemSn) as { data: string } | undefined;
            if (prodRow) {
              const prod = JSON.parse(prodRow.data);
              const openingBal = Math.round((Number(prod.quantity) || 0) * 1000) / 1000;
              // Clamp at 0 and round to 3 decimal places to avoid floating-point drift on weighted goods
              prod.quantity = Math.max(0, Math.round((openingBal - baseQtyPurchased) * 1000) / 1000);
              this.db.prepare(`
                UPDATE products SET
                  quantity = ?,
                  data = ?
                WHERE item_sn = ?
              `).run(prod.quantity, JSON.stringify(prod), itemSn);

              this.addStockMovement({
                timestamp: effectiveDate,
                item_sn: itemSn,
                item_name: prod.item_name || item.item_name || itemSn,
                movement_type: 'SALE',
                reference_id: transaction.transaction_id || transaction.invoice_number || '',
                opening_balance: openingBal,
                additions: 0,
                stock_sold: Math.round(baseQtyPurchased * 1000) / 1000,
                other_deductions: 0,
                returns_added: 0,
                closing_balance: prod.quantity,
                unit: prod.product_measure_unit || item.unit || 'units',
                staff_id: transaction.cashier_id || transaction.staff_id || '',
                notes: `POS Sale (${transaction.payment_method || 'Cash'})`,
              });
            }
          }
        }
      }

      // 3. Atomically update registered customer credit balance, credit history ledger, and lifetime purchase stats
      const creditAmt = Number(transaction.credit_amount || 0);
      const isCredit = transaction.payment_method === 'Credit / Pay Later' || creditAmt > 0;
      const effectiveCredit = isCredit
        ? (creditAmt > 0 ? creditAmt : Math.max(0, (Number(transaction.final_amount) || 0) - (Number(transaction.deposit_amount) || 0)))
        : 0;

      if (transaction.customer_id && transaction.customer_id !== 'Walk-in') {
        const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(transaction.customer_id) as { data: string } | undefined;
        if (custRow) {
          const cust = JSON.parse(custRow.data);
          cust.total_spent = Math.round(((Number(cust.total_spent) || 0) + (Number(transaction.final_amount) || 0)) * 100) / 100;
          cust.purchase_count = (Number(cust.purchase_count) || 0) + 1;
          cust.last_purchase_date = effectiveDate.split('T')[0] || effectiveDate.split(' ')[0];

          // For credit sales, add the unpaid portion to customer balance and prepend an UNPAID ledger entry
          if (effectiveCredit > 0) {
            cust.balance = Math.round(((Number(cust.balance) || 0) + effectiveCredit) * 100) / 100;
            if (!Array.isArray(cust.credit_history)) cust.credit_history = [];
            cust.credit_history.unshift({
              transaction_id: transaction.transaction_id,
              invoice_number: transaction.invoice_number,
              date: effectiveDate,
              total_sale: Number(transaction.final_amount) || 0,
              deposit_paid: Number(transaction.deposit_amount) || 0,
              credit_amount: effectiveCredit,
              remaining_balance: cust.balance,
              payment_due_date: transaction.payment_due_date || null,
              status: 'UNPAID',
            });
          }

          this.db.prepare(`
            UPDATE customers SET
              balance = ?,
              data = ?
            WHERE customer_id = ?
          `).run(Number(cust.balance) || 0, JSON.stringify(cust), transaction.customer_id);
        }
      }
    });

    runTransaction();
    this.touchVersion();
  }

  /**
   * Fetches sales sorted newest-first (`sort_ts DESC, rowid DESC`) with optional indexed
   * filters for date range (`startDate`/`endDate` on `date_key`), `paymentMethod`, and `cashierId`.
   */
  public getSales(filters?: { startDate?: string; endDate?: string; paymentMethod?: string; cashierId?: string }): any[] {
    const conditions: string[] = [];
    const params: any[] = [];

    if (filters?.startDate) {
      conditions.push('date_key >= ?');
      params.push(filters.startDate.slice(0, 10));
    }
    if (filters?.endDate) {
      conditions.push('date_key <= ?');
      params.push(filters.endDate.slice(0, 10));
    }
    if (filters?.paymentMethod && filters.paymentMethod !== 'All') {
      conditions.push('payment_method = ?');
      params.push(filters.paymentMethod);
    }
    if (filters?.cashierId && filters.cashierId !== 'All') {
      conditions.push('cashier_id = ?');
      params.push(filters.cashierId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT data FROM sales ${whereClause} ORDER BY sort_ts DESC, rowid DESC`).all(...params) as Array<{ data: string }>;
    return rows.map((r) => {
      try {
        return JSON.parse(r.data);
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  /**
   * High-speed paginated SQLite query backing the Sales History & Void Log UI.
   * Builds a parameterized `WHERE` clause combining indexed columns (`date_key`, `cashier_id`,
   * `pos_terminal_id`, `payment_method`) with JSON-payload matching for split payments,
   * legacy `'Debit/Credit Card'` -> `'POS'` aliases, live vs. historical-import origin,
   * and free-text search. Runs `COUNT(*)` first to clamp out-of-range page numbers safely,
   * then fetches only the requested page (`limit` capped at 500) newest-first.
   */
  public getSalesPaginated(options?: {
    page?: number;
    limit?: number;
    startDate?: string;
    endDate?: string;
    paymentMethod?: string;
    terminalId?: string;
    cashierId?: string;
    origin?: 'All' | 'Live' | 'Imported';
    search?: string;
  }): { sales: any[]; total: number; page: number; limit: number; totalPages: number } {
    // Clamp pagination inputs so clients cannot request negative pages or unbounded page sizes
    const page = Math.max(1, Number(options?.page) || 1);
    const limit = Math.max(1, Math.min(500, Number(options?.limit) || 50));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: any[] = [];

    // Date-range and cashier filters use indexed scalar columns directly
    if (options?.startDate) {
      conditions.push('date_key >= ?');
      params.push(options.startDate.slice(0, 10));
    }
    if (options?.endDate) {
      conditions.push('date_key <= ?');
      params.push(options.endDate.slice(0, 10));
    }
    if (options?.cashierId && options.cashierId !== 'All') {
      conditions.push('cashier_id = ?');
      params.push(options.cashierId);
    }

    // Payment method filter also inspects JSON `payment_splits` so split-tender sales appear under each component tender
    if (options?.paymentMethod && options.paymentMethod !== 'All') {
      if (options.paymentMethod === 'Split Payment') {
        conditions.push('(payment_method = ? OR data LIKE ?)');
        params.push('Split Payment', '%"payment_splits":[{%');
      } else if (options.paymentMethod === 'POS') {
        conditions.push("(payment_method IN ('POS', 'Debit/Credit Card') OR data LIKE ? OR data LIKE ?)");
        params.push('%"method":"POS"%', '%"method":"Debit/Credit Card"%');
      } else if (options.paymentMethod === 'Cash' || options.paymentMethod === 'Bank Transfer') {
        conditions.push('(payment_method = ? OR data LIKE ?)');
        params.push(options.paymentMethod, `%"method":"${options.paymentMethod}"%`);
      } else {
        conditions.push('payment_method = ?');
        params.push(options.paymentMethod);
      }
    }

    // Terminal filter matches both primary terminal column and terminals embedded inside split payments
    if (options?.terminalId && options.terminalId !== 'All') {
      conditions.push('(pos_terminal_id = ? OR data LIKE ?)');
      params.push(options.terminalId, `%"pos_terminal_id":"${options.terminalId}"%`);
    }

    // Origin filter separates live register checkouts from bulk historical spreadsheet imports
    if (options?.origin === 'Live') {
      conditions.push('(data NOT LIKE ?)');
      params.push('%"is_historical_import":true%');
    } else if (options?.origin === 'Imported') {
      conditions.push('(data LIKE ?)');
      params.push('%"is_historical_import":true%');
    }

    // Keyword search across transaction ID, invoice number, customer ID, and full JSON payload
    if (options?.search && options.search.trim()) {
      const pattern = `%${options.search.trim()}%`;
      conditions.push('(transaction_id LIKE ? OR invoice_number LIKE ? OR customer_id LIKE ? OR data LIKE ?)');
      params.push(pattern, pattern, pattern, pattern);
    }

    // Phase 1: Count matching rows and clamp requested page within [1, totalPages]
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = this.db.prepare(`SELECT COUNT(*) as total FROM sales ${whereClause}`).get(...params) as { total: number };
    const total = countRow?.total || 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const safeOffset = (safePage - 1) * limit;

    // Phase 2: Fetch only the target page ordered newest-first and normalize timestamp fields
    const rows = this.db.prepare(`SELECT timestamp, data FROM sales ${whereClause} ORDER BY sort_ts DESC, rowid DESC LIMIT ? OFFSET ?`).all(...params, limit, safeOffset) as Array<{ timestamp: string; data: string }>;
    const sales = rows.map(r => {
      try {
        const item = JSON.parse(r.data);
        if (!item.date_time && r.timestamp) item.date_time = r.timestamp;
        if (!item.timestamp && (item.date_time || r.timestamp)) item.timestamp = item.date_time || r.timestamp;
        return item;
      } catch {
        return null;
      }
    }).filter(Boolean);

    return { sales, total, page: safePage, limit, totalPages };
  }

  /**
   * Inserts or updates a sale row in `sales` WITHOUT mutating product inventory or customer balances.
   * Used exclusively by full-database snapshot restores and sync routines where stock and balances
   * are restored independently.
   */
  public upsertSale(transaction: any) {
    const effectiveDate = transaction.date_time || transaction.timestamp || new Date().toISOString();
    transaction.date_time = effectiveDate;
    transaction.timestamp = effectiveDate;

    const { dateKey, sortTs } = this.parseDateMetadata(effectiveDate);

    const stmt = this.db.prepare(`
      INSERT INTO sales (
        transaction_id, invoice_number, timestamp, cashier_id,
        pos_terminal_id, customer_id, final_amount, payment_method, status, date_key, sort_ts, data
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(transaction_id) DO UPDATE SET
        invoice_number = excluded.invoice_number,
        timestamp = excluded.timestamp,
        cashier_id = excluded.cashier_id,
        pos_terminal_id = excluded.pos_terminal_id,
        customer_id = excluded.customer_id,
        final_amount = excluded.final_amount,
        payment_method = excluded.payment_method,
        status = excluded.status,
        date_key = excluded.date_key,
        sort_ts = excluded.sort_ts,
        data = excluded.data
    `);

    stmt.run(
      transaction.transaction_id,
      transaction.invoice_number || '',
      effectiveDate,
      transaction.cashier_id || transaction.staff_id || '',
      transaction.pos_terminal_id || '',
      transaction.customer_id || '',
      Number(transaction.final_amount) || 0,
      transaction.payment_method || 'Cash',
      transaction.status || 'Completed',
      dateKey,
      sortTs,
      JSON.stringify(transaction)
    );
  }

  /**
   * Updates an existing sale's status and serialized JSON payload (for example, applying
   * refund badges or post-sale annotations) and bumps the database version.
   */
  public updateSale(transaction: any) {
    this.db.prepare(`
      UPDATE sales SET
        status = ?,
        data = ?
      WHERE transaction_id = ?
    `).run(
      transaction.status || 'Completed',
      JSON.stringify(transaction),
      transaction.transaction_id
    );
    this.touchVersion();
  }

  /**
   * Permanently deletes a sale transaction by `transaction_id` and bumps the database version.
   */
  public deleteSale(transaction_id: string) {
    this.db.prepare('DELETE FROM sales WHERE transaction_id = ?').run(transaction_id);
    this.touchVersion();
  }

  /**
   * Bulk-imports historical sales inside a single atomic SQLite WAL transaction.
   *
   * Transaction steps:
   *  1. Auto-creates any missing products referenced by imported line items.
   *  2. Auto-creates any missing customer profiles referenced by imported sales.
   *  3. Upserts each sale flagged with `is_historical_import = true` and normalized `date_key`/`sort_ts`,
   *     optionally deducting product stock (`deductInventory`) and updating customer lifetime stats
   *     plus outstanding credit debt (only when `credit_status === 'OUTSTANDING'`).
   *  4. Appends a single consolidated audit log entry describing the import batch.
   *  5. Bumps the database version and issues a `PASSIVE` WAL checkpoint to flush data cleanly.
   */
  public importHistoricalSalesBatch(batch: {
    sales: any[];
    productsToCreate?: any[];
    customersToCreate?: any[];
    deductInventory?: boolean;
    auditEntry?: any;
  }): { success: boolean; count: number; version: number } {
    return this.transaction(() => {
      // 1. Auto-create any missing products referenced by the historical batch
      if (Array.isArray(batch.productsToCreate) && batch.productsToCreate.length > 0) {
        for (const prod of batch.productsToCreate) {
          this.upsertProduct(prod);
        }
      }

      // 2. Auto-create any missing customers referenced by the historical batch
      if (Array.isArray(batch.customersToCreate) && batch.customersToCreate.length > 0) {
        for (const cust of batch.customersToCreate) {
          this.upsertCustomer(cust);
        }
      }

      // 3. Batch-upsert historical sales along with optional inventory deductions and customer rollups
      const saleStmt = this.db.prepare(`
        INSERT INTO sales (
          transaction_id, invoice_number, timestamp, cashier_id,
          pos_terminal_id, customer_id, final_amount, payment_method, status, date_key, sort_ts, data
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(transaction_id) DO UPDATE SET
          invoice_number = excluded.invoice_number,
          timestamp = excluded.timestamp,
          cashier_id = excluded.cashier_id,
          customer_id = excluded.customer_id,
          final_amount = excluded.final_amount,
          payment_method = excluded.payment_method,
          status = excluded.status,
          date_key = excluded.date_key,
          sort_ts = excluded.sort_ts,
          data = excluded.data
      `);

      for (const sale of batch.sales) {
        const effectiveDate = sale.date_time || sale.timestamp || new Date().toISOString();
        sale.date_time = effectiveDate;
        sale.timestamp = effectiveDate;
        sale.is_historical_import = true;
        const { dateKey, sortTs } = this.parseDateMetadata(effectiveDate);

        saleStmt.run(
          sale.transaction_id,
          sale.invoice_number || '',
          effectiveDate,
          sale.cashier_id || sale.staff_id || '',
          sale.pos_terminal_id || '',
          sale.customer_id || '',
          Number(sale.final_amount) || 0,
          sale.payment_method || 'Cash',
          sale.status || 'Completed',
          dateKey,
          sortTs,
          JSON.stringify(sale)
        );

        // 3a. If user opted to deduct inventory for imported sales, subtract base-unit quantities
        if (batch.deductInventory && Array.isArray(sale.items)) {
          for (const item of sale.items) {
            const itemSn = item.item_sn;
            const factor = Number(item.conversion_factor) || 1;
            const baseQty = Number(item.base_quantity_deducted) || (Number(item.quantity_sold ?? item.quantity ?? 0) * factor);
            if (itemSn && baseQty > 0) {
              const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(itemSn) as { data: string } | undefined;
              if (prodRow) {
                const prod = JSON.parse(prodRow.data);
                prod.quantity = Math.max(0, Math.round(((Number(prod.quantity) || 0) - baseQty) * 1000) / 1000);
                this.db.prepare(`UPDATE products SET quantity = ?, data = ? WHERE item_sn = ?`)
                  .run(prod.quantity, JSON.stringify(prod), itemSn);
              }
            }
          }
        }

        // 3b. Update registered customer spend/visit metrics and carry forward unpaid historical credit balances
        if (sale.customer_id && sale.customer_id !== 'Walk-in') {
          const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(sale.customer_id) as { data: string } | undefined;
          if (custRow) {
            const cust = JSON.parse(custRow.data);
            cust.total_spent = Math.round(((Number(cust.total_spent) || 0) + (Number(sale.final_amount) || 0)) * 100) / 100;
            cust.purchase_count = (Number(cust.purchase_count) || 0) + 1;
            if (!cust.last_purchase_date || effectiveDate > cust.last_purchase_date) {
              cust.last_purchase_date = effectiveDate.split('T')[0] || effectiveDate.split(' ')[0];
            }

            // Only add to owed balance if the historical credit sale is explicitly still OUTSTANDING
            const creditAmt = Number(sale.credit_amount || 0);
            if (sale.payment_method === 'Credit / Pay Later' && creditAmt > 0 && sale.credit_status === 'OUTSTANDING') {
              cust.balance = Math.round(((Number(cust.balance) || 0) + creditAmt) * 100) / 100;
              if (!Array.isArray(cust.credit_history)) cust.credit_history = [];
              cust.credit_history.unshift({
                transaction_id: sale.transaction_id,
                invoice_number: sale.invoice_number,
                date: effectiveDate,
                total_sale: Number(sale.final_amount) || 0,
                deposit_paid: Number(sale.deposit_amount) || 0,
                credit_amount: creditAmt,
                remaining_balance: cust.balance,
                payment_due_date: sale.payment_due_date || null,
                status: 'UNPAID',
              });
            }

            this.db.prepare(`UPDATE customers SET balance = ?, data = ? WHERE customer_id = ?`)
              .run(Number(cust.balance) || 0, JSON.stringify(cust), sale.customer_id);
          }
        }
      }

      // 4. Record consolidated Audit Log entry for the import operation
      if (batch.auditEntry) {
        this.addAuditLog(batch.auditEntry);
      }

      // 5. Bump version once & issue a non-blocking PASSIVE WAL checkpoint
      const version = this.touchVersion();
      this.checkpoint('PASSIVE');

      return { success: true, count: batch.sales.length, version };
    })();
  }

  // ==========================================================================
  // REFUNDS & RETURNS PROCESSING
  // ==========================================================================

  /**
   * Processes a full or partial customer refund atomically across `refunds`, `products`,
   * `sales`, `customers`, and `audit_logs` within a single SQLite WAL transaction.
   *
   * Transaction steps:
   *  1. Normalize timestamps and upsert the initial refund row.
   *  2. Restore returned stock quantities (in base units) back into `products`.
   *  3. Mark the original sale as `REFUNDED` or `PARTIALLY_REFUNDED` and record the refund ID.
   *  3b. Decrement registered customer `total_spent` and, if the original sale was on credit,
   *      reverse up to the customer's current owed `balance` (`credit_reversed_amount`) and log
   *      a `RETURN_CREDIT` entry in `credit_history`.
   *  3c. Write `credit_reversed_amount` back onto the `refunds` JSON row so reload preserves it.
   *  4. Append a `WARNING`-level `REFUND_PROCESSED` audit log entry, commit, and bump DB version.
   */
  public recordRefund(refundRecord: any) {
    const runTransaction = this.transaction(() => {
      // 1. Ensure date_time and timestamp are always synchronized before persisting
      const effectiveDate = refundRecord.date_time || refundRecord.timestamp || new Date().toISOString();
      refundRecord.date_time = effectiveDate;
      refundRecord.timestamp = effectiveDate;

      // Insert (or update) the refund record
      this.db.prepare(`
        INSERT INTO refunds (
          refund_id, original_transaction_id, item_sn, date_time,
          staff_id, refund_amount, data
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(refund_id) DO UPDATE SET
          data = excluded.data
      `).run(
        refundRecord.refund_id,
        refundRecord.original_transaction_id || '',
        refundRecord.item_sn || '',
        effectiveDate,
        refundRecord.staff_id || '',
        Number(refundRecord.refund_amount) || 0,
        JSON.stringify(refundRecord)
      );

      // 2. Add refunded quantities back to products in inventory (supports multi-item arrays and legacy single-item refunds)
      const itemsToRestore = Array.isArray(refundRecord.items) && refundRecord.items.length > 0
        ? refundRecord.items
        : [{ item_sn: refundRecord.item_sn, quantity_refunded: refundRecord.quantity_refunded }];

      for (const item of itemsToRestore) {
        const itemSn = item.item_sn;
        const factor = Number(item.conversion_factor) || 1;
        const baseQtyRefunded = Number(item.base_quantity_refunded) || (Number(item.quantity_refunded || 0) * factor);
        if (itemSn && baseQtyRefunded > 0) {
          const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(itemSn) as { data: string } | undefined;
          if (prodRow) {
            const prod = JSON.parse(prodRow.data);
            const openingBal = Math.round((Number(prod.quantity) || 0) * 1000) / 1000;
            prod.quantity = Math.round((openingBal + baseQtyRefunded) * 1000) / 1000;
            this.db.prepare(`
              UPDATE products SET
                quantity = ?,
                data = ?
              WHERE item_sn = ?
            `).run(prod.quantity, JSON.stringify(prod), itemSn);

            this.addStockMovement({
              timestamp: effectiveDate,
              item_sn: itemSn,
              item_name: prod.item_name || item.item_name || itemSn,
              movement_type: 'REFUND_RETURN',
              reference_id: refundRecord.refund_id || refundRecord.original_transaction_id || '',
              opening_balance: openingBal,
              additions: 0,
              stock_sold: 0,
              other_deductions: 0,
              returns_added: Math.round(baseQtyRefunded * 1000) / 1000,
              closing_balance: prod.quantity,
              unit: prod.product_measure_unit || 'units',
              staff_id: refundRecord.authorized_by || refundRecord.staff_id || '',
              notes: `Refund/Return restock (Orig Txn: ${refundRecord.original_transaction_id || 'N/A'})`,
            });
          }
        }
      }

      // 3. Mark original transaction refund status (`REFUNDED` vs `PARTIALLY_REFUNDED`) and link this refund_id
      const origTxId = refundRecord.original_transaction_id;
      const requestedAmt = Number(refundRecord.refund_amount) || 0;
      let originalSaleObj: any = null;
      if (origTxId) {
        const saleRow = this.db.prepare('SELECT data FROM sales WHERE transaction_id = ?').get(origTxId) as { data: string } | undefined;
        if (saleRow) {
          const sale = JSON.parse(saleRow.data);
          originalSaleObj = sale;
          const isFull = Boolean(refundRecord.is_full_refund);
          sale.status = isFull ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
          if (!sale.refund_history) sale.refund_history = [];
          sale.refund_history.push(refundRecord.refund_id);
          this.db.prepare(`
            UPDATE sales SET
              status = ?,
              data = ?
            WHERE transaction_id = ?
          `).run(sale.status, JSON.stringify(sale), origTxId);
        }
      }

      // 3b. Update registered customer total_spent & reverse outstanding debt balance on credit sales
      const targetCustId = originalSaleObj?.customer_id || refundRecord.customer_id;
      if (targetCustId && targetCustId !== 'Walk-in') {
        const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(targetCustId) as { data: string } | undefined;
        if (custRow) {
          const cust = JSON.parse(custRow.data);
          cust.total_spent = Math.max(0, Math.round(((Number(cust.total_spent) || 0) - requestedAmt) * 100) / 100);

          const isCreditSale = originalSaleObj && (
            originalSaleObj.payment_method === 'Credit / Pay Later' ||
            Number(originalSaleObj.credit_amount || 0) > 0
          );

          if (isCreditSale && requestedAmt > 0) {
            // Cap debt reversal at the minimum of:
            //   (a) the customer's current owed balance,
            //   (b) the refund amount, and
            //   (c) the remaining unpaid credit originally created by THIS specific sale
            //       so returning a partially-deposited sale can never wipe unrelated debt.
            const origCredit = Number(originalSaleObj.credit_amount || 0) > 0
              ? Number(originalSaleObj.credit_amount)
              : Math.max(0, (Number(originalSaleObj.final_amount) || 0) - (Number(originalSaleObj.deposit_amount) || 0));
            const priorRefundRows = this.db.prepare(
              'SELECT data FROM refunds WHERE original_transaction_id = ? AND refund_id != ?'
            ).all(origTxId, refundRecord.refund_id) as Array<{ data: string }>;
            let priorCreditReversed = 0;
            for (const pr of priorRefundRows) {
              try {
                const parsedPr = JSON.parse(pr.data);
                priorCreditReversed += Number(parsedPr?.credit_reversed_amount) || 0;
              } catch { /* ignore malformed historical row */ }
            }
            const maxReversibleForTx = Math.max(0, Math.round((origCredit - priorCreditReversed) * 100) / 100);
            const currentBal = Number(cust.balance) || 0;
            const creditToReverse = Math.min(currentBal, requestedAmt, maxReversibleForTx);
            cust.balance = Math.max(0, Math.round((currentBal - creditToReverse) * 100) / 100);
            refundRecord.credit_reversed_amount = creditToReverse;

            if (!Array.isArray(cust.credit_history)) cust.credit_history = [];
            cust.credit_history.unshift({
              transaction_id: origTxId,
              refund_id: refundRecord.refund_id,
              type: 'RETURN_CREDIT',
              date: effectiveDate,
              credit_reversed: creditToReverse,
              refund_amount: requestedAmt,
              remaining_balance: cust.balance,
              status: Boolean(refundRecord.is_full_refund) ? 'RETURNED' : 'PARTIALLY_RETURNED',
              notes: creditToReverse > 0
                ? `Return credit reversal (${refundRecord.refund_id}): ${refundRecord.reason || 'Goods returned'}`
                : `Goods returned after full payment (${refundRecord.refund_id}, cash/direct refund ${this.getCurrencySymbol()}${requestedAmt.toLocaleString()}): ${refundRecord.reason || 'Goods returned'}`,
            });
          } else {
            refundRecord.credit_reversed_amount = 0;
          }

          this.db.prepare(`
            UPDATE customers SET
              balance = ?,
              data = ?
            WHERE customer_id = ?
          `).run(Number(cust.balance) || 0, JSON.stringify(cust), targetCustId);
        }
      } else {
        refundRecord.credit_reversed_amount = 0;
      }

      // 3c. Persist computed credit_reversed_amount back into refunds table so reload never loses it
      this.db.prepare(`
        UPDATE refunds SET
          data = ?
        WHERE refund_id = ?
      `).run(JSON.stringify(refundRecord), refundRecord.refund_id);

      // 4. Record atomic audit log entry inside SQLite WAL detailing disbursement source and authorizer
      const refundId = refundRecord.refund_id;
      const staffName = refundRecord.authorized_by || refundRecord.staff_id || 'Manager';
      const paymentTarget = refundRecord.payment_method === 'Cash'
        ? `Cashier Drawer (${refundRecord.cashier_staff_id || refundRecord.staff_id})`
        : refundRecord.pos_terminal_name
          ? `POS Terminal: ${refundRecord.pos_terminal_name}`
          : refundRecord.bank_name
            ? `Bank Account: ${refundRecord.bank_name}`
            : refundRecord.payment_method || 'Payment Account';

      const auditLog = {
        id: `AUDIT-REFUND-${refundId}-${Date.now()}`,
        timestamp: effectiveDate,
        staff_id: refundRecord.staff_id || 'STAFF',
        staff_name: staffName,
        staff_role: 'Manager',
        category: 'REFUNDS',
        action: 'REFUND_PROCESSED',
        details: `${Boolean(refundRecord.is_full_refund) ? 'Full Refund' : 'Partial Refund'} ${refundId} for ${this.getCurrencySymbol()}${(Number(refundRecord.refund_amount) || 0).toLocaleString()} on Txn ${origTxId || 'N/A'}. Deducted from: ${paymentTarget}. Authorized by: ${staffName}.`,
        severity: 'WARNING',
        data: JSON.stringify({
          refund_id: refundId,
          original_transaction_id: origTxId,
          refund_amount: Number(refundRecord.refund_amount) || 0,
          cashier_staff_id: refundRecord.cashier_staff_id,
          payment_method: refundRecord.payment_method,
          pos_terminal_id: refundRecord.pos_terminal_id,
          bank_account_id: refundRecord.bank_account_id,
        })
      };
      this.addAuditLog(auditLog);
    });

    runTransaction();
    this.touchVersion();
    return refundRecord;
  }

  /**
   * Inserts or updates a refund row in `refunds` WITHOUT restoring inventory or modifying
   * customer balances (used by snapshot sync & bulk restore).
   */
  public upsertRefund(refundRecord: any) {
    const effectiveDate = refundRecord.date_time || refundRecord.timestamp || new Date().toISOString();
    refundRecord.date_time = effectiveDate;
    refundRecord.timestamp = effectiveDate;

    this.db.prepare(`
      INSERT INTO refunds (
        refund_id, original_transaction_id, item_sn, date_time,
        staff_id, refund_amount, data
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(refund_id) DO UPDATE SET
        original_transaction_id = excluded.original_transaction_id,
        item_sn = excluded.item_sn,
        date_time = excluded.date_time,
        staff_id = excluded.staff_id,
        refund_amount = excluded.refund_amount,
        data = excluded.data
    `).run(
      refundRecord.refund_id,
      refundRecord.original_transaction_id || '',
      refundRecord.item_sn || '',
      effectiveDate,
      refundRecord.staff_id || '',
      Number(refundRecord.refund_amount) || 0,
      JSON.stringify(refundRecord)
    );
  }

  // ==========================================================================
  // AUDIT TRAIL LOGGING & RETRIEVAL
  // ==========================================================================

  /**
   * Normalizes and appends an operational or security entry to `audit_logs`.
   * Standardizes legacy staff roles (`Store Manager` -> `Manager`, `Inventory Manager` -> `Supervisor`),
   * maps legacy severity labels (`LOW`/`MEDIUM`/`HIGH` -> `INFO`/`WARNING`/`ALERT`),
   * canonicalizes uppercase categories to UI labels via `catMap`, ensures a `tamper_hash`
   * exists, persists the row, and bumps the database version.
   */
  public addAuditLog(entry: any) {
    if (!entry) return null;
    const id = entry.id || `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const timestamp = entry.timestamp || new Date().toISOString();
    const staffId = entry.staff_id || entry.user_id || 'STAFF';
    const staffName = entry.staff_name || entry.user_name || staffId;

    // Normalize legacy role aliases to canonical SmartSales role names
    let role = entry.role || entry.staff_role || 'Manager';
    if (role === 'Store Manager') role = 'Manager';
    if (role === 'Inventory Manager') role = 'Supervisor';

    // Map legacy severity levels to the standard INFO / SUCCESS / WARNING / ALERT taxonomy
    let severity = String(entry.severity || 'INFO').toUpperCase();
    if (severity === 'LOW') severity = 'INFO';
    if (severity === 'MEDIUM') severity = 'WARNING';
    if (severity === 'HIGH') severity = 'ALERT';
    if (!['INFO', 'SUCCESS', 'WARNING', 'ALERT'].includes(severity)) {
      severity = 'INFO';
    }

    // Canonicalize uppercase category keys to consistent title-cased filter categories
    let category = entry.category || 'System';
    const catMap: Record<string, string> = {
      'SALES': 'Sales',
      'REFUNDS': 'Refunds',
      'CUSTOMERS': 'Customer',
      'CUSTOMER': 'Customer',
      'SUPPLIERS': 'Purchasing',
      'PURCHASING': 'Purchasing',
      'INVENTORY': 'Inventory',
      'CYCLECOUNT': 'CycleCount',
      'TRANSFER': 'Transfer',
      'FINANCE': 'Finance',
      'SECURITY': 'Security',
      'DISCOUNTS': 'Discounts',
      'SYSTEM': 'System',
    };
    if (catMap[String(category).toUpperCase()]) {
      category = catMap[String(category).toUpperCase()];
    }

    const action = entry.action || 'OPERATION_RECORDED';
    const details = String(entry.details || '');
    const tamperHash = entry.tamper_hash || entry.hash || `hash_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const normalizedEntry = {
      ...entry,
      id,
      timestamp,
      staff_id: staffId,
      staff_name: staffName,
      role,
      category,
      action,
      details,
      severity,
      tamper_hash: tamperHash,
      metadata: entry.metadata || {},
    };

    this.db.prepare(`
      INSERT INTO audit_logs (id, timestamp, user_id, action, category, severity, data)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        timestamp = excluded.timestamp,
        user_id = excluded.user_id,
        action = excluded.action,
        category = excluded.category,
        severity = excluded.severity,
        data = excluded.data
    `).run(
      id,
      timestamp,
      staffId,
      action,
      category,
      severity,
      JSON.stringify(normalizedEntry)
    );
    this.touchVersion();
    return normalizedEntry;
  }

  /**
   * Queries filtered, reverse-chronological audit log entries from SQLite (`limit` capped at 1000).
   * Applies indexed SQL filters for `category`, `severity`, and `staffId`, normalizes legacy
   * fields on read, and performs an optional in-memory case-insensitive keyword search across
   * `details`, `id`, `staff_name`, and `action`.
   */
  /**
   * Returns total count of audit_logs matching optional exact-match filters.
   */
  public getAuditLogsCount(options?: {
    category?: string;
    severity?: string;
    staffId?: string;
  }): number {
    const conditions: string[] = [];
    const params: any[] = [];
    if (options?.category && options.category !== 'ALL') {
      conditions.push('category = ?');
      params.push(options.category);
    }
    if (options?.severity && options.severity !== 'ALL') {
      conditions.push('severity = ?');
      params.push(options.severity);
    }
    if (options?.staffId) {
      conditions.push('user_id = ?');
      params.push(options.staffId);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const row = this.db.prepare(`SELECT COUNT(*) as total FROM audit_logs ${whereClause}`).get(...params) as { total: number } | undefined;
    return Number(row?.total) || 0;
  }

  public getAuditLogs(options?: {
    limit?: number;
    offset?: number;
    category?: string;
    severity?: string;
    staffId?: string;
    search?: string;
  }): any[] {
    const limit = Math.max(1, Math.min(1000, Number(options?.limit) || 300));
    const offset = Math.max(0, Number(options?.offset) || 0);

    const conditions: string[] = [];
    const params: any[] = [];

    // Push exact-match filters down into SQLite WHERE clauses
    if (options?.category && options.category !== 'ALL') {
      conditions.push('category = ?');
      params.push(options.category);
    }
    if (options?.severity && options.severity !== 'ALL') {
      conditions.push('severity = ?');
      params.push(options.severity);
    }
    if (options?.staffId) {
      conditions.push('user_id = ?');
      params.push(options.staffId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT data FROM audit_logs ${whereClause} ORDER BY rowid DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    // Parse rows and harmonize any pre-normalization legacy severity/category values
    const rows = this.db.prepare(sql).all(...params) as Array<{ data: string }>;
    let logs = rows.map(r => {
      try {
        const item = JSON.parse(r.data);
        if (!item.role) item.role = item.staff_role || 'Manager';
        if (!item.tamper_hash) item.tamper_hash = item.hash || `LEGACY_HASH_${item.id || Date.now()}`;
        if (!item.details) item.details = '';
        if (!item.action) item.action = 'OPERATION_LOGGED';
        if (!item.staff_name) item.staff_name = item.staff_id || 'Staff';
        if (!item.severity) item.severity = 'INFO';
        if (item.severity === 'LOW') item.severity = 'INFO';
        if (item.severity === 'MEDIUM') item.severity = 'WARNING';
        if (item.severity === 'HIGH') item.severity = 'ALERT';
        if (item.category === 'SALES') item.category = 'Sales';
        if (item.category === 'REFUNDS') item.category = 'Refunds';
        if (item.category === 'CUSTOMERS') item.category = 'Customer';
        return item;
      } catch {
        return null;
      }
    }).filter(Boolean);

    // Apply optional free-text search after JSON hydration
    if (options?.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      logs = logs.filter(l => 
        (l.details || '').toLowerCase().includes(q) ||
        (l.id || '').toLowerCase().includes(q) ||
        (l.staff_name || '').toLowerCase().includes(q) ||
        (l.action || '').toLowerCase().includes(q)
      );
    }

    return logs;
  }

  // ==========================================================================
  // INVENTORY CYCLE COUNTS & STOCK TRANSFERS
  // ==========================================================================

  /**
   * Inserts or updates a single physical stock count record in `cycle_counts`
   * without touching `products` stock levels, then bumps the database version.
   */
  public addCycleCount(cc: any) {
    const id = cc.count_id || `CC-${Date.now()}`;
    cc.count_id = id;
    this.db.prepare(`
      INSERT INTO cycle_counts (count_id, date_time, item_sn, data)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(count_id) DO UPDATE SET
        date_time = excluded.date_time,
        item_sn = excluded.item_sn,
        data = excluded.data
    `).run(id, cc.date_time || new Date().toISOString(), cc.item_sn || '', JSON.stringify(cc));
    this.touchVersion();
  }

  /**
   * Atomically records a single physical stocktake in `cycle_counts`, optionally overwrites
   * the matching product's on-hand quantity (`adjustStock = true`), logs a variance-weighted
   * `CYCLE_COUNT_RECONCILED` audit entry (`ALERT` on shortage, `WARNING` on surplus, `INFO` on match),
   * bumps the database version, and runs a `PASSIVE` WAL checkpoint.
   */
  public recordCycleCount(countRecord: any, adjustStock: boolean) {
    const runTransaction = this.transaction(() => {
      const id = countRecord.count_id || `CC-${Date.now()}`;
      countRecord.count_id = id;
      const effectiveDate = countRecord.date_time || new Date().toISOString();
      countRecord.date_time = effectiveDate;

      // 1. Insert into cycle_counts table
      this.addCycleCount(countRecord);

      // 2. If adjustStock is true, reconcile products.quantity to the counted physical stock (clamped >= 0)
      if (adjustStock && countRecord.item_sn) {
        const countedQty = Number(countRecord.counted_qty ?? countRecord.counted_quantity ?? countRecord.actual_quantity ?? 0);
        const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(countRecord.item_sn) as { data: string } | undefined;
        if (prodRow) {
          const prod = JSON.parse(prodRow.data);
          const openingBal = Math.round((Number(prod.quantity) || 0) * 1000) / 1000;
          prod.quantity = Math.max(0, Math.round(countedQty * 1000) / 1000);
          const delta = Math.round((prod.quantity - openingBal) * 1000) / 1000;
          this.db.prepare(`
            UPDATE products SET
              quantity = ?,
              data = ?
            WHERE item_sn = ?
          `).run(prod.quantity, JSON.stringify(prod), countRecord.item_sn);

          if (Math.abs(delta) > 0.0001) {
            this.addStockMovement({
              timestamp: effectiveDate,
              item_sn: countRecord.item_sn,
              item_name: prod.item_name || countRecord.item_name || countRecord.item_sn,
              movement_type: 'CYCLE_COUNT_ADJUSTMENT',
              reference_id: id,
              opening_balance: openingBal,
              additions: delta > 0 ? delta : 0,
              stock_sold: 0,
              other_deductions: delta < 0 ? Math.abs(delta) : 0,
              returns_added: 0,
              closing_balance: prod.quantity,
              unit: prod.product_measure_unit || 'units',
              staff_id: countRecord.staff_id || '',
              staff_name: countRecord.staff_name || '',
              notes: countRecord.reason || 'Physical cycle count reconciliation',
            });
          }
        }
      }

      // 3. Log variance-weighted audit entry for supervisor accountability
      const variance = Number(countRecord.discrepancy ?? (Number(countRecord.counted_qty ?? countRecord.counted_quantity ?? 0) - Number(countRecord.system_qty ?? 0)));
      const auditLog = {
        id: `AUD-CC-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: effectiveDate,
        user_id: countRecord.staff_id || 'SUPERVISOR',
        staff_id: countRecord.staff_id || 'SUPERVISOR',
        staff_name: countRecord.staff_name || 'Supervisor',
        category: 'CycleCount',
        action: 'CYCLE_COUNT_RECONCILED',
        severity: variance === 0 ? 'INFO' : (variance < 0 ? 'ALERT' : 'WARNING'),
        details: `Cycle count ${id} on ${countRecord.item_name || countRecord.item_sn}: System had ${countRecord.system_qty}, physical count was ${countRecord.counted_qty ?? countRecord.counted_quantity} (Variance: ${variance > 0 ? `+${variance}` : variance}). Stock reconciled: ${adjustStock ? 'YES' : 'NO'}. Supervisor: ${countRecord.staff_name}. Reason: ${countRecord.reason}.`,
        metadata: {
          count_id: id,
          item_sn: countRecord.item_sn,
          counted_qty: countRecord.counted_qty ?? countRecord.counted_quantity,
          variance,
          adjustStock
        }
      };
      this.addAuditLog(auditLog);
    });

    runTransaction();
    this.touchVersion();
    this.checkpoint('PASSIVE');
  }

  /**
   * Inserts a single immutable stock movement ledger entry recording exact opening and
   * closing balances for a product SKU at the moment of the transaction.
   */
  public addStockMovement(movement: any) {
    const id =
      movement.movement_id ||
      `SM-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const ts = movement.timestamp || new Date().toISOString();
    const record = {
      ...movement,
      movement_id: id,
      timestamp: ts,
      item_sn: String(movement.item_sn || ''),
      movement_type: String(movement.movement_type || 'MANUAL_ADJUSTMENT'),
      reference_id: String(movement.reference_id || ''),
      opening_balance: Math.round((Number(movement.opening_balance) || 0) * 1000) / 1000,
      additions: Math.round((Number(movement.additions) || 0) * 1000) / 1000,
      stock_sold: Math.round((Number(movement.stock_sold) || 0) * 1000) / 1000,
      other_deductions: Math.round((Number(movement.other_deductions) || 0) * 1000) / 1000,
      returns_added: Math.round((Number(movement.returns_added) || 0) * 1000) / 1000,
      closing_balance: Math.round((Number(movement.closing_balance) || 0) * 1000) / 1000,
    };

    this.db.prepare(`
      INSERT INTO stock_movements (movement_id, timestamp, item_sn, movement_type, reference_id, data)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(movement_id) DO UPDATE SET
        timestamp = excluded.timestamp,
        data = excluded.data
    `).run(
      record.movement_id,
      record.timestamp,
      record.item_sn,
      record.movement_type,
      record.reference_id,
      JSON.stringify(record)
    );
    return record;
  }

  /**
   * Retrieves chronological per-transaction stock movement rows for a product (or all products)
   * within an optional ISO date range (`startDate`..`endDate`).
   */
  public getStockMovements(filters?: {
    itemSn?: string;
    startDate?: string;
    endDate?: string;
  }): any[] {
    const conditions: string[] = [];
    const params: any[] = [];
    if (filters?.itemSn) {
      conditions.push('item_sn = ?');
      params.push(filters.itemSn);
    }
    if (filters?.startDate) {
      conditions.push('timestamp >= ?');
      params.push(filters.startDate);
    }
    if (filters?.endDate) {
      conditions.push('timestamp <= ?');
      params.push(`${filters.endDate}\uffff`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT data FROM stock_movements ${whereClause} ORDER BY rowid ASC`)
      .all(...params) as Array<{ data: string }>;
    return rows
      .map((r) => {
        try {
          return JSON.parse(r.data);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  /**
   * Queries cycle counts sorted newest-first (`date_time DESC, rowid DESC`) with optional
   * date-range SQL filters (`endDate` uses a `\uffff` suffix to include all timestamps on that day),
   * variance category filters (`DISCREPANCY`, `SHORTAGE`, `SURPLUS`, `MATCH`, `RECONCILED`),
   * and case-insensitive keyword search.
   */
  public getCycleCounts(filters?: {
    startDate?: string;
    endDate?: string;
    varianceType?: 'ALL' | 'DISCREPANCY' | 'SHORTAGE' | 'SURPLUS' | 'MATCH' | 'RECONCILED';
    search?: string;
  }): any[] {
    const conditions: string[] = [];
    const params: any[] = [];

    if (filters?.startDate) {
      conditions.push('date_time >= ?');
      params.push(filters.startDate);
    }
    if (filters?.endDate) {
      // Append max Unicode char so an ISO date prefix like "2026-12-12" includes the entire calendar day
      conditions.push('date_time <= ?');
      params.push(`${filters.endDate}\uffff`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT date_time, data FROM cycle_counts ${whereClause} ORDER BY date_time DESC, rowid DESC`).all(...params) as Array<{ date_time: string; data: string }>;
    let records = rows.map(r => {
      try {
        const item = JSON.parse(r.data);
        if (!item.date_time && r.date_time) item.date_time = r.date_time;
        return item;
      } catch {
        return null;
      }
    }).filter(Boolean);

    // Filter by discrepancy/reconciliation bucket in memory
    if (filters?.varianceType && filters.varianceType !== 'ALL') {
      records = records.filter(c => {
        const diff = Number(c.discrepancy) || 0;
        if (filters.varianceType === 'DISCREPANCY') return diff !== 0;
        if (filters.varianceType === 'SHORTAGE') return diff < 0;
        if (filters.varianceType === 'SURPLUS') return diff > 0;
        if (filters.varianceType === 'MATCH') return diff === 0;
        if (filters.varianceType === 'RECONCILED') return Boolean(c.adjusted);
        return true;
      });
    }

    // Filter by free-text keyword across ID, SKU, product name, supervisor, and reason
    if (filters?.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      records = records.filter(c =>
        String(c.count_id || '').toLowerCase().includes(q) ||
        String(c.item_sn || '').toLowerCase().includes(q) ||
        String(c.item_name || '').toLowerCase().includes(q) ||
        String(c.staff_name || '').toLowerCase().includes(q) ||
        String(c.reason || '').toLowerCase().includes(q)
      );
    }

    return records;
  }

  /**
   * Atomically records a multi-item physical stocktake batch and optionally reconciles product
   * quantities inside one SQLite WAL transaction.
   * Temporarily sets `suppressVersionTouch = true` (safely restored in `finally`) to avoid
   * writing N redundant metadata updates during the loop, logs a single consolidated summary
   * audit entry for the entire stocktake, bumps version once, and checkpoints WAL.
   */
  public recordBatchCycleCounts(countRecords: any[], adjustStock: boolean) {
    if (!Array.isArray(countRecords) || countRecords.length === 0) return;

    const runTransaction = this.transaction(() => {
      // Suppress per-item version bumps so the batch writes only one metadata revision at the end
      this.suppressVersionTouch = true;
      try {
        let discrepancyCount = 0;
        let totalVarianceCost = 0;
        for (const rec of countRecords) {
          const id = rec.count_id || `CC-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
          rec.count_id = id;
          const effectiveDate = rec.date_time || new Date().toISOString();
          rec.date_time = effectiveDate;

          // Compute signed and absolute quantity variance rounded to 3 decimal places
          const countedQty = Number(rec.counted_qty ?? rec.counted_quantity ?? 0);
          const systemQty = Number(rec.system_qty ?? 0);
          const variance = Math.round((countedQty - systemQty) * 1000) / 1000;
          rec.counted_qty = countedQty;
          rec.discrepancy = variance;
          rec.abs_discrepancy = Math.abs(variance);

          if (variance !== 0) discrepancyCount++;
          totalVarianceCost += Number(rec.variance_cost || 0);

          this.addCycleCount(rec);

          // Reconcile product on-hand stock when requested
          if (adjustStock && rec.item_sn) {
            const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(rec.item_sn) as { data: string } | undefined;
            if (prodRow) {
              const prod = JSON.parse(prodRow.data);
              prod.quantity = Math.max(0, countedQty);
              this.db.prepare('UPDATE products SET quantity = ?, data = ? WHERE item_sn = ?')
                .run(prod.quantity, JSON.stringify(prod), rec.item_sn);
            }
          }
        }

        // Write one consolidated batch audit entry summarizing item count, discrepancies, and net cost impact
        const first = countRecords[0];
        this.addAuditLog({
          id: `AUD-CC-BATCH-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          timestamp: first.date_time || new Date().toISOString(),
          user_id: first.staff_id || 'SUPERVISOR',
          staff_id: first.staff_id || 'SUPERVISOR',
          staff_name: first.staff_name || 'Supervisor',
          role: first.role || 'Supervisor',
          category: 'CycleCount',
          action: 'CYCLE_COUNT_RECONCILED',
          severity: discrepancyCount > 0 ? 'WARNING' : 'INFO',
          details: `Batch Physical Stocktake completed (${countRecords.length} items counted, ${discrepancyCount} discrepancies found, net cost impact: ${this.getCurrencySymbol()}${Math.round(totalVarianceCost).toLocaleString()}). Stock reconciled: ${adjustStock ? 'YES' : 'NO'}. Inspector: ${first.staff_name || 'Supervisor'}.`,
          metadata: {
            batchSize: countRecords.length,
            discrepancyCount,
            totalVarianceCost: Math.round(totalVarianceCost),
            adjustStock,
          },
        });
      } finally {
        this.suppressVersionTouch = false;
      }
    });

    runTransaction();
    this.touchVersion();
    this.checkpoint('PASSIVE');
  }

  /**
   * Inserts or updates an inter-location stock transfer log in `stock_transfers`
   * and bumps the database version.
   */
  public addStockTransfer(st: any) {
    const id = st.transfer_id || `TR-${Date.now()}`;
    st.transfer_id = id;
    this.db.prepare(`
      INSERT INTO stock_transfers (transfer_id, date_time, item_sn, status, data)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(transfer_id) DO UPDATE SET
        date_time = excluded.date_time,
        item_sn = excluded.item_sn,
        status = excluded.status,
        data = excluded.data
    `).run(id, st.date_time || new Date().toISOString(), st.item_sn || '', st.status || 'Completed', JSON.stringify(st));
    this.touchVersion();
  }

  // ==========================================================================
  // PARKED (HELD) & VOIDED POS ORDERS
  // ==========================================================================

  /**
   * Saves or updates a temporarily held (parked) POS cart in `parked_orders`.
   * Normalizes all cart, customer, custom-discount, and single/split payment draft fields
   * so resuming the order on any terminal produces a complete, predictable checkout state.
   */
  public upsertParkedOrder(po: any) {
    if (!po) return;
    const id = po.order_id || po.id || `ORD-PARK-${Date.now()}`;
    const createdAt = po.created_at || po.parked_at || new Date().toISOString();
    const cashierId = po.staff_id || po.cashier_id || '';

    const normalized = {
      ...po,
      order_id: id,
      order_number: Number(po.order_number) || 1,
      order_label: po.order_label || po.label || (po.customer_name ? `${po.customer_name} (Held)` : `Held Order #${po.order_number || 1}`),
      created_at: createdAt,
      parked_at: po.parked_at || createdAt,
      park_reason: po.park_reason || po.notes || '',
      customer_id: po.customer_id || 'Walk-in',
      customer_name: po.customer_name || 'Walk-in',
      items: Array.isArray(po.items) ? po.items : [],
      customDiscount: Number(po.customDiscount || po.discount_amount) || 0,
      customDiscountReason: po.customDiscountReason || '',
      discountAuthorizedBy: po.discountAuthorizedBy || null,
      paymentMode: po.paymentMode === 'split' ? 'split' : 'single',
      selectedPaymentMethod: po.selectedPaymentMethod || 'Cash',
      cashTendered: String(po.cashTendered || ''),
      singleRef: String(po.singleRef || ''),
      splitCashAmount: String(po.splitCashAmount || ''),
      splitCashTendered: String(po.splitCashTendered || ''),
      splitSecondMethod: po.splitSecondMethod || 'POS',
      splitSecondAmount: String(po.splitSecondAmount || ''),
      splitSecondRef: String(po.splitSecondRef || ''),
      splitThirdMethod: po.splitThirdMethod || null,
      splitThirdAmount: String(po.splitThirdAmount || ''),
      splitThirdRef: String(po.splitThirdRef || ''),
      staff_id: cashierId,
      staff_name: po.staff_name || '',
      status: po.status || 'PARKED',
    };

    this.db.prepare(`
      INSERT INTO parked_orders (id, created_at, cashier_id, data)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        created_at = excluded.created_at,
        cashier_id = excluded.cashier_id,
        data = excluded.data
    `).run(id, createdAt, cashierId, JSON.stringify(normalized));
    this.touchVersion();
  }

  /**
   * Deletes a parked order by `id` (called when a held cart is checked out or discarded)
   * and bumps the database version.
   */
  public deleteParkedOrder(id: string) {
    if (!id) return;
    this.db.prepare('DELETE FROM parked_orders WHERE id = ?').run(id);
    this.touchVersion();
  }

  /**
   * Reconciles `parked_orders` to match the authoritative list of currently held carts:
   * deletes any stored orders whose IDs are no longer in `orders`, then upserts each active order.
   */
  public syncParkedOrders(orders: any[]) {
    if (!Array.isArray(orders)) return;
    const ids = orders.map(o => o.order_id || o.id).filter(Boolean);
    if (ids.length === 0) {
      this.db.prepare('DELETE FROM parked_orders').run();
    } else {
      const placeholders = ids.map(() => '?').join(',');
      this.db.prepare(`DELETE FROM parked_orders WHERE id NOT IN (${placeholders})`).run(...ids);
      for (const po of orders) {
        this.upsertParkedOrder(po);
      }
    }
    this.touchVersion();
  }

  /**
   * Returns all currently held orders sorted newest-first (`created_at DESC`),
   * defensively hydrating default checkout and split-payment fields on every record.
   */
  public getParkedOrders(): any[] {
    const rows = this.db.prepare('SELECT data FROM parked_orders ORDER BY created_at DESC').all() as Array<{ data: string }>;
    return rows.map(r => {
      try {
        const po = JSON.parse(r.data);
        const id = po.order_id || po.id || `ORD-PARK-${Date.now()}`;
        return {
          ...po,
          order_id: id,
          order_number: Number(po.order_number) || 1,
          order_label: po.order_label || po.label || (po.customer_name ? `${po.customer_name} (Held)` : `Held Order #${po.order_number || 1}`),
          created_at: po.created_at || po.parked_at || new Date().toISOString(),
          parked_at: po.parked_at || po.created_at || new Date().toISOString(),
          park_reason: po.park_reason || po.notes || '',
          customer_id: po.customer_id || 'Walk-in',
          customer_name: po.customer_name || 'Walk-in',
          items: Array.isArray(po.items) ? po.items : [],
          customDiscount: Number(po.customDiscount || po.discount_amount) || 0,
          customDiscountReason: po.customDiscountReason || '',
          discountAuthorizedBy: po.discountAuthorizedBy || null,
          paymentMode: po.paymentMode === 'split' ? 'split' : 'single',
          selectedPaymentMethod: po.selectedPaymentMethod || 'Cash',
          cashTendered: String(po.cashTendered || ''),
          singleRef: String(po.singleRef || ''),
          splitCashAmount: String(po.splitCashAmount || ''),
          splitCashTendered: String(po.splitCashTendered || ''),
          splitSecondMethod: po.splitSecondMethod || 'POS',
          splitSecondAmount: String(po.splitSecondAmount || ''),
          splitSecondRef: String(po.splitSecondRef || ''),
          splitThirdMethod: po.splitThirdMethod || null,
          splitThirdAmount: String(po.splitThirdAmount || ''),
          splitThirdRef: String(po.splitThirdRef || ''),
          staff_id: po.staff_id || '',
          staff_name: po.staff_name || '',
          status: po.status || 'PARKED',
        };
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  /**
   * Persists a cancelled/voided cart record into `voided_orders` for loss-prevention
   * reporting and cashier accountability, then bumps the database version.
   */
  public addVoidedOrder(vo: any) {
    const id = vo.void_id || `VOID-${Date.now()}`;
    vo.void_id = id;
    this.db.prepare(`
      INSERT INTO voided_orders (void_id, voided_at, cashier_id, data)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(void_id) DO UPDATE SET
        voided_at = excluded.voided_at,
        cashier_id = excluded.cashier_id,
        data = excluded.data
    `).run(id, vo.voided_at || new Date().toISOString(), vo.cashier_id || '', JSON.stringify(vo));
    this.touchVersion();
  }

  // ==========================================================================
  // POS TERMINALS, CASH TRANSFERS & CUSTOMER DEBT / BALANCE RECONCILIATION
  // ==========================================================================

  /**
   * Inserts or updates a POS card terminal or settlement bank account in `pos_terminals`,
   * converting the boolean `is_default` flag to SQLite's `1`/`0` integer convention.
   */
  public upsertPosTerminal(terminal: any) {
    const id = terminal.id || `POS-${Date.now()}`;
    terminal.id = id;
    this.db.prepare(`
      INSERT INTO pos_terminals (id, name, type, status, is_default, data)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        status = excluded.status,
        is_default = excluded.is_default,
        data = excluded.data
    `).run(
      id,
      terminal.name || '',
      terminal.type || 'POS_TERMINAL',
      terminal.status || 'Active',
      terminal.is_default ? 1 : 0,
      JSON.stringify(terminal)
    );
    this.touchVersion();
  }

  /**
   * Permanently removes a POS terminal or settlement bank account by `id` and bumps version.
   */
  public deletePosTerminal(id: string) {
    this.db.prepare('DELETE FROM pos_terminals WHERE id = ?').run(id);
    this.touchVersion();
  }

  /**
   * Records a cash movement between POS drawers and bank accounts in `cash_transfers`.
   * Synchronizes `id`/`transfer_id`, `amount`/`amount_transferred`, and `timestamp`/`date_time`
   * aliases, infers `POS_TO_BANK` vs `BANK_TO_POS` when omitted, bumps DB version, and
   * issues a `PASSIVE` WAL checkpoint so financial movements persist immediately.
   */
  public addCashTransfer(transfer: any) {
    const id = transfer.id || transfer.transfer_id || `CASH-TR-${Date.now()}`;
    transfer.id = id;
    transfer.transfer_id = id;
    const amount = Number(transfer.amount ?? transfer.amount_transferred) || 0;
    transfer.amount = amount;
    transfer.amount_transferred = amount;
    const timestamp = transfer.timestamp || transfer.date_time || new Date().toISOString();
    transfer.timestamp = timestamp;
    transfer.date_time = timestamp;
    const transferType = transfer.transfer_type || (transfer.destination_bank_name ? 'POS_TO_BANK' : 'BANK_TO_POS');
    transfer.transfer_type = transferType;

    this.db.prepare(`
      INSERT INTO cash_transfers (id, timestamp, cashier_staff_id, amount, data)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        timestamp = excluded.timestamp,
        cashier_staff_id = excluded.cashier_staff_id,
        amount = excluded.amount,
        data = excluded.data
    `).run(
      id,
      timestamp,
      transfer.cashier_staff_id || '',
      amount,
      JSON.stringify(transfer)
    );
    this.touchVersion();
    this.checkpoint('PASSIVE');
  }

  /**
   * Records a customer Pay Later debt settlement atomically across `customers`,
   * `customer_debt_repayments`, and `audit_logs` within a single SQLite WAL transaction.
   *
   * Transaction steps:
   *  1. Load customer, deduct `amount_paid` from owed `balance` (clamped >= 0, 2-decimal rounded),
   *     and prepend a receipt entry to `cust.repayment_history`.
   *  2. Allocate `amount_paid` sequentially across unpaid `cust.credit_history` invoices,
   *     marking each settled invoice `PAID` or `PARTIALLY_PAID` and updating `amount_settled`.
   *  3. Persist the updated customer row and stamp `previous_balance`/`remaining_balance` on the repayment.
   *  4. Insert the receipt into `customer_debt_repayments`.
   *  5. Append a `DEBT_REPAYMENT_RECORDED` Finance audit entry with terminal/bank/reference metadata,
   *     commit, bump DB version, and run a `PASSIVE` WAL checkpoint.
   */
  public recordCustomerDebtRepayment(repayment: any) {
    const runTransaction = this.transaction(() => {
      const id = repayment.repayment_id || `PAY-DEBT-${Date.now()}`;
      repayment.repayment_id = id;
      const effectiveDate = repayment.date_time || repayment.timestamp || new Date().toISOString();
      repayment.date_time = effectiveDate;

      // 1. Load customer and reduce their outstanding credit balance
      const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(repayment.customer_id) as { data: string } | undefined;
      let prevBal = 0;
      let newBal = 0;

      if (custRow) {
        const cust = JSON.parse(custRow.data);
        prevBal = Number(cust.balance) || 0;
        const amountPaid = Number(repayment.amount_paid) || 0;
        newBal = Math.max(0, Math.round((prevBal - amountPaid) * 100) / 100);
        cust.balance = newBal;

        // Prepend repayment receipt onto the customer's embedded repayment_history timeline
        if (!Array.isArray(cust.repayment_history)) cust.repayment_history = [];
        cust.repayment_history.unshift({
          repayment_id: id,
          date_time: effectiveDate,
          amount_paid: amountPaid,
          payment_method: repayment.payment_method || 'Cash',
          staff_id: repayment.staff_id || '',
          staff_name: repayment.staff_name || '',
          previous_balance: prevBal,
          remaining_balance: newBal,
          notes: repayment.notes || '',
        });

        // 2. Apply the payment across unsettled credit_history invoices in order until exhausted
        if (Array.isArray(cust.credit_history)) {
          let remainingPayment = amountPaid;
          for (const ch of cust.credit_history) {
            if (ch.status !== 'PAID' && remainingPayment > 0) {
              const owedOnItem = Number(ch.credit_amount) - (Number(ch.amount_settled) || 0);
              if (remainingPayment >= owedOnItem) {
                ch.amount_settled = Number(ch.credit_amount);
                ch.status = 'PAID';
                remainingPayment -= owedOnItem;
              } else {
                ch.amount_settled = (Number(ch.amount_settled) || 0) + remainingPayment;
                ch.status = 'PARTIALLY_PAID';
                remainingPayment = 0;
              }
            }
          }
        }

        // 3. Persist updated customer balance and histories
        this.db.prepare(`
          UPDATE customers SET
            balance = ?,
            data = ?
          WHERE customer_id = ?
        `).run(newBal, JSON.stringify(cust), repayment.customer_id);
      }

      // Stamp before/after balances onto the repayment payload for historical receipt printing
      repayment.previous_balance = prevBal;
      repayment.remaining_balance = newBal;

      // 4. Insert standalone repayment receipt into customer_debt_repayments
      this.db.prepare(`
        INSERT INTO customer_debt_repayments (
          repayment_id, customer_id, customer_name, amount_paid,
          payment_method, date_time, staff_id, staff_name,
          previous_balance, remaining_balance, data
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(repayment_id) DO UPDATE SET
          data = excluded.data
      `).run(
        id,
        repayment.customer_id,
        repayment.customer_name || '',
        Number(repayment.amount_paid) || 0,
        repayment.payment_method || 'Cash',
        effectiveDate,
        repayment.staff_id || '',
        repayment.staff_name || '',
        prevBal,
        newBal,
        JSON.stringify(repayment)
      );

      // 5. Append immutable Finance audit log recording channel, reference, and balance delta
      const channelDetail = repayment.pos_terminal_name 
        ? ` via POS [${repayment.pos_terminal_name}]` 
        : (repayment.bank_name ? ` via Bank Transfer [${repayment.bank_name}]` : ` via ${repayment.payment_method}`);
      const refDetail = repayment.reference_number ? ` (Ref: ${repayment.reference_number})` : '';

      const auditLog = {
        id: `AUD-DEBT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: effectiveDate,
        user_id: repayment.staff_id || 'STAFF',
        staff_id: repayment.staff_id || 'STAFF',
        staff_name: repayment.staff_name || 'Staff',
        category: 'Finance',
        action: 'DEBT_REPAYMENT_RECORDED',
        severity: 'INFO',
        details: `Customer debt repayment of ${this.getCurrencySymbol()}${Number(repayment.amount_paid).toLocaleString()} received from ${repayment.customer_name} (${repayment.customer_id})${channelDetail}${refDetail}. Balance: ${this.getCurrencySymbol()}${prevBal.toLocaleString()} -> ${this.getCurrencySymbol()}${newBal.toLocaleString()}. Received by: ${repayment.staff_name || 'Staff'}.`,
        metadata: {
          repayment_id: id,
          customer_id: repayment.customer_id,
          amount_paid: repayment.amount_paid,
          payment_method: repayment.payment_method,
          remaining_balance: newBal,
          pos_terminal_id: repayment.pos_terminal_id,
          pos_terminal_name: repayment.pos_terminal_name,
          bank_account_id: repayment.bank_account_id,
          bank_name: repayment.bank_name,
          bank_account_number: repayment.bank_account_number,
          reference_number: repayment.reference_number,
        }
      };
      this.addAuditLog(auditLog);
    });

    runTransaction();
    this.touchVersion();
    this.checkpoint('PASSIVE');
  }

  /**
   * Audited Manager/Admin Customer Balance Reconciliation inside one atomic transaction.
   * Resolves discrepancies between a customer's stored `balance` and calculated ledger receipts:
   *  - `SYNC_TO_LEDGER`: Aligns stored `balance` directly to the computed ledger figure.
   *  - `DEBIT_ADJUSTMENT` / `CREDIT_ADJUSTMENT`: Posts an explicit audited adjustment entry
   *    with a mandatory manager reason into `cust.balance_adjustments`.
   * Updates `customers`, logs a `WARNING`-level `CUSTOMER_BALANCE_RECONCILED` Finance audit
   * entry, bumps the database version, and runs a `PASSIVE` WAL checkpoint.
   */
  public reconcileCustomerBalance(params: {
    customer_id: string;
    mode: 'SYNC_TO_LEDGER' | 'DEBIT_ADJUSTMENT' | 'CREDIT_ADJUSTMENT';
    target_balance: number;
    adjustment_amount: number;
    ledger_balance_at_time: number;
    reason: string;
    staff_id: string;
    staff_name: string;
    authorized_by?: string;
  }): { customer: any; adjustment: any } {
    let updatedCustomer: any = null;
    let adjustmentRecord: any = null;

    const runTx = this.transaction(() => {
      // 1. Verify customer exists before making any ledger modification
      const custRow = this.db
        .prepare('SELECT data FROM customers WHERE customer_id = ?')
        .get(params.customer_id) as { data: string } | undefined;
      if (!custRow) {
        throw new Error(`Customer "${params.customer_id}" not found.`);
      }

      // 2. Round monetary inputs to 2 decimal places and construct the permanent adjustment record
      const cust = JSON.parse(custRow.data);
      const prevBal = Math.round((Number(cust.balance) || 0) * 100) / 100;
      const newBal = Math.max(0, Math.round((Number(params.target_balance) || 0) * 100) / 100);
      const cleanAmt = Math.max(0, Math.round((Number(params.adjustment_amount) || 0) * 100) / 100);
      const nowIso = new Date().toISOString();

      adjustmentRecord = {
        adjustment_id: `ADJ-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`,
        customer_id: params.customer_id,
        date_time: nowIso,
        mode: params.mode,
        amount: cleanAmt,
        previous_balance: prevBal,
        new_balance: newBal,
        ledger_balance_at_time: Math.round((Number(params.ledger_balance_at_time) || 0) * 100) / 100,
        reason: params.reason.trim(),
        staff_id: params.staff_id || 'STAFF',
        staff_name: params.staff_name || 'Manager',
        authorized_by: params.authorized_by || params.staff_name || 'Manager',
      };

      // 3. Apply reconciled balance and append adjustment to the customer's audit trail array
      cust.balance = newBal;
      if (!Array.isArray(cust.balance_adjustments)) cust.balance_adjustments = [];
      cust.balance_adjustments.push(adjustmentRecord);

      this.db.prepare(`
        UPDATE customers SET
          balance = ?,
          data = ?
        WHERE customer_id = ?
      `).run(newBal, JSON.stringify(cust), params.customer_id);

      // 4. Write a WARNING-level Finance audit log capturing mode, reason, and authorizing manager
      const cur = this.getCurrencySymbol();
      const modeDesc =
        params.mode === 'SYNC_TO_LEDGER'
          ? `Synced stored balance to ledger receipts (${cur}${prevBal.toLocaleString()} -> ${cur}${newBal.toLocaleString()})`
          : params.mode === 'DEBIT_ADJUSTMENT'
            ? `Posted audited debit adjustment (+${cur}${cleanAmt.toLocaleString()}) reconciling balance at ${cur}${newBal.toLocaleString()}`
            : `Posted audited credit adjustment (-${cur}${cleanAmt.toLocaleString()}) reconciling balance at ${cur}${newBal.toLocaleString()}`;

      this.addAuditLog({
        id: `AUD-RECON-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: nowIso,
        user_id: params.staff_id || 'STAFF',
        staff_id: params.staff_id || 'STAFF',
        staff_name: params.authorized_by || params.staff_name || 'Manager',
        role: 'Manager',
        category: 'Finance',
        action: 'CUSTOMER_BALANCE_RECONCILED',
        severity: 'WARNING',
        details: `Reconciled customer ${cust.full_name || cust.name || params.customer_id} (${params.customer_id}): ${modeDesc}. Reason: ${params.reason.trim()}. Authorized by: ${params.authorized_by || params.staff_name || 'Manager'}.`,
        metadata: adjustmentRecord,
      });

      updatedCustomer = cust;
    });

    runTx();
    this.touchVersion();
    this.checkpoint('PASSIVE');
    return { customer: updatedCustomer, adjustment: adjustmentRecord };
  }

  /**
   * Retrieves customer debt repayment receipts sorted newest-first (`date_time DESC`),
   * optionally scoped to a single `customerId`.
   */
  public getCustomerDebtRepayments(customerId?: string): any[] {
    if (customerId) {
      const rows = this.db.prepare('SELECT data FROM customer_debt_repayments WHERE customer_id = ? ORDER BY date_time DESC').all(customerId) as Array<{ data: string }>;
      return rows.map(r => JSON.parse(r.data));
    }
    const rows = this.db.prepare('SELECT data FROM customer_debt_repayments ORDER BY date_time DESC').all() as Array<{ data: string }>;
    return rows.map(r => JSON.parse(r.data));
  }

  // ==========================================================================
  // STORE SETTINGS, PRODUCT CATEGORIES & DISCOUNT RULES
  // ==========================================================================

  /**
   * Returns the active thermal receipt & store branding configuration (`DEFAULT_RECEIPT_CONFIG`),
   * falling back to the most recently updated row or built-in defaults if none exist.
   */
  public getReceiptSettings(): any {
    const row = (this.db.prepare('SELECT data FROM receipt_settings WHERE id = ?').get('DEFAULT_RECEIPT_CONFIG') ||
      this.db.prepare('SELECT data FROM receipt_settings ORDER BY updated_at DESC LIMIT 1').get()) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : DEFAULT_RECEIPT_CONFIG;
  }

  /**
   * Saves updated receipt branding, store contact info, logo, and printer width settings,
   * stamping `updated_at` and bumping the database version.
   */
  public upsertReceiptSettings(settings: any) {
    const id = settings.id || 'DEFAULT_RECEIPT_CONFIG';
    settings.id = id;
    settings.updated_at = settings.updated_at || new Date().toISOString();
    this.db.prepare(`
      INSERT INTO receipt_settings (id, data, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        data = excluded.data,
        updated_at = excluded.updated_at
    `).run(id, JSON.stringify(settings), settings.updated_at);
    this.touchVersion();
  }

  /**
   * Returns the manager discount security configuration (salted PIN hash, stacking policy,
   * max discount percent cap, and cost-floor protection), falling back to built-in defaults.
   */
  public getDiscountSecurityConfig(): any {
    const row = this.db.prepare('SELECT data FROM discount_settings WHERE id = ?').get('DISCOUNT_SECURITY_CONFIG') as { data: string } | undefined;
    return row ? JSON.parse(row.data) : DEFAULT_DISCOUNT_SECURITY_CONFIG;
  }

  /**
   * Saves updated manager discount security settings (such as PIN changes or cap adjustments)
   * and bumps the database version.
   */
  public upsertDiscountSecurityConfig(config: any) {
    const id = config.id || 'DISCOUNT_SECURITY_CONFIG';
    config.id = id;
    config.updated_at = config.updated_at || new Date().toISOString();
    this.db.prepare(`
      INSERT INTO discount_settings (id, data, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        data = excluded.data,
        updated_at = excluded.updated_at
    `).run(id, JSON.stringify(config), config.updated_at);
    this.touchVersion();
  }

  /**
   * Returns all product categories from `categories`, falling back to `DEFAULT_CATEGORIES`
   * if the table is empty so product forms always have valid category options.
   */
  public getCategories(): any[] {
    const rows = this.db.prepare('SELECT data FROM categories').all() as Array<{ data: string }>;
    if (rows.length === 0) {
      return DEFAULT_CATEGORIES.map(c => ({ ...c, created_at: new Date().toISOString() }));
    }
    return rows.map(r => JSON.parse(r.data));
  }

  /**
   * Inserts or updates a product category in `categories` and bumps the database version.
   */
  public upsertCategory(category: any) {
    const id = category.id || `CAT-${Date.now()}`;
    category.id = id;
    category.created_at = category.created_at || new Date().toISOString();
    this.db.prepare(`
      INSERT INTO categories (id, name, data)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        data = excluded.data
    `).run(id, category.name, JSON.stringify(category));
    this.touchVersion();
  }

  /**
   * Permanently deletes a product category by `id` and bumps the database version.
   */
  public deleteCategory(id: string) {
    this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    this.touchVersion();
  }

  /**
   * Bulk-upserts an array of product categories (used during snapshot imports and sync).
   */
  public syncCategories(categories: any[]) {
    if (!Array.isArray(categories) || categories.length === 0) return;
    for (const c of categories) {
      this.upsertCategory(c);
    }
  }

  /**
   * Returns all management discount rules in creation order (`rowid ASC`), falling back
   * to `DEFAULT_MANAGEMENT_DISCOUNT_RULES` if the table is empty.
   */
  public getDiscountRules(): any[] {
    const rows = this.db.prepare('SELECT data FROM discount_rules ORDER BY rowid ASC').all() as Array<{ data: string }>;
    if (rows.length === 0) {
      return DEFAULT_MANAGEMENT_DISCOUNT_RULES.map(r => ({ ...r, updated_at: new Date().toISOString() }));
    }
    return rows.map(r => JSON.parse(r.data));
  }

  /**
   * Inserts or updates a promotional/bulk discount rule in `discount_rules`, converting
   * boolean flags (`requires_manager_approval`, `is_active`) into SQLite integers (`1`/`0`),
   * and bumps the database version.
   */
  public upsertDiscountRule(rule: any) {
    const ruleId = rule.rule_id || `RULE_${Date.now()}`;
    rule.rule_id = ruleId;
    rule.updated_at = rule.updated_at || new Date().toISOString();
    rule.scope = rule.scope || 'BASKET';
    rule.is_active = rule.is_active !== false;

    this.db.prepare(`
      INSERT INTO discount_rules (
        rule_id, name, description, condition_type, threshold_value,
        discount_type, discount_value, scope, requires_manager_approval,
        max_discount_cap, is_active, data, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(rule_id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        condition_type = excluded.condition_type,
        threshold_value = excluded.threshold_value,
        discount_type = excluded.discount_type,
        discount_value = excluded.discount_value,
        scope = excluded.scope,
        requires_manager_approval = excluded.requires_manager_approval,
        max_discount_cap = excluded.max_discount_cap,
        is_active = excluded.is_active,
        data = excluded.data,
        updated_at = excluded.updated_at
    `).run(
      ruleId,
      rule.name,
      rule.description || '',
      rule.condition_type,
      Number(rule.threshold_value) || 0,
      rule.discount_type,
      Number(rule.discount_value) || 0,
      rule.scope,
      rule.requires_manager_approval ? 1 : 0,
      rule.max_discount_cap ? Number(rule.max_discount_cap) : null,
      rule.is_active ? 1 : 0,
      JSON.stringify(rule),
      rule.updated_at
    );
    this.touchVersion();
  }

  /**
   * Permanently deletes a discount rule by `ruleId` and bumps the database version.
   */
  public deleteDiscountRule(ruleId: string) {
    this.db.prepare('DELETE FROM discount_rules WHERE rule_id = ?').run(ruleId);
    this.touchVersion();
  }

  /**
   * Bulk-upserts an array of discount rules (used during snapshot imports and sync).
   */
  public syncDiscountRules(rules: any[]) {
    if (!Array.isArray(rules) || rules.length === 0) return;
    for (const r of rules) {
      this.upsertDiscountRule(r);
    }
  }

  // ==========================================================================
  // DATA WIPE, FULL SNAPSHOTS, SYNC HELPERS & WAL LIFECYCLE
  // ==========================================================================

  /**
   * Selective Data Wipe (distinct from full `factoryReset()`):
   * Atomically clears all catalog, transactional, inventory, and audit tables while
   * re-inserting caller-provided Admin accounts (`preservedEmployees`) and configured
   * payment terminals (`preservedTerminals`), then bumps the database version.
   */
  public wipeAllData(preservedEmployees: any[], preservedTerminals: any[]): void {
    const resetTx = this.transaction(() => {
      // 1. Delete all operational rows across catalog, sales, inventory, and terminal tables
      this.db.exec(`
        DELETE FROM products;
        DELETE FROM customers;
        DELETE FROM suppliers;
        DELETE FROM purchase_orders;
        DELETE FROM sales;
        DELETE FROM refunds;
        DELETE FROM audit_logs;
        DELETE FROM stock_movements;
        DELETE FROM cycle_counts;
        DELETE FROM stock_transfers;
        DELETE FROM parked_orders;
        DELETE FROM voided_orders;
        DELETE FROM cash_transfers;
        DELETE FROM employees;
        DELETE FROM pos_terminals;
      `);

      // 2. Re-insert preserved Admin accounts so operators stay logged in
      const empStmt = this.db.prepare(`
        INSERT INTO employees (staff_id, staff_name, username, role, pin, status, data)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const emp of preservedEmployees) {
        empStmt.run(
          emp.staff_id,
          emp.staff_name || '',
          emp.username || '',
          emp.role || 'Admin',
          emp.pin || '',
          emp.status || 'Active',
          JSON.stringify(emp)
        );
      }

      // 3. Re-insert preserved POS terminals and settlement bank accounts
      const termStmt = this.db.prepare(`
        INSERT INTO pos_terminals (id, name, type, status, is_default, data)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const term of preservedTerminals) {
        termStmt.run(
          term.id,
          term.name || '',
          term.type || 'POS_TERMINAL',
          term.status || 'Active',
          term.is_default ? 1 : 0,
          JSON.stringify(term)
        );
      }
    });

    resetTx();
    this.touchVersion();
  }

  /**
   * Returns the active store currency symbol from `receipt_settings`, defaulting to `₦`.
   */
  public getCurrencySymbol(): string {
    try {
      const cfg = this.getReceiptSettings();
      if (cfg && typeof cfg.currency_symbol === 'string' && cfg.currency_symbol.trim()) {
        return cfg.currency_symbol.trim();
      }
    } catch {
      // Fallback safely during early bootstrap
    }
    return '₦';
  }

  /**
   * Aggregates database metadata and every operational/configuration table into a single
   * centralized JSON snapshot for frontend state hydration, backup export, or diagnostics.
   * Accepts:
   *  - `auditLogLimit`: cap audit log rows returned in large databases.
   *  - `includeStockMovements`: default false; set true for manual JSON backups.
   *  - `salesWindowDays`: when > 0, loads only recent sales (>= local cutoff date) and
   *    attaches `salesMeta` so startup payload/RAM stays flat even at 50k+ sales.
   */
  public getSnapshot(options?: { auditLogLimit?: number; includeStockMovements?: boolean; salesWindowDays?: number }): any {
    const meta = this.getMetadata();

    let sales: any[];
    let salesMeta: { totalCount: number; loadedCount: number; windowDays: number | null; cutoffDate: string | null; hasMore: boolean };
    if (options?.salesWindowDays && options.salesWindowDays > 0) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - options.salesWindowDays);
      const cutoffDate = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
      const rows = this.db
        .prepare("SELECT data FROM sales WHERE date_key >= ? OR date_key IS NULL OR date_key = '' ORDER BY sort_ts DESC, rowid DESC")
        .all(cutoffDate) as Array<{ data: string }>;
      sales = rows.map(r => JSON.parse(r.data));
      const countRow = this.db.prepare('SELECT COUNT(*) as total FROM sales').get() as { total: number };
      const totalCount = Number(countRow?.total) || sales.length;
      salesMeta = {
        totalCount,
        loadedCount: sales.length,
        windowDays: options.salesWindowDays,
        cutoffDate,
        hasMore: totalCount > sales.length,
      };
    } else {
      sales = this.getTable('sales');
      salesMeta = {
        totalCount: sales.length,
        loadedCount: sales.length,
        windowDays: null,
        cutoffDate: null,
        hasMore: false,
      };
    }

    return {
      version: meta.version,
      lastUpdated: meta.lastUpdated,
      products: this.getTable('products'),
      customers: this.getTable('customers'),
      suppliers: this.getTable('suppliers'),
      employees: this.getTable('employees'),
      purchaseOrders: this.getTable('purchase_orders'),
      sales,
      salesMeta,
      refunds: this.getTable('refunds'),
      auditLogs: options?.auditLogLimit
        ? this.getAuditLogs({ limit: options.auditLogLimit })
        : this.getTable('audit_logs'),
      cycleCounts: this.getTable('cycle_counts'),
      stockTransfers: this.getTable('stock_transfers'),
      ...(options?.includeStockMovements ? { stockMovements: this.getTable('stock_movements') } : {}),
      parkedOrders: this.getParkedOrders(),
      voidedOrders: this.getTable('voided_orders'),
      posTerminals: this.getTable('pos_terminals'),
      cashTransfers: this.getTable('cash_transfers'),
      customerDebtRepayments: this.getTable('customer_debt_repayments'),
      receiptSettings: this.getReceiptSettings(),
      discountSecurityConfig: this.getDiscountSecurityConfig(),
      categories: this.getCategories(),
      discountRules: this.getDiscountRules(),
    };
  }

  /**
   * Non-destructively upserts an array of products into `products` (used by snapshot imports).
   */
  public syncProducts(products: any[]) {
    if (!Array.isArray(products) || products.length === 0) return;
    for (const p of products) {
      this.upsertProduct(p);
    }
  }

  /**
   * Non-destructively upserts an array of customers into `customers` (used by snapshot imports).
   */
  public syncCustomers(customers: any[]) {
    if (!Array.isArray(customers) || customers.length === 0) return;
    for (const c of customers) {
      this.upsertCustomer(c);
    }
  }

  /**
   * Non-destructively upserts an array of suppliers into `suppliers` (used by snapshot imports).
   */
  public syncSuppliers(suppliers: any[]) {
    if (!Array.isArray(suppliers) || suppliers.length === 0) return;
    for (const s of suppliers) {
      this.upsertSupplier(s);
    }
  }

  /**
   * Non-destructively upserts an array of staff accounts into `employees` (used by snapshot imports).
   */
  public syncEmployees(employees: any[]) {
    if (!Array.isArray(employees) || employees.length === 0) return;
    for (const e of employees) {
      this.upsertEmployee(e);
    }
  }

  /**
   * Non-destructively upserts an array of POS terminals into `pos_terminals` (used by snapshot imports).
   */
  public syncPosTerminals(terminals: any[]) {
    if (!Array.isArray(terminals) || terminals.length === 0) return;
    for (const t of terminals) {
      this.upsertPosTerminal(t);
    }
  }

  /**
   * Imports a full or partial JSON snapshot into SQLite inside one atomic ACID transaction
   * without wiping unrelated existing records.
   * Sets `suppressVersionTouch = true` across all child upserts (restored in `finally`) so
   * the database metadata version increments cleanly once after the entire snapshot commits.
   */
  public importSnapshot(snapshot: any) {
    const importTx = this.transaction(() => {
      // Suppress per-row metadata version writes during bulk hydration for speed
      this.suppressVersionTouch = true;
      try {
      // 1. Core directory & catalog tables
      if (Array.isArray(snapshot.products)) {
        this.syncProducts(snapshot.products);
      }
      if (Array.isArray(snapshot.customers)) {
        this.syncCustomers(snapshot.customers);
      }
      if (Array.isArray(snapshot.suppliers)) {
        this.syncSuppliers(snapshot.suppliers);
      }
      if (Array.isArray(snapshot.employees)) {
        this.syncEmployees(snapshot.employees);
      }
      // 2. Transactional, inventory-event, and register-state tables (sales/refunds upserted without re-adjusting stock)
      if (Array.isArray(snapshot.purchaseOrders)) {
        for (const po of snapshot.purchaseOrders) this.upsertPurchaseOrder(po);
      }
      if (Array.isArray(snapshot.sales)) {
        for (const s of snapshot.sales) this.upsertSale(s);
      }
      if (Array.isArray(snapshot.refunds)) {
        for (const r of snapshot.refunds) this.upsertRefund(r);
      }
      if (Array.isArray(snapshot.auditLogs)) {
        for (const a of snapshot.auditLogs) this.addAuditLog(a);
      }
      if (Array.isArray(snapshot.cycleCounts)) {
        for (const cc of snapshot.cycleCounts) this.addCycleCount(cc);
      }
      if (Array.isArray(snapshot.stockTransfers)) {
        for (const st of snapshot.stockTransfers) this.addStockTransfer(st);
      }
      if (Array.isArray(snapshot.stockMovements)) {
        this.db.exec('DELETE FROM stock_movements;');
        const mvStmt = this.db.prepare(`
          INSERT OR REPLACE INTO stock_movements (movement_id, timestamp, item_sn, movement_type, reference_id, data)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const mv of snapshot.stockMovements) {
          if (!mv || !mv.movement_id) continue;
          mvStmt.run(
            String(mv.movement_id),
            mv.timestamp || new Date().toISOString(),
            String(mv.item_sn || ''),
            String(mv.movement_type || 'ADJUSTMENT'),
            mv.reference_id ? String(mv.reference_id) : '',
            JSON.stringify(mv)
          );
        }
      }
      if (Array.isArray(snapshot.parkedOrders)) {
        this.syncParkedOrders(snapshot.parkedOrders);
      }
      if (Array.isArray(snapshot.voidedOrders)) {
        for (const vo of snapshot.voidedOrders) this.addVoidedOrder(vo);
      }
      if (Array.isArray(snapshot.posTerminals)) {
        this.syncPosTerminals(snapshot.posTerminals);
      }
      if (Array.isArray(snapshot.cashTransfers)) {
        for (const ct of snapshot.cashTransfers) this.addCashTransfer(ct);
      }
      // 3. Historical customer debt repayments (upserted directly without re-deducting customer balances)
      if (Array.isArray(snapshot.customerDebtRepayments)) {
        for (const cdr of snapshot.customerDebtRepayments) {
          const id = cdr.repayment_id || `PAY-DEBT-${Date.now()}`;
          this.db.prepare(`
            INSERT INTO customer_debt_repayments (
              repayment_id, customer_id, customer_name, amount_paid,
              payment_method, date_time, staff_id, staff_name,
              previous_balance, remaining_balance, data
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(repayment_id) DO UPDATE SET
              data = excluded.data
          `).run(
            id,
            cdr.customer_id || '',
            cdr.customer_name || '',
            Number(cdr.amount_paid) || 0,
            cdr.payment_method || 'Cash',
            cdr.date_time || new Date().toISOString(),
            cdr.staff_id || '',
            cdr.staff_name || '',
            Number(cdr.previous_balance) || 0,
            Number(cdr.remaining_balance) || 0,
            JSON.stringify(cdr)
          );
        }
      }
      // 4. Store branding, discount security, categories, and promotional rules
      if (snapshot.receiptSettings) {
        this.upsertReceiptSettings(snapshot.receiptSettings);
      }
      if (snapshot.discountSecurityConfig) {
        this.upsertDiscountSecurityConfig(snapshot.discountSecurityConfig);
      }
      if (Array.isArray(snapshot.categories)) {
        this.syncCategories(snapshot.categories);
      }
      if (Array.isArray(snapshot.discountRules)) {
        this.syncDiscountRules(snapshot.discountRules);
      }
      } finally {
        this.suppressVersionTouch = false;
      }
    });

    importTx();
    this.touchVersion();
  }

  /**
   * Triggers a SQLite Write-Ahead Log checkpoint to flush committed WAL frames back into
   * the main `pos_database.db` file. Defaults to non-blocking `PASSIVE` mode so active
   * readers are never stalled; warnings are logged non-fatally if the WAL is busy.
   */
  public checkpoint(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE') {
    try {
      this.db.exec(`PRAGMA wal_checkpoint(${mode});`);
    } catch (e: any) {
      console.warn(`[SQLITE] wal_checkpoint(${mode}) warning:`, e.message);
    }
  }

  /**
   * Gracefully shuts down the database connection: runs a `TRUNCATE` WAL checkpoint first
   * to merge all pending WAL frames into the main database file and reset the `-wal` file
   * to zero bytes, then closes the underlying `DatabaseSync` handle.
   */
  public close() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch (e: any) {
      console.warn('[SQLITE] Error during wal_checkpoint on close:', e.message);
    }
    this.db.close();
  }
}
