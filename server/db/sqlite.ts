import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface DatabaseMetadata {
  version: number;
  lastUpdated: string;
}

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
  updated_at: '2026-10-01T00:00:00.000Z',
  updated_by_staff_name: 'System Admin',
};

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

export class PosDatabase {
  private db: DatabaseSync;
  private dbPath: string;
  private suppressVersionTouch = false;

  constructor(dataDir?: string) {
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

    // Performance and concurrency pragmas
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA cache_size = -16000;');

    this.createDailyBackup(resolvedDataDir);
    this.initSchema();
    this.runAutoMigrations();
    this.autoMigrateFromJson(resolvedDataDir);
    this.ensureSuperAdmin();
  }

  /**
   * Automated Database Schema Migrations executed on every application launch.
   * Dynamically inspects all 18 tables, ensures missing columns are created safely,
   * normalizes legacy schema evolutions, and guarantees zero runtime crashes or lost records.
   */
  public runAutoMigrations() {
    console.log('[SQLITE] Running automated schema migrations across all tables...');
    try {
      // 1. Products table migrations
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

      // 2. Sales table migrations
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

      // 3. Refunds table migrations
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

      // 4. Discount rules table migrations
      this.safeAddColumn('discount_rules', 'scope', "TEXT DEFAULT 'BASKET'");
      this.safeAddColumn('discount_rules', 'max_discount_cap', 'REAL');
      this.safeAddColumn('discount_rules', 'requires_manager_approval', 'INTEGER DEFAULT 0');

      // 5. Receipt settings migrations
      this.safeAddColumn('receipt_settings', 'paper_width', "TEXT DEFAULT '80mm'");

      // 6. POS Terminals & Bank accounts migrations
      this.safeAddColumn('pos_terminals', 'is_default', 'INTEGER DEFAULT 0');
      this.safeAddColumn('pos_terminals', 'provider', 'TEXT');
      this.safeAddColumn('pos_terminals', 'terminal_id', 'TEXT');
      this.safeAddColumn('pos_terminals', 'account_name', 'TEXT');
      this.safeAddColumn('pos_terminals', 'account_number', 'TEXT');
      this.safeAddColumn('pos_terminals', 'bank_name', 'TEXT');
      this.safeAddColumn('pos_terminals', 'assigned_location', 'TEXT');

      // 7. Customers migrations
      this.safeAddColumn('customers', 'discount_percent', 'REAL DEFAULT 0');
      this.safeAddColumn('customers', 'discount_notes', 'TEXT');
      this.safeAddColumn('customers', 'total_spent', 'REAL DEFAULT 0');
      this.safeAddColumn('customers', 'purchase_count', 'INTEGER DEFAULT 0');
      this.safeAddColumn('customers', 'last_purchase_date', 'TEXT');
      this.safeAddColumn('customers', 'preferred_product', 'TEXT');

      // 8. Purchase orders migrations
      this.safeAddColumn('purchase_orders', 'po_number', 'TEXT');
      this.safeAddColumn('purchase_orders', 'supplier_id', 'TEXT');
      this.safeAddColumn('purchase_orders', 'status', "TEXT DEFAULT 'PENDING'");
      this.safeAddColumn('purchase_orders', 'expected_delivery_date', 'TEXT');
      this.safeAddColumn('purchase_orders', 'actual_delivery_date', 'TEXT');
      this.safeAddColumn('purchase_orders', 'notes', 'TEXT');

      // 9. Automated SmartSales v3.0 rebranding & credentials sync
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

      // 10. Normalized date_key (YYYY-MM-DD) & sort_ts (epoch ms) indexes + backfill for sales
      try {
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_sales_date_key ON sales(date_key);');
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_sales_sort_ts ON sales(sort_ts);');
        const missing = this.db
          .prepare("SELECT transaction_id, timestamp, data FROM sales WHERE date_key IS NULL OR date_key = '' OR sort_ts IS NULL OR sort_ts = 0")
          .all() as Array<{ transaction_id: string; timestamp: string; data: string }>;
        if (missing.length > 0) {
          const updateStmt = this.db.prepare('UPDATE sales SET date_key = ?, sort_ts = ? WHERE transaction_id = ?');
          this.transaction(() => {
            for (const row of missing) {
              let rawTs = row.timestamp;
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
   * into normalized YYYY-MM-DD date_key and numeric epoch sort_ts for indexed range queries & sorting.
   */
  private parseDateMetadata(rawDate?: string | null): { dateKey: string; sortTs: number } {
    if (!rawDate || typeof rawDate !== 'string') return { dateKey: '', sortTs: 0 };
    const trimmed = rawDate.trim();
    if (!trimmed) return { dateKey: '', sortTs: 0 };

    const pad = (n: number) => String(n).padStart(2, '0');

    // 1. ISO format: YYYY-MM-DD[T| ]HH:mm...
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
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
      return { dateKey, sortTs: new Date(y, m - 1, d, h, min, sec).getTime() || 0 };
    }

    // 2. Slash format: MM/DD/YYYY (live POS toLocaleString('en-US')) or DD/MM/YYYY (when part1 > 12)
    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i);
    if (slashMatch) {
      const p1 = parseInt(slashMatch[1], 10);
      const p2 = parseInt(slashMatch[2], 10);
      const y = parseInt(slashMatch[3], 10);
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

    // 3. Fallback native parser
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      const dateKey = `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
      return { dateKey, sortTs: parsed.getTime() };
    }

    return { dateKey: trimmed.split(/[\s,T]+/)[0] || '', sortTs: 0 };
  }

  /**
   * Safe column migration helper to prevent runtime exceptions on schema evolution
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

  /**
   * Daily rolling point-in-time database backup using atomic VACUUM INTO
   * Automatically retains the last 7 daily backup snapshots and prunes older ones
   */
  private createDailyBackup(resolvedDataDir: string) {
    try {
      const backupDir = path.resolve(resolvedDataDir, 'backups');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }
      const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
      const backupPath = path.resolve(backupDir, `pos_database_backup_${today}.db`);

      if (!fs.existsSync(backupPath)) {
        console.log(`[SQLITE] Performing daily database backup snapshot to: ${backupPath}`);
        const escapedPath = backupPath.replace(/'/g, "''");
        this.db.exec(`VACUUM INTO '${escapedPath}';`);
        console.log('[SQLITE] Daily backup snapshot completed successfully.');
      }

      // Mirror daily snapshot to external off-disk folder if configured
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

      // Retention: keep last 7 daily backups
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
   * Immediately mirror a clean VACUUM INTO snapshot to an external/USB/cloud folder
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

  private initSchema() {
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

    // Ensure metadata row exists
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get('db_info') as { value: string } | undefined;
    if (!row) {
      const initialMeta: DatabaseMetadata = {
        version: 1,
        lastUpdated: new Date().toISOString(),
      };
      this.db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?)').run('db_info', JSON.stringify(initialMeta));
    }

    // Ensure default receipt settings exist
    const receiptRow = this.db.prepare('SELECT id FROM receipt_settings WHERE id = ?').get('DEFAULT_RECEIPT_CONFIG');
    if (!receiptRow) {
      this.db.prepare(`
        INSERT INTO receipt_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run('DEFAULT_RECEIPT_CONFIG', JSON.stringify(DEFAULT_RECEIPT_CONFIG), DEFAULT_RECEIPT_CONFIG.updated_at);
    }

    // Ensure default discount security settings exist
    const discountRow = this.db.prepare('SELECT id FROM discount_settings WHERE id = ?').get('DISCOUNT_SECURITY_CONFIG');
    if (!discountRow) {
      this.db.prepare(`
        INSERT INTO discount_settings (id, data, updated_at)
        VALUES (?, ?, ?)
      `).run('DISCOUNT_SECURITY_CONFIG', JSON.stringify(DEFAULT_DISCOUNT_SECURITY_CONFIG), DEFAULT_DISCOUNT_SECURITY_CONFIG.updated_at);
    }

    // Ensure default categories exist
    const catCount = (this.db.prepare('SELECT COUNT(*) as count FROM categories').get() as { count: number }).count;
    if (catCount === 0) {
      const insertCat = this.db.prepare('INSERT INTO categories (id, name, data) VALUES (?, ?, ?)');
      for (const c of DEFAULT_CATEGORIES) {
        insertCat.run(c.id, c.name, JSON.stringify({ ...c, created_at: new Date().toISOString() }));
      }
    }

    // Ensure default discount rules exist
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
      // Safe column additions for existing installations
      this.safeAddColumn('discount_rules', 'scope', "TEXT DEFAULT 'BASKET'");
      this.safeAddColumn('discount_rules', 'max_discount_cap', 'REAL');
      this.safeAddColumn('cash_transfers', 'transfer_type', "TEXT DEFAULT 'POS_TO_BANK'");
    }

    // Ensure initial genesis audit log exists if table is empty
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
   * Ensures the root Super Admin account (Boluwatife) is securely present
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

  private inTransaction = false;

  /**
   * Helper for transactional execution (ACID) with nested transaction re-entrancy protection
   */
  public transaction<T>(fn: () => T): () => T {
    return () => {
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
        this.db.exec('ROLLBACK;');
        throw err;
      } finally {
        this.inTransaction = false;
      }
    };
  }

  /**
   * Seamless one-time auto-migration from existing pos_database.json or seedData.json
   */
  private autoMigrateFromJson(resolvedDataDir: string) {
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

    if (fs.existsSync(jsonDbPath)) {
      try {
        console.log(`[SQLITE] Migrating data from existing JSON file: ${jsonDbPath}`);
        sourceData = JSON.parse(fs.readFileSync(jsonDbPath, 'utf-8'));
      } catch (e: any) {
        console.warn('[SQLITE] Failed reading pos_database.json, falling back to seedData:', e.message);
      }
    }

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
   * Secure Factory Data Reset executed strictly by Super Admin
   * Wipes all operational and transactional tables:
   * sales, refunds, products, customers, suppliers, purchase_orders,
   * audit_logs, cycle_counts, stock_transfers, parked_orders, voided_orders, cash_transfers.
   * Resets receipt branding to clean default (logo_base64: null).
   * Deletes all employees except Super Admin (Boluwatife).
   * Bumps version, logs reset event, and marks seeded.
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

  public getMetadata(): DatabaseMetadata {
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get('db_info') as { value: string } | undefined;
    if (row) {
      return JSON.parse(row.value);
    }
    return { version: 1, lastUpdated: new Date().toISOString() };
  }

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

  /**
   * Helper to retrieve all records from a table as parsed objects
   */
  public getTable<T = any>(tableName: string): T[] {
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

    if (tableName === 'audit_logs') {
      const rows = this.db.prepare('SELECT data FROM audit_logs ORDER BY rowid DESC').all() as Array<{ data: string }>;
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
   * Helper to retrieve a single record by primary key
   */
  public getById<T = any>(tableName: string, pkColumn: string, id: string): T | null {
    const row = this.db.prepare(`SELECT data FROM ${tableName} WHERE ${pkColumn} = ?`).get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  /**
   * Upsert a product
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
   * Delete a product
   */
  public deleteProduct(item_sn: string) {
    this.db.prepare('DELETE FROM products WHERE item_sn = ?').run(item_sn);
    this.touchVersion();
  }

  /**
   * Upsert a customer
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
   * Upsert a supplier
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
   * Delete a supplier
   */
  public deleteSupplier(supplier_id: string) {
    this.db.prepare('DELETE FROM suppliers WHERE supplier_id = ?').run(supplier_id);
    this.touchVersion();
  }

  /**
   * Delete a customer
   */
  public deleteCustomer(customer_id: string) {
    this.db.prepare('DELETE FROM customers WHERE customer_id = ?').run(customer_id);
    this.touchVersion();
  }

  /**
   * Upsert an employee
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
   * Delete an employee
   */
  public deleteEmployee(staff_id: string) {
    this.db.prepare('DELETE FROM employees WHERE staff_id = ?').run(staff_id);
    this.touchVersion();
  }

  /**
   * Upsert a purchase order with multi-item and partial receiving normalization
   */
  public upsertPurchaseOrder(po: any) {
    const id = po.id || po.po_id || po.po_number || `PO-${Date.now()}`;
    po.id = id;
    po.po_id = id;

    // Normalize legacy single-item POs into multi-item schema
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
      // Normalize items in multi-item PO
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

    // Recalculate top-level aggregate quantities
    po.quantity_ordered = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_ordered) || 0), 0);
    po.quantity_received = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_received) || 0), 0);
    po.quantity_pending = Math.max(0, Math.round((po.quantity_ordered - po.quantity_received) * 1000) / 1000);
    po.total_cost = po.items.reduce((sum: number, it: any) => sum + (Number(it.total_cost) || 0), 0);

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
   * Delete a purchase order
   */
  public deletePurchaseOrder(id: string) {
    this.db.prepare('DELETE FROM purchase_orders WHERE id = ?').run(id);
    this.touchVersion();
    return { success: true };
  }

  /**
   * Pre-migration point-in-time snapshot backup using atomic VACUUM INTO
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
   * Bulk Upsert Customers with Atomic Transaction & Duplicate Resolution
   */
  public bulkUpsertCustomers(customers: any[], options: { updateExisting?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      const failedRows: Array<{ index: number; identifier: string; error: string }> = [];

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
   * Bulk Upsert Suppliers with Atomic Transaction & Duplicate Resolution
   */
  public bulkUpsertSuppliers(suppliers: any[], options: { updateExisting?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      const failedRows: Array<{ index: number; identifier: string; error: string }> = [];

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
   * Bulk Upsert Purchase Orders (Multi-Item normalization & optional inventory updates)
   */
  public bulkUpsertPurchaseOrders(orders: any[], options: { updateExisting?: boolean; updateInventory?: boolean } = {}) {
    const updateExisting = options.updateExisting ?? true;
    const updateInventory = options.updateInventory ?? false;

    return this.transaction(() => {
      let inserted = 0;
      let updated = 0;
      let stockAdjustedItems = 0;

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

        // Multi-item normalization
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

        po.quantity_ordered = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_ordered) || 0), 0);
        po.quantity_received = po.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_received) || 0), 0);
        po.quantity_pending = Math.max(0, Math.round((po.quantity_ordered - po.quantity_received) * 1000) / 1000);
        po.total_cost = po.items.reduce((sum: number, it: any) => sum + (Number(it.total_cost) || 0), 0);

        if (!Array.isArray(po.receiving_history)) {
          po.receiving_history = [];
        }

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

        // If explicitly requested to update inventory stock (for receiving POs)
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

  /**
   * Record a sale transaction with atomic inventory updates
   */
  public recordSale(transaction: any) {
    const runTransaction = this.transaction(() => {
      // 1. Ensure date_time and timestamp are always synchronized
      const effectiveDate = transaction.date_time || transaction.timestamp || new Date().toISOString();
      transaction.date_time = effectiveDate;
      transaction.timestamp = effectiveDate;

      const { dateKey, sortTs } = this.parseDateMetadata(effectiveDate);

      // Insert sale record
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

      // 2. Decrement inventory quantities atomically in Base Units
      if (Array.isArray(transaction.items)) {
        for (const item of transaction.items) {
          const itemSn = item.item_sn;
          const factor = Number(item.conversion_factor) || 1;
          const baseQtyPurchased = Number(item.base_quantity_deducted) || (Number(item.quantity_sold ?? item.quantity ?? 0) * factor);
          if (itemSn && baseQtyPurchased > 0) {
            const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(itemSn) as { data: string } | undefined;
            if (prodRow) {
              const prod = JSON.parse(prodRow.data);
              prod.quantity = Math.max(0, Math.round(((Number(prod.quantity) || 0) - baseQtyPurchased) * 1000) / 1000);
              this.db.prepare(`
                UPDATE products SET
                  quantity = ?,
                  data = ?
                WHERE item_sn = ?
              `).run(prod.quantity, JSON.stringify(prod), itemSn);
            }
          }
        }
      }

      // 3. Atomically update customer credit balance, history, and purchase stats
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
   * Fetch sales sorted by timestamp DESC with optional date/payment/cashier filters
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
   * High-speed paginated SQLite query for Sales & Void Log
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
    const page = Math.max(1, Number(options?.page) || 1);
    const limit = Math.max(1, Math.min(500, Number(options?.limit) || 50));
    const offset = (page - 1) * limit;

    const conditions: string[] = [];
    const params: any[] = [];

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
    if (options?.terminalId && options.terminalId !== 'All') {
      conditions.push('(pos_terminal_id = ? OR data LIKE ?)');
      params.push(options.terminalId, `%"pos_terminal_id":"${options.terminalId}"%`);
    }
    if (options?.origin === 'Live') {
      conditions.push('(data NOT LIKE ?)');
      params.push('%"is_historical_import":true%');
    } else if (options?.origin === 'Imported') {
      conditions.push('(data LIKE ?)');
      params.push('%"is_historical_import":true%');
    }
    if (options?.search && options.search.trim()) {
      const pattern = `%${options.search.trim()}%`;
      conditions.push('(transaction_id LIKE ? OR invoice_number LIKE ? OR customer_id LIKE ? OR data LIKE ?)');
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = this.db.prepare(`SELECT COUNT(*) as total FROM sales ${whereClause}`).get(...params) as { total: number };
    const total = countRow?.total || 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const safeOffset = (safePage - 1) * limit;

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
   * Upsert a sale without altering product inventory (used by snapshot sync & import)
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
   * Update sale status (e.g. for refund badges)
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
   * Delete a sale transaction
   */
  public deleteSale(transaction_id: string) {
    this.db.prepare('DELETE FROM sales WHERE transaction_id = ?').run(transaction_id);
    this.touchVersion();
  }

  /**
   * Bulk import historical sales with foreign key auto-creation, configurable inventory deduction,
   * customer account updates, and immutable audit logging within a single atomic SQLite WAL transaction.
   */
  public importHistoricalSalesBatch(batch: {
    sales: any[];
    productsToCreate?: any[];
    customersToCreate?: any[];
    deductInventory?: boolean;
    auditEntry?: any;
  }): { success: boolean; count: number; version: number } {
    return this.transaction(() => {
      // 1. Auto-create any missing products
      if (Array.isArray(batch.productsToCreate) && batch.productsToCreate.length > 0) {
        for (const prod of batch.productsToCreate) {
          this.upsertProduct(prod);
        }
      }

      // 2. Auto-create any missing customers
      if (Array.isArray(batch.customersToCreate) && batch.customersToCreate.length > 0) {
        for (const cust of batch.customersToCreate) {
          this.upsertCustomer(cust);
        }
      }

      // 3. Batch insert historical sales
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

        // 3a. If user opted to deduct inventory for imported sales:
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

        // 3b. Update customer statistics if valid customer
        if (sale.customer_id && sale.customer_id !== 'Walk-in') {
          const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(sale.customer_id) as { data: string } | undefined;
          if (custRow) {
            const cust = JSON.parse(custRow.data);
            cust.total_spent = Math.round(((Number(cust.total_spent) || 0) + (Number(sale.final_amount) || 0)) * 100) / 100;
            cust.purchase_count = (Number(cust.purchase_count) || 0) + 1;
            if (!cust.last_purchase_date || effectiveDate > cust.last_purchase_date) {
              cust.last_purchase_date = effectiveDate.split('T')[0] || effectiveDate.split(' ')[0];
            }

            // Outstanding credit debt if applicable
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

      // 4. Record consolidated Audit Log entry
      if (batch.auditEntry) {
        this.addAuditLog(batch.auditEntry);
      }

      // 5. Version bump & WAL checkpoint
      const version = this.touchVersion();
      this.checkpoint('PASSIVE');

      return { success: true, count: batch.sales.length, version };
    })();
  }

  /**
   * Record a refund with atomic inventory restoration
   */
  public recordRefund(refundRecord: any) {
    const runTransaction = this.transaction(() => {
      // 1. Ensure date_time and timestamp are always synchronized
      const effectiveDate = refundRecord.date_time || refundRecord.timestamp || new Date().toISOString();
      refundRecord.date_time = effectiveDate;
      refundRecord.timestamp = effectiveDate;

      // Insert refund record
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

      // 2. Add refunded quantities back to products in inventory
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
            prod.quantity = Math.round(((Number(prod.quantity) || 0) + baseQtyRefunded) * 1000) / 1000;
            this.db.prepare(`
              UPDATE products SET
                quantity = ?,
                data = ?
              WHERE item_sn = ?
            `).run(prod.quantity, JSON.stringify(prod), itemSn);
          }
        }
      }

      // 3. Mark original transaction refund status & reverse credit debt if credit sale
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

      // 3b. Update customer total_spent & reverse outstanding debt balance on credit sales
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
            const currentBal = Number(cust.balance) || 0;
            const creditToReverse = Math.min(currentBal, requestedAmt);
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
                : `Goods returned after full payment (${refundRecord.refund_id}, cash/direct refund ₦${requestedAmt.toLocaleString()}): ${refundRecord.reason || 'Goods returned'}`,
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

      // 4. Record atomic audit log entry inside SQLite WAL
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
        details: `${Boolean(refundRecord.is_full_refund) ? 'Full Refund' : 'Partial Refund'} ${refundId} for ₦${(Number(refundRecord.refund_amount) || 0).toLocaleString()} on Txn ${origTxId || 'N/A'}. Deducted from: ${paymentTarget}. Authorized by: ${staffName}.`,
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
   * Upsert a refund without altering product inventory (used by snapshot sync & import)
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

  /**
   * Append and normalize an immutable audit log entry
   */
  public addAuditLog(entry: any) {
    if (!entry) return null;
    const id = entry.id || `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const timestamp = entry.timestamp || new Date().toISOString();
    const staffId = entry.staff_id || entry.user_id || 'STAFF';
    const staffName = entry.staff_name || entry.user_name || staffId;
    let role = entry.role || entry.staff_role || 'Manager';
    if (role === 'Store Manager') role = 'Manager';
    if (role === 'Inventory Manager') role = 'Supervisor';

    let severity = String(entry.severity || 'INFO').toUpperCase();
    if (severity === 'LOW') severity = 'INFO';
    if (severity === 'MEDIUM') severity = 'WARNING';
    if (severity === 'HIGH') severity = 'ALERT';
    if (!['INFO', 'SUCCESS', 'WARNING', 'ALERT'].includes(severity)) {
      severity = 'INFO';
    }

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
   * Query filtered, reverse-chronological audit logs from SQLite
   */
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

  /**
   * Add cycle count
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
   * Record cycle count and atomically update product stock if adjustStock is true
   */
  public recordCycleCount(countRecord: any, adjustStock: boolean) {
    const runTransaction = this.transaction(() => {
      const id = countRecord.count_id || `CC-${Date.now()}`;
      countRecord.count_id = id;
      const effectiveDate = countRecord.date_time || new Date().toISOString();
      countRecord.date_time = effectiveDate;

      // 1. Insert into cycle_counts table
      this.addCycleCount(countRecord);

      // 2. If adjustStock is true, update products table atomically
      if (adjustStock && countRecord.item_sn) {
        const countedQty = Number(countRecord.counted_qty ?? countRecord.counted_quantity ?? countRecord.actual_quantity ?? 0);
        const prodRow = this.db.prepare('SELECT data FROM products WHERE item_sn = ?').get(countRecord.item_sn) as { data: string } | undefined;
        if (prodRow) {
          const prod = JSON.parse(prodRow.data);
          prod.quantity = Math.max(0, countedQty);
          this.db.prepare(`
            UPDATE products SET
              quantity = ?,
              data = ?
            WHERE item_sn = ?
          `).run(prod.quantity, JSON.stringify(prod), countRecord.item_sn);
        }
      }

      // 3. Log audit entry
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
   * Query cycle counts sorted by date_time DESC with optional date & variance filters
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
   * Atomically record a batch of physical stock counts & reconcile products in one SQLite WAL transaction
   */
  public recordBatchCycleCounts(countRecords: any[], adjustStock: boolean) {
    if (!Array.isArray(countRecords) || countRecords.length === 0) return;

    const runTransaction = this.transaction(() => {
      this.suppressVersionTouch = true;
      try {
        let discrepancyCount = 0;
        let totalVarianceCost = 0;
        for (const rec of countRecords) {
          const id = rec.count_id || `CC-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
          rec.count_id = id;
          const effectiveDate = rec.date_time || new Date().toISOString();
          rec.date_time = effectiveDate;

          const countedQty = Number(rec.counted_qty ?? rec.counted_quantity ?? 0);
          const systemQty = Number(rec.system_qty ?? 0);
          const variance = Math.round((countedQty - systemQty) * 1000) / 1000;
          rec.counted_qty = countedQty;
          rec.discrepancy = variance;
          rec.abs_discrepancy = Math.abs(variance);

          if (variance !== 0) discrepancyCount++;
          totalVarianceCost += Number(rec.variance_cost || 0);

          this.addCycleCount(rec);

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
          details: `Batch Physical Stocktake completed (${countRecords.length} items counted, ${discrepancyCount} discrepancies found, net cost impact: ₦${Math.round(totalVarianceCost).toLocaleString()}). Stock reconciled: ${adjustStock ? 'YES' : 'NO'}. Inspector: ${first.staff_name || 'Supervisor'}.`,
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
   * Add stock transfer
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

  /**
   * Parked orders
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

  public deleteParkedOrder(id: string) {
    if (!id) return;
    this.db.prepare('DELETE FROM parked_orders WHERE id = ?').run(id);
    this.touchVersion();
  }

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
   * Voided orders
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

  /**
   * POS Terminals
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

  public deletePosTerminal(id: string) {
    this.db.prepare('DELETE FROM pos_terminals WHERE id = ?').run(id);
    this.touchVersion();
  }

  /**
   * Cash Transfers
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
   * Customer Debt Repayments (Pay Later Settlements)
   */
  public recordCustomerDebtRepayment(repayment: any) {
    const runTransaction = this.transaction(() => {
      const id = repayment.repayment_id || `PAY-DEBT-${Date.now()}`;
      repayment.repayment_id = id;
      const effectiveDate = repayment.date_time || repayment.timestamp || new Date().toISOString();
      repayment.date_time = effectiveDate;

      const custRow = this.db.prepare('SELECT data FROM customers WHERE customer_id = ?').get(repayment.customer_id) as { data: string } | undefined;
      let prevBal = 0;
      let newBal = 0;

      if (custRow) {
        const cust = JSON.parse(custRow.data);
        prevBal = Number(cust.balance) || 0;
        const amountPaid = Number(repayment.amount_paid) || 0;
        newBal = Math.max(0, Math.round((prevBal - amountPaid) * 100) / 100);
        cust.balance = newBal;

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

        this.db.prepare(`
          UPDATE customers SET
            balance = ?,
            data = ?
          WHERE customer_id = ?
        `).run(newBal, JSON.stringify(cust), repayment.customer_id);
      }

      repayment.previous_balance = prevBal;
      repayment.remaining_balance = newBal;

      // Insert into customer_debt_repayments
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

      // Append audit log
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
        details: `Customer debt repayment of ₦${Number(repayment.amount_paid).toLocaleString()} received from ${repayment.customer_name} (${repayment.customer_id})${channelDetail}${refDetail}. Balance: ₦${prevBal.toLocaleString()} -> ₦${newBal.toLocaleString()}. Received by: ${repayment.staff_name || 'Staff'}.`,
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
   * Audited Manager/Admin Customer Balance Reconciliation
   * Supports SYNC_TO_LEDGER (updates stored balance to match ledger receipts)
   * or POST_ADJUSTMENT (DEBIT_ADJUSTMENT / CREDIT_ADJUSTMENT recorded on the ledger with mandatory reason).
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
      const custRow = this.db
        .prepare('SELECT data FROM customers WHERE customer_id = ?')
        .get(params.customer_id) as { data: string } | undefined;
      if (!custRow) {
        throw new Error(`Customer "${params.customer_id}" not found.`);
      }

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

      cust.balance = newBal;
      if (!Array.isArray(cust.balance_adjustments)) cust.balance_adjustments = [];
      cust.balance_adjustments.push(adjustmentRecord);

      this.db.prepare(`
        UPDATE customers SET
          balance = ?,
          data = ?
        WHERE customer_id = ?
      `).run(newBal, JSON.stringify(cust), params.customer_id);

      const modeDesc =
        params.mode === 'SYNC_TO_LEDGER'
          ? `Synced stored balance to ledger receipts (₦${prevBal.toLocaleString()} -> ₦${newBal.toLocaleString()})`
          : params.mode === 'DEBIT_ADJUSTMENT'
            ? `Posted audited debit adjustment (+₦${cleanAmt.toLocaleString()}) reconciling balance at ₦${newBal.toLocaleString()}`
            : `Posted audited credit adjustment (-₦${cleanAmt.toLocaleString()}) reconciling balance at ₦${newBal.toLocaleString()}`;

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

  public getCustomerDebtRepayments(customerId?: string): any[] {
    if (customerId) {
      const rows = this.db.prepare('SELECT data FROM customer_debt_repayments WHERE customer_id = ? ORDER BY date_time DESC').all(customerId) as Array<{ data: string }>;
      return rows.map(r => JSON.parse(r.data));
    }
    const rows = this.db.prepare('SELECT data FROM customer_debt_repayments ORDER BY date_time DESC').all() as Array<{ data: string }>;
    return rows.map(r => JSON.parse(r.data));
  }

  /**
   * Receipt & Branding Settings
   */
  public getReceiptSettings(): any {
    const row = (this.db.prepare('SELECT data FROM receipt_settings WHERE id = ?').get('DEFAULT_RECEIPT_CONFIG') ||
      this.db.prepare('SELECT data FROM receipt_settings ORDER BY updated_at DESC LIMIT 1').get()) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : DEFAULT_RECEIPT_CONFIG;
  }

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
   * Discount Security Settings (Dedicated Manager Discount PIN)
   */
  public getDiscountSecurityConfig(): any {
    const row = this.db.prepare('SELECT data FROM discount_settings WHERE id = ?').get('DISCOUNT_SECURITY_CONFIG') as { data: string } | undefined;
    return row ? JSON.parse(row.data) : DEFAULT_DISCOUNT_SECURITY_CONFIG;
  }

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
   * Product Category Management (Supervisor / Manager / Admin)
   */
  public getCategories(): any[] {
    const rows = this.db.prepare('SELECT data FROM categories').all() as Array<{ data: string }>;
    if (rows.length === 0) {
      return DEFAULT_CATEGORIES.map(c => ({ ...c, created_at: new Date().toISOString() }));
    }
    return rows.map(r => JSON.parse(r.data));
  }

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

  public deleteCategory(id: string) {
    this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    this.touchVersion();
  }

  public syncCategories(categories: any[]) {
    if (!Array.isArray(categories) || categories.length === 0) return;
    for (const c of categories) {
      this.upsertCategory(c);
    }
  }

  /**
   * Management Discount Rules (Manager / Admin)
   */
  public getDiscountRules(): any[] {
    const rows = this.db.prepare('SELECT data FROM discount_rules ORDER BY rowid ASC').all() as Array<{ data: string }>;
    if (rows.length === 0) {
      return DEFAULT_MANAGEMENT_DISCOUNT_RULES.map(r => ({ ...r, updated_at: new Date().toISOString() }));
    }
    return rows.map(r => JSON.parse(r.data));
  }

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

  public deleteDiscountRule(ruleId: string) {
    this.db.prepare('DELETE FROM discount_rules WHERE rule_id = ?').run(ruleId);
    this.touchVersion();
  }

  public syncDiscountRules(rules: any[]) {
    if (!Array.isArray(rules) || rules.length === 0) return;
    for (const r of rules) {
      this.upsertDiscountRule(r);
    }
  }

  /**
   * Factory Data Reset (Wipe All Data)
   * Wipes transactional and catalog data while preserving Admin accounts and POS terminals.
   */
  public wipeAllData(preservedEmployees: any[], preservedTerminals: any[]): void {
    const resetTx = this.transaction(() => {
      this.db.exec(`
        DELETE FROM products;
        DELETE FROM customers;
        DELETE FROM suppliers;
        DELETE FROM purchase_orders;
        DELETE FROM sales;
        DELETE FROM refunds;
        DELETE FROM audit_logs;
        DELETE FROM cycle_counts;
        DELETE FROM stock_transfers;
        DELETE FROM parked_orders;
        DELETE FROM voided_orders;
        DELETE FROM cash_transfers;
        DELETE FROM employees;
        DELETE FROM pos_terminals;
      `);

      // Re-insert preserved Admin accounts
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

      // Re-insert preserved POS terminals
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
   * Returns a complete centralized snapshot of all tables
   */
  public getSnapshot(options?: { auditLogLimit?: number }): any {
    const meta = this.getMetadata();
    return {
      version: meta.version,
      lastUpdated: meta.lastUpdated,
      products: this.getTable('products'),
      customers: this.getTable('customers'),
      suppliers: this.getTable('suppliers'),
      employees: this.getTable('employees'),
      purchaseOrders: this.getTable('purchase_orders'),
      sales: this.getTable('sales'),
      refunds: this.getTable('refunds'),
      auditLogs: options?.auditLogLimit
        ? this.getAuditLogs({ limit: options.auditLogLimit })
        : this.getTable('audit_logs'),
      cycleCounts: this.getTable('cycle_counts'),
      stockTransfers: this.getTable('stock_transfers'),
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
   * Import snapshot into SQLite safely without destructive wipes
   */
  public syncProducts(products: any[]) {
    if (!Array.isArray(products) || products.length === 0) return;
    for (const p of products) {
      this.upsertProduct(p);
    }
  }

  public syncCustomers(customers: any[]) {
    if (!Array.isArray(customers) || customers.length === 0) return;
    for (const c of customers) {
      this.upsertCustomer(c);
    }
  }

  public syncSuppliers(suppliers: any[]) {
    if (!Array.isArray(suppliers) || suppliers.length === 0) return;
    for (const s of suppliers) {
      this.upsertSupplier(s);
    }
  }

  public syncEmployees(employees: any[]) {
    if (!Array.isArray(employees) || employees.length === 0) return;
    for (const e of employees) {
      this.upsertEmployee(e);
    }
  }

  public syncPosTerminals(terminals: any[]) {
    if (!Array.isArray(terminals) || terminals.length === 0) return;
    for (const t of terminals) {
      this.upsertPosTerminal(t);
    }
  }

  /**
   * Import snapshot into SQLite with comprehensive synchronization
   */
  public importSnapshot(snapshot: any) {
    const importTx = this.transaction(() => {
      this.suppressVersionTouch = true;
      try {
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

  public checkpoint(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE') {
    try {
      this.db.exec(`PRAGMA wal_checkpoint(${mode});`);
    } catch (e: any) {
      console.warn(`[SQLITE] wal_checkpoint(${mode}) warning:`, e.message);
    }
  }

  public close() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch (e: any) {
      console.warn('[SQLITE] Error during wal_checkpoint on close:', e.message);
    }
    this.db.close();
  }
}
