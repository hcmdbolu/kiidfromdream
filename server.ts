/**
 * SmartSales POS — Centralized Express & Real-Time Sync Server (server.ts)
 *
 * Core backend server powering both the Electron desktop app and LAN-connected
 * POS terminals. Responsibilities include:
 *  - Persistence: Maintains a fast in-memory snapshot (`db`) backed by an atomic
 *    SQLite WAL database (`PosDatabase`) plus debounced/sync JSON safety backups.
 *  - Real-Time Sync: Broadcasts state changes to all connected terminals over
 *    Server-Sent Events (`/api/events`) with an incremental polling fallback.
 *  - Security: Handles staff authentication with brute-force lockout protection,
 *    cryptographic PIN hashing, role checks, and immutable audit logging.
 *  - Business Operations: Exposes REST APIs for sales, atomic inventory updates,
 *    validated refunds, parked/voided orders, customer credit/debt ledgers,
 *    product catalog & categories, physical cycle counts, stock transfers,
 *    multi-item purchase orders & receiving, discount policies, cash-to-bank
 *    reconciliation, image uploads, receipt branding, and backup/restore/mirroring.
 *  - Frontend Delivery: Mounts Vite dev middleware in development or serves the
 *    compiled SPA bundle in production, and flushes/checkpoints cleanly on exit.
 */
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { randomBytes } from 'crypto';
import { PosDatabase } from './server/db/sqlite.ts';
import { verifyPin, hashPin, isHashedPin, createSessionToken, verifySessionToken, sha256 } from './src/utils/security.ts';

// Resolve ESM equivalents of CommonJS __filename and __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Server mode and listening port
const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

// Resolve persistent data directory (explicit POS_DATA_DIR -> OS Roaming AppData -> local ./data)
const defaultDataDir = process.env.POS_DATA_DIR || (
  process.env.APPDATA
    ? path.resolve(process.env.APPDATA, 'smart-sales', 'data')
    : path.resolve(__dirname, 'data')
);
const DATA_DIR = defaultDataDir;
const DB_FILE = path.resolve(DATA_DIR, 'pos_database.json');
const SEED_FILE = process.env.POS_SEED_FILE || path.resolve(__dirname, 'src', 'data', 'seedData.json');

// Ensure the local directory for uploaded product images exists before handling requests
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Per-installation session-signing secret: generated once, stored in the data folder, and exported
// to the token helpers. Replaces the old hard-coded constant so session tokens cannot be forged.
if (!process.env.SESSION_SECRET) {
  const secretPath = path.resolve(DATA_DIR, 'session_secret.key');
  try {
    if (fs.existsSync(secretPath)) {
      process.env.SESSION_SECRET = fs.readFileSync(secretPath, 'utf-8').trim();
    }
    if (!process.env.SESSION_SECRET) {
      const generated = randomBytes(32).toString('hex');
      fs.writeFileSync(secretPath, generated, { encoding: 'utf-8', mode: 0o600 });
      process.env.SESSION_SECRET = generated;
    }
  } catch (err: any) {
    // Last resort: a random in-memory secret (sessions reset on restart but are still unforgeable)
    process.env.SESSION_SECRET = randomBytes(32).toString('hex');
    console.warn('[SERVER] Could not persist session secret, using in-memory secret:', err?.message);
  }
}

/**
 * In-memory snapshot schema representing every operational table and store
 * configuration object synchronized between the server and POS terminals.
 */
// Interface for Centralized Database
interface CentralDatabase {
  version: number;
  lastUpdated: string;
  products: any[];
  customers: any[];
  suppliers: any[];
  employees: any[];
  purchaseOrders: any[];
  sales: any[];
  salesMeta?: { totalCount: number; loadedCount: number; windowDays: number | null; cutoffDate: string | null; hasMore: boolean };
  refunds: any[];
  auditLogs: any[];
  cycleCounts: any[];
  stockTransfers: any[];
  parkedOrders: any[];
  voidedOrders: any[];
  posTerminals: any[];
  cashTransfers: any[];
  receiptSettings?: any;
  discountSecurityConfig?: any;
  categories?: any[];
  discountRules?: any[];
  customerDebtRepayments?: any[];
}

// In-memory Database instance (fast read mirror kept in sync with SQLite)
let db: CentralDatabase;

// Active Server-Sent Events (SSE) response streams for connected POS terminals
const sseClients = new Set<Response>();

/**
 * Pushes a real-time `pos_update` event containing the latest database version
 * and changed payload to every connected terminal over SSE, pruning broken streams.
 */
function broadcast(eventType: string, payload: any) {
  const data = JSON.stringify({
    type: eventType,
    version: db.version,
    timestamp: new Date().toISOString(),
    payload,
  });

  for (const res of sseClients) {
    try {
      res.write(`event: pos_update\ndata: ${data}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Primary SQLite database controller (WAL-backed persistent storage)
const sqliteDb = new PosDatabase(DATA_DIR);

/** Removes password & PIN hashes before sending staff records to any client screen. */
const sanitizeEmployee = (emp: any) => {
  if (!emp || typeof emp !== 'object') return emp;
  const { pin, password, ...safe } = emp;
  return safe;
};

const sanitizeEmployees = (list: any[]) => (Array.isArray(list) ? list.map(sanitizeEmployee) : []);

/** Builds the client-facing DB snapshot payload (windowed recent sales + sanitized staff records). */
const buildClientDbPayload = () => ({
  ...db,
  employees: sanitizeEmployees(db.employees),
});

/** Writes timestamped crash/unhandled error stack traces to `crash.log` (rotates if > 2 MB). */
function writeServerCrashLog(source: string, err: unknown) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const logPath = path.resolve(DATA_DIR, 'crash.log');
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > 2 * 1024 * 1024) {
        fs.renameSync(logPath, path.resolve(DATA_DIR, 'crash.log.old'));
      }
    } catch { }
    const msg = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack || ''}` : String(err);
    fs.appendFileSync(logPath, `\n[${new Date().toISOString()}] [SERVER:${source}]\n${msg}\n`, 'utf-8');
  } catch { }
}

/**
 * Hydrates the in-memory `CentralDatabase` mirror from SQLite (loading up to
 * 500 recent audit log entries and the last 180 days of sales to keep startup
 * payloads and RAM flat even as multi-year sales history grows).
 */
function loadDatabase(): CentralDatabase {
  try {
    const snapshot = sqliteDb.getSnapshot({ auditLogLimit: 500, salesWindowDays: 180 });
    if (snapshot && Array.isArray(snapshot.sales) && Array.isArray(snapshot.products)) {
      console.log(`[SQLITE] Database loaded successfully (v${snapshot.version}, sales: ${snapshot.sales.length}/${snapshot.salesMeta?.totalCount ?? snapshot.sales.length})`);
      return snapshot;
    }
  } catch (err) {
    console.error('[SQLITE] Error loading existing database from SQLite:', err);
  }

  return sqliteDb.getSnapshot({ auditLogLimit: 500, salesWindowDays: 180 });
}

// State flags for debouncing and serializing background JSON backup mirror writes
let jsonBackupTimer: ReturnType<typeof setTimeout> | null = null;
let jsonBackupInFlight = false;
let jsonBackupDirty = false;

/**
 * Asynchronously writes a JSON safety mirror (`pos_database.json`) via atomic
 * temp-file write + rename so checkout requests are never blocked on disk I/O.
 * If another write arrives while one is in flight, marks dirty and reschedules.
 */
function flushJsonBackupAsync(dataToSave: CentralDatabase) {
  if (jsonBackupInFlight) {
    jsonBackupDirty = true;
    return;
  }
  jsonBackupInFlight = true;
  jsonBackupDirty = false;
  const tempFile = `${DB_FILE}.tmp.${Date.now()}`;
  const payload = JSON.stringify(dataToSave);
  fs.promises
    .mkdir(DATA_DIR, { recursive: true })
    .then(() => fs.promises.writeFile(tempFile, payload, 'utf-8'))
    .then(() => fs.promises.rename(tempFile, DB_FILE))
    .catch((jsonErr: any) => {
      console.warn('[BACKUP] Failed writing async JSON backup:', jsonErr?.message || jsonErr);
    })
    .finally(() => {
      jsonBackupInFlight = false;
      if (jsonBackupDirty) {
        scheduleJsonBackup(db);
      }
    });
}

/**
 * Debounces background JSON mirror backups by 30 seconds to reduce disk churn
 * during rapid bursts of POS transactions.
 */
function scheduleJsonBackup(dataToSave: CentralDatabase) {
  jsonBackupDirty = true;
  if (jsonBackupTimer) return;
  jsonBackupTimer = setTimeout(() => {
    jsonBackupTimer = null;
    flushJsonBackupAsync(dataToSave);
  }, 30000);
}

/**
 * Immediately flushes the JSON mirror backup synchronously (canceling any
 * pending async timer). Used during critical operations like restores and shutdown.
 */
function flushJsonBackupSync(dataToSave: CentralDatabase = db) {
  if (jsonBackupTimer) {
    clearTimeout(jsonBackupTimer);
    jsonBackupTimer = null;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tempFile = `${DB_FILE}.tmp.${Date.now()}`;
    fs.writeFileSync(tempFile, JSON.stringify(dataToSave), 'utf-8');
    fs.renameSync(tempFile, DB_FILE);
    jsonBackupDirty = false;
  } catch (jsonErr: any) {
    console.warn('[BACKUP] Failed writing sync JSON backup:', jsonErr?.message || jsonErr);
  }
}

/**
 * Advances the database version counter and timestamp after a state change.
 * Optionally re-imports a full snapshot into SQLite (e.g., on restore) and
 * schedules or immediately flushes the JSON safety backup.
 */
function saveDatabase(
  dataToSave: CentralDatabase = db,
  options: { fullSnapshot?: boolean; syncBackup?: boolean } = {}
): boolean {
  try {
    if (options.fullSnapshot) {
      sqliteDb.importSnapshot(dataToSave);
      sqliteDb.checkpoint('PASSIVE');
    }
    dataToSave.version = sqliteDb.touchVersion();
    dataToSave.lastUpdated = new Date().toISOString();

    if (options.syncBackup) {
      flushJsonBackupSync(dataToSave);
    } else {
      scheduleJsonBackup(dataToSave);
    }

    return true;
  } catch (err: any) {
    console.error('[SQLITE] Failed to save database to SQLite:', err);
    return false;
  }
}

// Initialize database in memory on server boot
db = loadDatabase();

/** Reads the active store currency symbol from memory or SQLite, defaulting to `₦`. */
const getServerCurrency = (): string => {
  const sym = db?.receiptSettings?.currency_symbol;
  if (typeof sym === 'string' && sym.trim()) return sym.trim();
  return sqliteDb.getCurrencySymbol() || '₦';
};

// Create Express app with a 15MB JSON body limit to allow base64 images and full backup restores
const app = express();
app.use(express.json({ limit: '15mb' }));

// Serve static image uploads & public assets
app.use('/uploads', express.static(UPLOADS_DIR));
const PUBLIC_DIR = path.join(__dirname, 'public');
if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR));
}

// Health check endpoint polled by Electron at startup to confirm the server is accepting requests
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    version: db ? db.version : 1,
    time: new Date().toISOString(),
  });
});

// -------------------------------------------------------------
// AUTH & SECURITY MIDDLEWARE
// -------------------------------------------------------------

/**
 * Express middleware that verifies a signed POS session token from either
 * `Authorization: Bearer <token>` or `x-session-token`. Direct loopback
 * requests from the local Electron desktop client are permitted automatically;
 * unauthenticated remote network clients receive HTTP 401.
 */
function requireAuth(req: Request, res: Response, next: any) {
  const authHeader = req.headers['authorization'];
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (req.headers['x-session-token'] as string);
  const isLocal = req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';

  if (token) {
    const verified = verifySessionToken(token);
    if (verified.valid) {
      // Re-check the live staff record so deactivated/removed staff lose access immediately
      // and the role always reflects the current database (not what was signed at login).
      const emp = (db?.employees || []).find((e: any) => e.staff_id === verified.staffId);
      if (emp && String(emp.status || '').toLowerCase() !== 'inactive') {
        (req as any).user = { ...verified, role: emp.role };
        return next();
      }
    }
  }

  // Allow local desktop app client directly
  if (isLocal) {
    return next();
  }

  return res.status(401).json({ success: false, error: 'Unauthorized: Valid POS session token required' });
}

/**
 * Role-based access control middleware factory. Restricts a route to callers
 * whose verified session role appears in `allowedRoles` (while allowing direct
 * local desktop requests without an attached token), returning HTTP 403 otherwise.
 * Unlike `requireAuth` it resolves the token itself, so it can be used on its own.
 */
function requireRole(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (req.headers['x-session-token'] as string);
    const isLocal = req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';

    let user = (req as any).user;
    if (!user && token) {
      const verified = verifySessionToken(token);
      if (verified.valid) {
        const emp = (db?.employees || []).find((e: any) => e.staff_id === verified.staffId);
        if (emp && String(emp.status || '').toLowerCase() !== 'inactive') {
          user = { ...verified, role: emp.role };
          (req as any).user = user;
        }
      }
    }

    if (isLocal && !user) {
      return next();
    }
    if (user && allowedRoles.includes(user.role)) {
      return next();
    }
    return res.status(403).json({ success: false, error: `Forbidden: Requires ${allowedRoles.join(' or ')} permission` });
  };
}

/**
 * Builds a tamper-evident server audit log entry chained via SHA-256 to the
 * previous audit entry's hash (`previous_hash`), replacing legacy fake hashes.
 */
function buildServerAuditEntry(fields: {
  idPrefix?: string;
  timestamp?: string;
  staff_id: string;
  staff_name: string;
  role?: string;
  staff_role?: string;
  category: string;
  action: string;
  details: string;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL' | 'SUCCESS';
  metadata?: any;
  data?: any;
}) {
  const ts = fields.timestamp || new Date().toISOString();
  const prevLog = Array.isArray(db?.auditLogs) && db.auditLogs.length > 0 ? db.auditLogs[0] : null;
  const previousHash = prevLog?.hash || prevLog?.tamper_hash || 'GENESIS_0000000000000000';
  const id = `${fields.idPrefix || 'AUDIT'}-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
  const role = fields.staff_role || fields.role || 'Staff';
  const payload = `${id}|${ts}|${fields.staff_id}|${fields.category}|${fields.action}|${fields.details}|${previousHash}`;
  const hash = sha256(payload);
  return {
    id,
    timestamp: ts,
    staff_id: fields.staff_id,
    staff_name: fields.staff_name,
    role,
    staff_role: role,
    category: fields.category,
    action: fields.action,
    details: fields.details,
    severity: fields.severity || 'INFO',
    ...(fields.metadata !== undefined ? { metadata: fields.metadata } : {}),
    ...(fields.data !== undefined ? { data: fields.data } : {}),
    previous_hash: previousHash,
    hash,
    tamper_hash: hash,
  };
}

// -------------------------------------------------------------
// REST API ENDPOINTS
// -------------------------------------------------------------

// Rate limiting tracker for authentication endpoint to prevent brute-force attacks
interface LoginAttemptRecord {
  attempts: number;
  lockedUntil: number; // timestamp in ms
  firstFailedAt: number;
}
const loginAttemptsMap = new Map<string, LoginAttemptRecord>();
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes lockout
const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;    // 5 minutes sliding window

// Cleanup expired rate limit records periodically
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of loginAttemptsMap.entries()) {
    if (record.lockedUntil < now && now - record.firstFailedAt > ATTEMPT_WINDOW_MS) {
      loginAttemptsMap.delete(key);
    }
  }
}, 10 * 60 * 1000);

// 0. Staff Central Authentication & Token Issuance with Brute-Force Rate Limiting
// Supports username+PIN login and cashier quick-PIN login, enforces a 15-minute
// lockout after 5 failures within 5 minutes, upgrades legacy plain-text PINs to
// salted hashes on first login, and returns a signed session token.
app.post('/api/auth/login', (req: Request, res: Response) => {
  try {
    const { username, pin } = req.body;
    if (!pin && !username) {
      return res.status(400).json({ success: false, error: 'Username or security PIN is required' });
    }

    const cleanPin = String(pin || '').trim();
    const cleanId = String(username || '').trim().toLowerCase();
    const ip = req.ip || req.socket.remoteAddress || 'local';
    const rateLimitKey = cleanId ? `${ip}:${cleanId}` : `${ip}:pin`;

    const now = Date.now();
    const record = loginAttemptsMap.get(rateLimitKey);

    // 1. Check if terminal / user is currently locked out
    if (record && record.lockedUntil > now) {
      const remainingSeconds = Math.ceil((record.lockedUntil - now) / 1000);
      const remainingMinutes = Math.ceil(remainingSeconds / 60);
      return res.status(429).json({
        success: false,
        error: `Too many failed login attempts. Terminal locked for security. Please retry in ${remainingMinutes} minute${remainingMinutes > 1 ? 's' : ''} (${remainingSeconds}s) or contact an administrator.`,
        retryAfterSeconds: remainingSeconds,
        isLocked: true,
      });
    }

    // 2. Validate credentials against central employee store
    let staff = null;
    if (cleanId) {
      staff = db.employees.find(
        e => (e.staff_id.toLowerCase() === cleanId ||
          e.staff_name.toLowerCase() === cleanId ||
          (e.username && e.username.toLowerCase() === cleanId) ||
          (cleanId === 'admin' && (e.role === 'Admin' || e.role === 'Super Admin')) ||
          (cleanId === 'boluwatife' && e.role === 'Super Admin')) &&
          (verifyPin(cleanPin, e.pin) || (e.password && verifyPin(cleanPin, e.password)))
      );
    } else if (cleanPin) {
      // Cashier quick PIN entry mode (matches active staff by unique PIN)
      staff = db.employees.find(
        e => (e.status !== 'Inactive') &&
          (verifyPin(cleanPin, e.pin) || (e.password && verifyPin(cleanPin, e.password)))
      );
    }

    // 3. Failed attempt handling
    if (!staff) {
      const currentAttempts = (record && (now - record.firstFailedAt < ATTEMPT_WINDOW_MS))
        ? record.attempts + 1
        : 1;
      const firstFailedAt = (record && (now - record.firstFailedAt < ATTEMPT_WINDOW_MS))
        ? record.firstFailedAt
        : now;

      if (currentAttempts >= MAX_LOGIN_ATTEMPTS) {
        const lockedUntil = now + LOCKOUT_DURATION_MS;
        loginAttemptsMap.set(rateLimitKey, { attempts: currentAttempts, lockedUntil, firstFailedAt });
        const remainingSeconds = Math.ceil(LOCKOUT_DURATION_MS / 1000);
        return res.status(429).json({
          success: false,
          error: `Too many failed login attempts. Terminal locked for security for 15 minutes.`,
          retryAfterSeconds: remainingSeconds,
          isLocked: true,
        });
      } else {
        loginAttemptsMap.set(rateLimitKey, { attempts: currentAttempts, lockedUntil: 0, firstFailedAt });
        const remaining = MAX_LOGIN_ATTEMPTS - currentAttempts;
        return res.status(401).json({
          success: false,
          error: `Invalid credentials. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before security lockout.`,
          attemptsRemaining: remaining,
        });
      }
    }

    // 4. Inactive staff account check
    if (staff.status && staff.status.toLowerCase() === 'inactive') {
      return res.status(403).json({
        success: false,
        error: 'This staff account has been deactivated. Please contact store management.',
      });
    }

    // 5. Successful login: Clear failed attempts for this key
    loginAttemptsMap.delete(rateLimitKey);
    // If admin signs in, also clear any general locks
    if (staff.role === 'Admin') {
      loginAttemptsMap.clear();
    }

    // Auto-upgrade legacy plain PIN to cryptographic hash
    if (!isHashedPin(staff.pin) && cleanPin) {
      staff.pin = hashPin(cleanPin);
      sqliteDb.upsertEmployee(staff);
    }

    const token = createSessionToken(staff.staff_id, staff.role);
    res.json({
      success: true,
      token,
      staff: {
        staff_id: staff.staff_id,
        staff_name: staff.staff_name,
        role: staff.role,
        shift_time: staff.shift_time,
        username: staff.username,
        phone_number: staff.phone_number,
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Server-side PIN verification endpoint so client screens never need staff PIN/password hashes
app.post('/api/auth/verify-pin', (req: Request, res: Response) => {
  try {
    const { mode = 'STAFF', staff_id, pin, allowed_roles, action_description } = req.body || {};
    const cleanPin = typeof pin === 'string' ? pin.trim() : String(pin || '').trim();
    if (!cleanPin) {
      return res.status(400).json({ success: false, error: 'PIN or password is required.' });
    }
    if (!Array.isArray(db.employees) || db.employees.length === 0) {
      db.employees = sqliteDb.getTable('employees');
    }

    if (mode === 'OVERRIDE') {
      const roles: string[] = Array.isArray(allowed_roles) && allowed_roles.length > 0
        ? allowed_roles
        : ['Manager', 'Admin', 'Supervisor', 'Super Admin'];
      const matched = db.employees.find(
        e => e && String(e.status || 'Active').toLowerCase() !== 'inactive' &&
          roles.includes(e.role) &&
          (verifyPin(cleanPin, e.pin) || (e.password ? verifyPin(cleanPin, e.password) : false))
      );
      if (!matched) {
        const failLog = buildServerAuditEntry({
          staff_id: (req as any).user?.staffId || 'STAFF',
          staff_name: (req as any).user?.staffId || 'Staff',
          role: (req as any).user?.role || 'Staff',
          category: 'Security',
          action: 'LOGIN_FAILED',
          details: `Failed PIN override attempt for: "${action_description || 'Privileged action'}".`,
          severity: 'ALERT',
        });
        db.auditLogs.unshift(failLog);
        sqliteDb.addAuditLog(failLog);
        return res.status(401).json({ success: false, error: `Invalid ${roles.join('/')} PIN.` });
      }
      if (!isHashedPin(matched.pin)) {
        matched.pin = hashPin(cleanPin);
        sqliteDb.upsertEmployee(matched);
      }
      const okLog = buildServerAuditEntry({
        staff_id: matched.staff_id,
        staff_name: matched.staff_name,
        role: matched.role,
        category: 'Security',
        action: 'MANAGER_OVERRIDE',
        details: `Override approved by ${matched.staff_name} (${matched.role}) for action: "${action_description || 'Privileged action'}".`,
        severity: 'WARNING',
      });
      db.auditLogs.unshift(okLog);
      sqliteDb.addAuditLog(okLog);
      broadcast('AUDIT_LOG_RECORDED', { auditLog: okLog });
      return res.json({ success: true, staff: sanitizeEmployee(matched) });
    }

    // Specific staff member PIN check
    const staff = db.employees.find(e => e.staff_id === staff_id);
    if (!staff) {
      return res.status(404).json({ success: false, error: 'Staff account not found.' });
    }
    const isCorrect = verifyPin(cleanPin, staff.pin) || (staff.password ? verifyPin(cleanPin, staff.password) : false);
    if (!isCorrect) {
      const failLog = buildServerAuditEntry({
        staff_id: staff.staff_id,
        staff_name: staff.staff_name,
        role: staff.role,
        category: 'Security',
        action: 'LOGIN_FAILED',
        details: `Incorrect PIN entered for staff ${staff.staff_name} (${staff.staff_id}).`,
        severity: 'WARNING',
      });
      db.auditLogs.unshift(failLog);
      sqliteDb.addAuditLog(failLog);
      return res.status(401).json({ success: false, error: 'Incorrect 4-digit PIN.' });
    }
    if (!isHashedPin(staff.pin)) {
      staff.pin = hashPin(cleanPin);
      sqliteDb.upsertEmployee(staff);
    }
    return res.json({ success: true, staff: sanitizeEmployee(staff) });
  } catch (err: any) {
    console.error('Error in /api/auth/verify-pin:', err);
    return res.status(500).json({ success: false, error: err.message || 'PIN verification failed' });
  }
});

// Admin-only manual security lockout reset: clears all active login lockouts across terminals
app.post('/api/auth/unlock', (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (req.headers['x-session-token'] as string);
    const session = verifySessionToken(token);
    if (!session.valid || (session.role !== 'Admin' && session.role !== 'Super Admin')) {
      return res.status(403).json({ success: false, error: 'Admin privileges required to clear terminal lockouts' });
    }
    loginAttemptsMap.clear();
    res.json({ success: true, message: 'All security lockouts have been reset.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Super-Admin-only Factory Data Reset:
// Requires the exact "RESET" keyword plus verified Super Admin credentials before
// permanently wiping operational SQLite tables and broadcasting a clean slate to terminals.
app.post('/api/admin/factory-reset', requireRole('Super Admin'), (req: Request, res: Response) => {
  try {
    const { adminPin, resetKeyword } = req.body;

    // 1. Strict confirmation keyword check
    if (!resetKeyword || resetKeyword.trim().toUpperCase() !== 'RESET') {
      return res.status(400).json({
        success: false,
        error: 'Confirmation keyword "RESET" is strictly required.'
      });
    }

    // 2. Authenticate Super Admin credentials
    const cleanPin = (adminPin || '').trim();
    if (!cleanPin) {
      return res.status(401).json({
        success: false,
        error: 'Super Admin password or security PIN is required.'
      });
    }

    // Check against Super Admin record in SQLite or fallback target
    const superAdminRow = sqliteDb.getById<{ staff_id: string; username: string; role: string; pin: string; password?: string }>(
      'employees',
      'username',
      'Boluwatife'
    );

    // Only the real Super Admin credential is accepted (the old hard-coded fallback code was removed)
    const isMatch = superAdminRow
      ? Boolean(verifyPin(cleanPin, superAdminRow.pin) || (superAdminRow.password && verifyPin(cleanPin, superAdminRow.password)))
      : false;

    if (!isMatch) {
      console.warn('[SERVER] Unauthorized Factory Data Reset attempt with invalid password/PIN');
      return res.status(403).json({
        success: false,
        error: 'Incorrect Super Admin password or security PIN. Factory reset aborted.'
      });
    }

    // 3. Take a safety snapshot first so an accidental reset can be undone, then wipe all modules
    try { sqliteDb.createMigrationBackup('pre-factory-reset'); } catch (e: any) { console.warn('[SERVER] Pre-reset backup failed:', e?.message); }
    const { version, lastUpdated } = sqliteDb.factoryReset();

    // 4. Synchronize in-memory database representation & backup file
    db = loadDatabase();
    saveDatabase(db);

    // 5. Broadcast reset event across all connected SSE terminals
    broadcast('FACTORY_DATA_RESET', {
      version,
      lastUpdated,
      db,
      message: 'System has undergone a full Factory Data Reset. Fresh state initialized.',
    });
    broadcast('FACTORY_RESET_COMPLETED', {
      version,
      lastUpdated,
      db,
      message: 'Factory Data Reset completed successfully.',
    });

    console.log(`[SERVER] Strict Factory Data Reset completed by Super Admin Boluwatife. Version: ${version}`);
    res.json({
      success: true,
      version,
      lastUpdated,
      db,
      message: 'All system data wiped successfully. Production clean state initialized.'
    });
  } catch (err: any) {
    console.error('[SERVER] Factory Data Reset failed:', err);
    res.status(500).json({ success: false, error: err.message || 'Factory Data Reset failed.' });
  }
});

// 1. Server Status (note: `/api/health` is registered above prior to auth middleware)
// Diagnostic overview returning server timestamp, version, connected terminal count, and record counts
app.get('/api/status', (req: Request, res: Response) => {
  res.json({
    status: 'online',
    serverTime: new Date().toISOString(),
    version: db.version,
    lastUpdated: db.lastUpdated,
    connectedTerminals: sseClients.size,
    counts: {
      sales: db.sales.length,
      products: db.products.length,
      customers: db.customers.length,
      employees: db.employees.length,
      refunds: db.refunds.length,
    },
  });
});

// 2. Real-Time Server-Sent Events (SSE) stream
// Keeps an open HTTP stream per POS terminal to push live updates and 15s keep-alive heartbeats
app.get('/api/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable buffering for Nginx/proxies
  res.flushHeaders?.();

  // Send initial ping and current version
  res.write(`event: init\ndata: ${JSON.stringify({ version: db.version, serverTime: new Date().toISOString() })}\n\n`);

  sseClients.add(res);

  // Heartbeat keep-alive every 15s
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// 3. Incremental polling fallback (for terminals with SSE reconnection delays)
// Returns the full database only when the client's known version lags behind the server
app.get('/api/poll', (req: Request, res: Response) => {
  const clientVersion = Number(req.query.version) || 0;
  if (clientVersion === db.version) {
    return res.json({ hasUpdates: false, version: db.version });
  }

  res.json({
    hasUpdates: true,
    version: db.version,
    lastUpdated: db.lastUpdated,
    db: buildClientDbPayload(),
  });
});

// 4. Get complete centralized DB snapshot for initial client hydration (windowed recent sales + sanitized staff)
app.get('/api/db', (req: Request, res: Response) => {
  res.json(buildClientDbPayload());
});

// 4b. Hardware Barcode Scanner Ingest & SSE Broadcast
// Accepts barcode scans posted by external/USB HID scanner bridges and pushes them to active screens
app.post('/api/hardware/scan', requireAuth, (req: Request, res: Response) => {
  try {
    const { barcode, source = 'hardware-hid', terminalId } = req.body;
    if (!barcode || typeof barcode !== 'string') {
      return res.status(400).json({ success: false, error: 'Valid barcode string is required' });
    }
    const cleanBarcode = barcode.trim();
    broadcast('BARCODE_SCANNED', {
      barcode: cleanBarcode,
      timestamp: Date.now(),
      source,
      terminalId,
    });
    return res.json({ success: true, barcode: cleanBarcode });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4c. Audit Trail Ledger Query & Ingestion Endpoints
// Queries persisted audit logs from SQLite with optional pagination, category, severity, staff, and search filters
app.get('/api/audit-logs', (req: Request, res: Response) => {
  try {
    const { limit = '200', offset = '0', category, severity, staff_id, search } = req.query;
    const parsedLimit = Math.max(1, Math.min(1000, parseInt(limit as string, 10) || 200));
    const parsedOffset = Math.max(0, parseInt(offset as string, 10) || 0);
    const logs = sqliteDb.getAuditLogs({
      limit: parsedLimit,
      offset: parsedOffset,
      category: category as string,
      severity: severity as string,
      staffId: staff_id as string,
      search: search as string,
    });
    const total = sqliteDb.getAuditLogsCount({
      category: category as string,
      severity: severity as string,
      staffId: staff_id as string,
    });
    res.json({ success: true, total, count: logs.length, limit: parsedLimit, offset: parsedOffset, logs });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Appends a new audit trail entry to SQLite and the 500-item in-memory buffer, then notifies connected terminals
app.post('/api/audit-logs', requireAuth, (req: Request, res: Response) => {
  try {
    const entry = req.body;
    if (!entry || !entry.action || !entry.details) {
      return res.status(400).json({ success: false, error: 'Audit action and details are required' });
    }
    const savedLog = sqliteDb.addAuditLog(entry);
    if (savedLog) {
      db.auditLogs.unshift(savedLog);
      if (db.auditLogs.length > 500) {
        db.auditLogs = db.auditLogs.slice(0, 500);
      }
      saveDatabase();
      broadcast('AUDIT_LOG_RECORDED', { auditLog: savedLog });
    }
    res.json({ success: true, log: savedLog });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4b. Query Sales Report (Sorted by timestamp DESC with optional pagination & filters)
// Supports filtering by date range, payment method, terminal, cashier, origin (Live/Imported), and keyword search
app.get('/api/sales', (req: Request, res: Response) => {
  try {
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const paymentMethod = typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod : undefined;
    const terminalId = typeof req.query.terminalId === 'string' ? req.query.terminalId : undefined;
    const cashierId = typeof req.query.cashierId === 'string' ? req.query.cashierId : undefined;
    const originRaw = typeof req.query.origin === 'string' ? req.query.origin : 'All';
    const origin = (originRaw === 'Live' || originRaw === 'Imported') ? originRaw : 'All';
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;

    if (hasPagination) {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 50;
      const result = sqliteDb.getSalesPaginated({
        page,
        limit,
        startDate,
        endDate,
        paymentMethod,
        terminalId,
        cashierId,
        origin,
        search,
      });
      return res.json({
        success: true,
        sales: result.sales,
        count: result.sales.length,
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      });
    }

    const sales = sqliteDb.getSales({ startDate, endDate, paymentMethod, cashierId });
    res.json({ success: true, sales, count: sales.length, total: sales.length });
  } catch (err: any) {
    console.error('Error in GET /api/sales:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 5. Centralized Sale Transaction Creation
// Validates discount/total integrity, prevents duplicate retries, persists the sale
// atomically to SQLite, deducts stock in base units, updates customer spend/credit
// debt ledger, records an audit log, and broadcasts live updates to all terminals.
app.post('/api/sales', requireAuth, (req: Request, res: Response) => {
  try {
    const reqUser = (req as any).user;
    if (reqUser && reqUser.role === 'Super Admin') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Super Admin accounts are restricted from POS floor sales.',
      });
    }

    const { transaction } = req.body;
    if (!transaction || !transaction.transaction_id) {
      return res.status(400).json({ success: false, error: 'Transaction payload is required' });
    }

    // Prevent duplicate entries if retried by client (check windowed RAM first, then full SQLite)
    const existingInMem = db.sales.find(s => s.transaction_id === transaction.transaction_id);
    const existingTx = existingInMem || sqliteDb.getById<any>('sales', 'transaction_id', transaction.transaction_id);
    if (existingTx) {
      return res.json({
        success: true,
        alreadyProcessed: true,
        transaction: existingTx,
        version: db.version,
      });
    }

    // Server-side Discount Validation & Integrity Shield
    const totalAmount = Number(transaction.total_amount) || 0;
    const discountApplied = Number(transaction.discount_applied) || 0;
    const finalAmount = Number(transaction.final_amount) || 0;

    if (discountApplied < 0 || discountApplied > totalAmount) {
      return res.status(400).json({
        success: false,
        error: `Invalid discount amount: ${getServerCurrency()}${discountApplied} exceeds retail total ${getServerCurrency()}${totalAmount}`
      });
    }

    const expectedFinal = Math.max(0, Math.round(totalAmount - discountApplied));
    if (Math.abs(finalAmount - expectedFinal) > 1) {
      return res.status(400).json({
        success: false,
        error: `Mathematical discrepancy: final_amount (${getServerCurrency()}${finalAmount}) does not match total - discount (${getServerCurrency()}${expectedFinal})`
      });
    }

    // Credit / Pay Later sales must be attached to a registered customer account and deposit <= final_amount
    const preDepositAmt = Number(transaction.deposit_amount) || 0;
    const preCreditAmt = Number(transaction.credit_amount || 0);
    const preIsCredit = transaction.payment_method === 'Credit / Pay Later' || preCreditAmt > 0;
    if (preIsCredit) {
      if (!Number.isFinite(preDepositAmt) || preDepositAmt < 0) {
        return res.status(400).json({
          success: false,
          error: 'Credit sale deposit amount must be a valid non-negative number.',
        });
      }
      if (preDepositAmt > finalAmount + 0.01) {
        return res.status(400).json({
          success: false,
          error: `Deposit amount (${getServerCurrency()}${preDepositAmt.toLocaleString()}) exceeds the outstanding credit-sale balance (${getServerCurrency()}${finalAmount.toLocaleString()}).`,
        });
      }
    }
    const preEffectiveCredit = preIsCredit
      ? (preCreditAmt > 0 ? preCreditAmt : Math.max(0, finalAmount - preDepositAmt))
      : 0;
    if (preIsCredit && preEffectiveCredit > 0) {
      if (!transaction.customer_id || transaction.customer_id === 'Walk-in') {
        return res.status(400).json({
          success: false,
          error: 'Credit / Pay Later sales require a registered customer account.',
        });
      }
      const creditCustomer = db.customers.find(c => c.customer_id === transaction.customer_id);
      if (!creditCustomer) {
        return res.status(404).json({
          success: false,
          error: `Customer "${transaction.customer_id}" was not found for this credit sale.`,
        });
      }
    }

    // Validate split-payment sums match the non-credit tender due (within ₦1 rounding tolerance)
    if (Array.isArray(transaction.payment_splits) && transaction.payment_splits.length > 0) {
      let splitSum = 0;
      for (const sp of transaction.payment_splits) {
        const spAmt = Number(sp?.amount);
        if (!Number.isFinite(spAmt) || spAmt < 0) {
          return res.status(400).json({ success: false, error: 'Split payment amounts must be valid non-negative numbers.' });
        }
        splitSum += spAmt;
      }
      const expectedTender = Math.max(0, finalAmount - preEffectiveCredit);
      if (Math.abs(splitSum - expectedTender) > 1) {
        return res.status(400).json({
          success: false,
          error: `Split payment total (${getServerCurrency()}${splitSum.toLocaleString()}) does not match amount due (${getServerCurrency()}${expectedTender.toLocaleString()}).`,
        });
      }
    }

    // Validate stock sufficiency in Base Units unless a Manager/Admin explicitly overrides
    const allowNegativeOverride = Boolean(transaction.allow_negative_override) &&
      (!reqUser || ['Manager', 'Admin'].includes(reqUser.role));
    if (!allowNegativeOverride) {
      const requestedBySku: Record<string, { qty: number; name: string }> = {};
      const saleLines = Array.isArray(transaction.items) && transaction.items.length > 0
        ? transaction.items
        : (transaction.item_sn ? [transaction] : []);
      for (const line of saleLines) {
        if (!line?.item_sn) continue;
        const factor = Number(line.conversion_factor) || 1;
        const baseQty = Number(line.base_quantity_deducted) || (Number(line.quantity_sold ?? line.quantity ?? 0) * factor);
        if (!Number.isFinite(baseQty) || baseQty < 0) {
          return res.status(400).json({ success: false, error: `Invalid quantity for item ${line.item_name || line.item_sn}.` });
        }
        if (!requestedBySku[line.item_sn]) {
          requestedBySku[line.item_sn] = { qty: 0, name: line.item_name || line.item_sn };
        }
        requestedBySku[line.item_sn].qty += baseQty;
      }
      for (const [sku, reqInfo] of Object.entries(requestedBySku)) {
        const prod = db.products.find(p => p.item_sn === sku);
        if (prod && reqInfo.qty > (Number(prod.quantity) || 0) + 0.005) {
          return res.status(400).json({
            success: false,
            error: `Insufficient stock for ${prod.item_name || reqInfo.name}: requested ${Math.round(reqInfo.qty * 1000) / 1000}, available ${Number(prod.quantity) || 0}.`,
          });
        }
      }
    }

    // Ensure date_time and timestamp are always synchronized
    const finalDate = transaction.date_time || transaction.timestamp || new Date().toISOString();
    transaction.date_time = finalDate;
    transaction.timestamp = finalDate;

    // Direct atomic write to SQLite database
    sqliteDb.recordSale(transaction);

    // 1. Add to sales memory and increment salesMeta counters
    db.sales.unshift(transaction);
    if (db.salesMeta) {
      db.salesMeta.totalCount = (Number(db.salesMeta.totalCount) || 0) + 1;
      db.salesMeta.loadedCount = db.sales.length;
    }

    // 2. Decrement inventory from central database in Base Units (collect delta records only)
    const updatedProductsMap = new Map<string, any>();
    if (Array.isArray(transaction.items) && transaction.items.length > 0) {
      for (const item of transaction.items) {
        const prod = db.products.find(p => p.item_sn === item.item_sn);
        if (prod) {
          const factor = Number(item.conversion_factor) || 1;
          const baseQty = Number(item.base_quantity_deducted) || (Number(item.quantity_sold || 0) * factor);
          prod.quantity = Math.max(0, Math.round((prod.quantity - baseQty) * 1000) / 1000);
          updatedProductsMap.set(prod.item_sn, prod);
        }
      }
    } else if (transaction.item_sn) {
      const prod = db.products.find(p => p.item_sn === transaction.item_sn);
      if (prod) {
        const factor = Number(transaction.conversion_factor) || 1;
        const baseQty = Number(transaction.base_quantity_deducted) || (Number(transaction.quantity_sold || 0) * factor);
        prod.quantity = Math.max(0, Math.round((prod.quantity - baseQty) * 1000) / 1000);
        updatedProductsMap.set(prod.item_sn, prod);
      }
    }
    const updatedProducts = Array.from(updatedProductsMap.values());

    // 3. Update customer stats & credit balance in central database
    let updatedCustomer = null;
    if (transaction.customer_id && transaction.customer_id !== 'Walk-in') {
      const cust = db.customers.find(c => c.customer_id === transaction.customer_id);
      if (cust) {
        cust.total_spent = Math.round(((cust.total_spent || 0) + (transaction.final_amount || 0)) * 100) / 100;
        cust.purchase_count = (cust.purchase_count || 0) + 1;
        cust.last_purchase_date = transaction.date_time.split('T')[0] || transaction.date_time.split(' ')[0] || new Date().toISOString().split('T')[0];
        if (transaction.items && transaction.items[0]) {
          cust.preferred_product = transaction.items[0].item_name;
        }

        const creditAmt = Number(transaction.credit_amount || 0);
        const isCredit = transaction.payment_method === 'Credit / Pay Later' || creditAmt > 0;
        const effectiveCredit = isCredit
          ? (creditAmt > 0 ? creditAmt : Math.max(0, (Number(transaction.final_amount) || 0) - (Number(transaction.deposit_amount) || 0)))
          : 0;

        if (effectiveCredit > 0) {
          cust.balance = Math.round(((Number(cust.balance) || 0) + effectiveCredit) * 100) / 100;
          if (!Array.isArray(cust.credit_history)) cust.credit_history = [];
          cust.credit_history.unshift({
            transaction_id: transaction.transaction_id,
            invoice_number: transaction.invoice_number,
            date: transaction.date_time,
            total_sale: Number(transaction.final_amount) || 0,
            deposit_paid: Number(transaction.deposit_amount) || 0,
            credit_amount: effectiveCredit,
            remaining_balance: cust.balance,
            payment_due_date: transaction.payment_due_date || null,
            status: 'UNPAID',
          });
        }

        updatedCustomer = cust;
      }
    }

    // 4. Log tamper-evident chained audit entry
    const auditEntry = buildServerAuditEntry({
      timestamp: transaction.date_time || new Date().toISOString(),
      staff_id: reqUser?.staffId || transaction.staff_id || 'STAFF-UNKNOWN',
      staff_name: transaction.staff_name || transaction.staff_id || 'Staff',
      role: reqUser?.role || 'Cashier',
      category: 'Sales',
      action: 'SALE_COMPLETED',
      details: `Sale ${transaction.transaction_id} finalized for ${getServerCurrency()}${transaction.final_amount?.toLocaleString()} (${transaction.payment_method})`,
      severity: 'INFO',
    });
    db.auditLogs.unshift(auditEntry);
    sqliteDb.addAuditLog(auditEntry);

    // Save and broadcast compact deltas only (never ship full products/customers tables per sale)
    saveDatabase();
    broadcast('SALE_COMPLETED', {
      transaction,
      updatedProducts,
      updatedCustomer,
      auditLog: auditEntry,
    });

    res.json({
      success: true,
      transaction,
      updatedProducts,
      updatedCustomer,
      auditLog: auditEntry,
      salesMeta: db.salesMeta,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/sales:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// Legacy Sales Migration & Import Endpoint (Atomic SQLite WAL Transaction)
// Bulk-imports historical sales batches (with optional product/customer creation and
// optional stock deduction), logs a consolidated migration audit entry, and refreshes memory.
app.post('/api/migration/import-sales', requireRole('Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { batch, config, staffId, staffName } = req.body;
    if (!batch || !Array.isArray(batch.sales) || batch.sales.length === 0) {
      return res.status(400).json({ success: false, error: 'Valid sales batch array is required.' });
    }

    const batchId = batch.batchId || `MIG-${Date.now()}`;
    const deductInventory = Boolean(config?.deductInventory);
    const totalVolume = batch.sales.reduce((sum: number, s: any) => sum + (Number(s.final_amount) || 0), 0);

    // Prepare consolidated audit log entry
    const auditEntry = {
      id: `AUD-MIG-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
      timestamp: new Date().toISOString(),
      staff_id: staffId || 'ADMIN',
      staff_name: staffName || 'System Admin',
      staff_role: 'Admin',
      category: 'DATA_MIGRATION',
      action: 'LEGACY_SALES_IMPORTED',
      details: `Imported ${batch.sales.length} historical sales (Batch ${batchId}) totaling ${getServerCurrency()}${totalVolume.toLocaleString()}. Inventory deduction: ${deductInventory ? 'YES' : 'NO (Historical Only)'}.`,
      severity: 'WARNING',
      data: JSON.stringify({
        batchId,
        count: batch.sales.length,
        totalVolume,
        deductInventory,
        productsCreated: (batch.productsToCreate || []).length,
        customersCreated: (batch.customersToCreate || []).length,
      }),
    };

    // Execute atomic SQLite transaction
    const result = sqliteDb.importHistoricalSalesBatch({
      sales: batch.sales,
      productsToCreate: batch.productsToCreate,
      customersToCreate: batch.customersToCreate,
      deductInventory,
      auditEntry,
    });

    // Refresh in-memory database instance directly from SQLite snapshot
    db = sqliteDb.getSnapshot({ auditLogLimit: 500 });
    saveDatabase();

    broadcast('LEGACY_DATA_MIGRATED', {
      batchId,
      count: batch.sales.length,
      version: db.version,
    });

    console.log(`[MIGRATION] Successfully imported ${batch.sales.length} historical sales records (Batch ${batchId})`);

    res.json({
      success: true,
      batchId,
      totalImported: batch.sales.length,
      totalVolume,
      products: db.products,
      customers: db.customers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/migration/import-sales:', err);
    res.status(500).json({ success: false, error: err.message || 'Migration import failed' });
  }
});

// 6. Centralized Refund Processing with Comprehensive Validation
// Handles full and partial returns: blocks over-refunds and excess return quantities,
// checks manager/supervisor authorization, restocks inventory in base units, marks the
// original sale REFUNDED/PARTIALLY_REFUNDED, reverses credit debt if applicable, and audits.
app.post('/api/refunds', requireRole('Supervisor', 'Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { refund } = req.body;
    if (!refund || !refund.refund_id) {
      return res.status(400).json({ success: false, error: 'Refund payload is required' });
    }

    // Check existing (idempotent submission)
    const existing = db.refunds.find(r => r.refund_id === refund.refund_id);
    if (existing) {
      return res.json({ success: true, refund: existing, version: db.version });
    }

    // 1. Validate Original Sale Transaction (check windowed RAM first, fall back to SQLite for >180-day receipts)
    const originalTx =
      db.sales.find(s => s.transaction_id === refund.original_transaction_id) ||
      sqliteDb.getById<any>('sales', 'transaction_id', refund.original_transaction_id);
    if (!originalTx) {
      return res.status(404).json({
        success: false,
        error: `Original sale transaction "${refund.original_transaction_id}" was not found in the database.`,
      });
    }

    // 2. Validate Over-Refund Prevention
    const existingRefunds = db.refunds.filter(
      r => r.original_transaction_id === refund.original_transaction_id && r.refund_id !== refund.refund_id
    );
    const alreadyRefundedTotal = existingRefunds.reduce((sum, r) => sum + (Number(r.refund_amount) || 0), 0);
    const originalFinalAmount = Number(originalTx.final_amount) || 0;
    const remainingRefundableAmount = Math.max(0, Math.round((originalFinalAmount - alreadyRefundedTotal) * 100) / 100);

    if (remainingRefundableAmount <= 0.01) {
      return res.status(400).json({
        success: false,
        error: `Transaction ${refund.original_transaction_id} has already been fully refunded.`,
      });
    }

    const requestedAmount = Number(refund.refund_amount) || 0;
    if (requestedAmount > remainingRefundableAmount + 0.05) {
      return res.status(400).json({
        success: false,
        error: `Refund amount (${getServerCurrency()}${requestedAmount.toLocaleString()}) exceeds the remaining refundable balance (${getServerCurrency()}${remainingRefundableAmount.toLocaleString()}).`,
      });
    }

    // 3. Validate Item Return Quantities
    const refundedQtyByItem: Record<string, number> = {};
    for (const r of existingRefunds) {
      if (Array.isArray(r.items) && r.items.length > 0) {
        for (const it of r.items) {
          refundedQtyByItem[it.item_sn] = (refundedQtyByItem[it.item_sn] || 0) + (Number(it.quantity_refunded) || 0);
        }
      } else if (r.item_sn && r.item_sn !== 'MULTI-ITEM') {
        refundedQtyByItem[r.item_sn] = (refundedQtyByItem[r.item_sn] || 0) + (Number(r.quantity_refunded) || 0);
      }
    }

    const itemsToProcess = Array.isArray(refund.items) && refund.items.length > 0
      ? refund.items
      : [{ item_sn: refund.item_sn, quantity_refunded: refund.quantity_refunded }];

    for (const retItem of itemsToProcess) {
      if (!retItem.item_sn || retItem.item_sn === 'MULTI-ITEM') continue;
      const originalItem = (originalTx.items || []).find((i: any) => i.item_sn === retItem.item_sn);
      if (!originalItem && originalTx.item_sn !== retItem.item_sn) {
        return res.status(400).json({
          success: false,
          error: `Item "${retItem.item_sn}" was not part of the original transaction.`,
        });
      }
      const originalSoldQty = originalItem ? Number(originalItem.quantity_sold) || 0 : Number(originalTx.quantity_sold) || 0;
      const priorRefundedQty = refundedQtyByItem[retItem.item_sn] || 0;
      const requestedQty = Number(retItem.quantity_refunded) || 0;

      if (priorRefundedQty + requestedQty > originalSoldQty + 0.005) {
        return res.status(400).json({
          success: false,
          error: `Requested refund quantity (${requestedQty}) for item ${retItem.item_name || retItem.item_sn} exceeds original purchase quantity remaining (${Math.max(0, originalSoldQty - priorRefundedQty)}).`,
        });
      }
    }

    // 4. Verify Authorization Role (prefer authenticated session user; reject unknown authorizers)
    const reqUser = (req as any).user;
    const allowedRefundRoles = ['Manager', 'Admin', 'Super Admin', 'Supervisor'];
    const authorizerId = refund.authorized_by || reqUser?.staffId || refund.staff_id;
    if (authorizerId) {
      const staffMember = db.employees.find(
        e => e.staff_id === authorizerId ||
          (e.username && e.username.toLowerCase() === String(authorizerId).toLowerCase()) ||
          (e.staff_name && e.staff_name.toLowerCase() === String(authorizerId).toLowerCase())
      );
      if (!staffMember && !reqUser) {
        return res.status(403).json({
          success: false,
          error: `Access Denied: Unknown refund authorizer "${authorizerId}".`,
        });
      }
      if (staffMember && !allowedRefundRoles.includes(staffMember.role)) {
        return res.status(403).json({
          success: false,
          error: `Access Denied: ${staffMember.role} ${staffMember.staff_name} cannot authorize customer returns.`,
        });
      }
    }

    // Determine if this makes the transaction fully refunded
    const isNowFullRefund = Math.abs(remainingRefundableAmount - requestedAmount) < 0.05 || Boolean(refund.is_full_refund);
    refund.is_full_refund = isNowFullRefund;

    // Ensure date_time and timestamp are always synchronized
    const finalRefundDate = refund.date_time || refund.timestamp || new Date().toISOString();
    refund.date_time = finalRefundDate;
    refund.timestamp = finalRefundDate;

    if (!refund.cashier_staff_id && originalTx.staff_id) {
      refund.cashier_staff_id = originalTx.staff_id;
    }

    // Backfill proportional VAT reversal from original sale snapshot if omitted by client
    if (refund.total_vat_reversed === undefined && Array.isArray(originalTx.items)) {
      let totalVatReversed = 0;
      let vatableRefundGross = 0;
      let exemptRefundGross = 0;
      for (const rItem of itemsToProcess) {
        const origLine = originalTx.items.find(
          (li: any) => li.item_sn === rItem.item_sn && Math.abs((Number(li.unit_price) || 0) - (Number(rItem.unit_price) || 0)) < 1
        ) || originalTx.items.find((li: any) => li.item_sn === rItem.item_sn);
        const lineRefGross = Math.max(0, Math.round((Number(rItem.refund_amount) || 0) * 100) / 100);
        const rate = Number(origLine?.vat_rate) || 0;
        const wasVatable = Boolean(origLine?.is_vatable) && rate > 0;
        if (wasVatable && lineRefGross > 0) {
          let priorVatOnLine = 0;
          for (const er of existingRefunds) {
            const erItems = Array.isArray(er.items) ? er.items : [];
            for (const ei of erItems) {
              if (ei.item_sn === rItem.item_sn) priorVatOnLine += Number(ei.vat_reversed_amount) || 0;
            }
          }
          const origLineVat = Number(origLine?.vat_amount) || 0;
          const remainingVat = origLineVat > 0 ? Math.max(0, Math.round((origLineVat - priorVatOnLine) * 100) / 100) : Infinity;
          let netRef = Math.round((lineRefGross / (1 + rate / 100)) * 100) / 100;
          let vatRev = Math.max(0, Math.round((lineRefGross - netRef) * 100) / 100);
          if (origLineVat > 0 && (isNowFullRefund || vatRev > remainingVat || Math.abs(remainingVat - vatRev) <= 0.02)) {
            vatRev = remainingVat;
            netRef = Math.max(0, Math.round((lineRefGross - vatRev) * 100) / 100);
          }
          rItem.is_vatable = true;
          rItem.vat_rate = rate;
          rItem.vat_exclusive_refund = netRef;
          rItem.vat_reversed_amount = vatRev;
          totalVatReversed = Math.round((totalVatReversed + vatRev) * 100) / 100;
          vatableRefundGross = Math.round((vatableRefundGross + lineRefGross) * 100) / 100;
        } else {
          rItem.is_vatable = false;
          rItem.vat_rate = 0;
          rItem.vat_exclusive_refund = lineRefGross;
          rItem.vat_reversed_amount = 0;
          exemptRefundGross = Math.round((exemptRefundGross + lineRefGross) * 100) / 100;
        }
      }
      refund.total_vat_reversed = totalVatReversed;
      refund.vatable_refund_gross = vatableRefundGross;
      refund.exempt_refund_gross = exemptRefundGross;
    }

    // 5. Direct atomic write to SQLite database
    sqliteDb.recordRefund(refund);

    // 6. Add refund to in-memory store
    db.refunds.unshift(refund);

    // 7. Restock products in central database with 3-decimal float precision (collect delta records only)
    const updatedProductsMap = new Map<string, any>();
    for (const item of itemsToProcess) {
      if (item.item_sn && item.item_sn !== 'MULTI-ITEM') {
        const prod = db.products.find(p => p.item_sn === item.item_sn);
        if (prod) {
          const factor = Number(item.conversion_factor) || 1;
          const baseQty = Number(item.base_quantity_refunded) || (Number(item.quantity_refunded || 0) * factor);
          prod.quantity = Math.round(((prod.quantity || 0) + baseQty) * 1000) / 1000;
          updatedProductsMap.set(prod.item_sn, prod);
        }
      }
    }
    const updatedProducts = Array.from(updatedProductsMap.values());

    // 8. Update original sale transaction status (REFUNDED vs PARTIALLY_REFUNDED)
    originalTx.status = isNowFullRefund ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    if (!originalTx.refund_history) originalTx.refund_history = [];
    originalTx.refund_history.push(refund.refund_id);
    // Keep RAM mirror synchronized if the sale is inside the loaded window
    const origInMemIdx = db.sales.findIndex(s => s.transaction_id === originalTx.transaction_id);
    if (origInMemIdx !== -1) {
      db.sales[origInMemIdx] = originalTx;
    }

    // 9. Deduct refunded amount from Customer's total_spent & reverse credit debt (capped to THIS sale's unpaid credit)
    let updatedCustomer: any = null;
    const customerId = originalTx.customer_id || refund.customer_id;
    const isCreditSale = originalTx.payment_method === 'Credit / Pay Later' || Number(originalTx.credit_amount || 0) > 0;
    if (customerId && customerId !== 'Walk-in') {
      const cust = db.customers.find(c => c.customer_id === customerId);
      if (cust) {
        cust.total_spent = Math.max(0, Math.round(((cust.total_spent || 0) - requestedAmount) * 100) / 100);
        if (isCreditSale && requestedAmount > 0) {
          const origCredit = Number(originalTx.credit_amount || 0) > 0
            ? Number(originalTx.credit_amount)
            : Math.max(0, (Number(originalTx.final_amount) || 0) - (Number(originalTx.deposit_amount) || 0));
          const priorCreditReversed = existingRefunds.reduce(
            (sum, r) => sum + (Number(r.credit_reversed_amount) || 0),
            0
          );
          const maxReversibleForTx = Math.max(0, Math.round((origCredit - priorCreditReversed) * 100) / 100);
          const currentBal = Number(cust.balance) || 0;
          const creditToReverse = Math.min(currentBal, requestedAmount, maxReversibleForTx);
          cust.balance = Math.max(0, Math.round((currentBal - creditToReverse) * 100) / 100);
          refund.credit_reversed_amount = creditToReverse;
          if (!Array.isArray(cust.credit_history)) cust.credit_history = [];
          cust.credit_history.unshift({
            transaction_id: originalTx.transaction_id,
            refund_id: refund.refund_id,
            type: 'RETURN_CREDIT',
            date: finalRefundDate,
            credit_reversed: creditToReverse,
            refund_amount: requestedAmount,
            remaining_balance: cust.balance,
            status: isNowFullRefund ? 'RETURNED' : 'PARTIALLY_RETURNED',
            notes: `Return credit reversal (${refund.refund_id}): ${refund.reason || 'Goods returned'}`,
          });
        }
        updatedCustomer = cust;
      }
    }

    // 10. Audit Log Entry
    const staffName = refund.authorized_by || refund.staff_id || 'Manager';
    const paymentTarget = refund.payment_method === 'Cash'
      ? 'Cashier Drawer Float'
      : refund.pos_terminal_name
        ? `POS Terminal: ${refund.pos_terminal_name}`
        : refund.bank_name
          ? `Bank Account: ${refund.bank_name}`
          : refund.payment_method || 'Payment Account';

    const refundAuditEntry = buildServerAuditEntry({
      timestamp: refund.date_time || new Date().toISOString(),
      staff_id: reqUser?.staffId || refund.staff_id || 'STAFF',
      staff_name: staffName,
      role: reqUser?.role || 'Manager',
      category: 'Refunds',
      action: 'REFUND_PROCESSED',
      details: `${isNowFullRefund ? 'Full Refund' : 'Partial Refund'} ${refund.refund_id} for ${getServerCurrency()}${requestedAmount.toLocaleString()} on Txn ${refund.original_transaction_id}. Restocked: ${refund.quantity_refunded} units. Deducted from: ${paymentTarget}. Authorized by: ${staffName}.`,
      severity: 'WARNING',
    });
    db.auditLogs.unshift(refundAuditEntry);
    sqliteDb.addAuditLog(refundAuditEntry);

    saveDatabase();
    // Delta-only broadcast & response: never ship the entire sales history on every refund
    broadcast('REFUND_COMPLETED', {
      refund,
      updatedSale: originalTx,
      updatedProducts,
      updatedCustomer,
      auditLog: refundAuditEntry,
    });

    res.json({
      success: true,
      refund,
      updatedSale: originalTx,
      updatedProducts,
      updatedCustomer,
      auditLog: refundAuditEntry,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/refunds:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 6b. Park or Update Held Order
// Saves, updates, resumes, or removes a held cart so cashiers can pause checkout and continue later
app.post('/api/orders/park', requireAuth, (req: Request, res: Response) => {
  try {
    const { order, action } = req.body;
    if (!order || (!order.order_id && !order.id)) {
      return res.status(400).json({ success: false, error: 'Order data is required' });
    }

    if (!Array.isArray(db.parkedOrders)) {
      db.parkedOrders = [];
    }

    const targetId = order.order_id || order.id;

    if (action === 'DELETE' || action === 'RESUME') {
      db.parkedOrders = db.parkedOrders.filter(o => (o.order_id || o.id) !== targetId);
      sqliteDb.deleteParkedOrder(targetId);
    } else {
      const idx = db.parkedOrders.findIndex(o => (o.order_id || o.id) === targetId);
      if (idx !== -1) {
        db.parkedOrders[idx] = { ...db.parkedOrders[idx], ...order, order_id: targetId };
      } else {
        db.parkedOrders.unshift({ ...order, order_id: targetId });
      }
      sqliteDb.upsertParkedOrder(order);
    }

    saveDatabase();
    broadcast('PARKED_ORDERS_UPDATED', { parkedOrders: db.parkedOrders });

    res.json({
      success: true,
      parkedOrders: db.parkedOrders,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/orders/park:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 6c. Record Voided / Aborted Order (with Reason and Inventory Integrity Protection)
// Logs an aborted cart for shrinkage/oversight tracking and removes it from parked orders without altering sales
app.post('/api/orders/void', requireAuth, (req: Request, res: Response) => {
  try {
    const { voidRecord } = req.body;
    if (!voidRecord || !voidRecord.void_id) {
      return res.status(400).json({ success: false, error: 'Void record is required' });
    }

    // Remove from parked if it was parked
    if (voidRecord.order_id) {
      db.parkedOrders = db.parkedOrders.filter(o => o.order_id !== voidRecord.order_id);
    }

    // Add to voided orders list
    db.voidedOrders.unshift(voidRecord);
    sqliteDb.addVoidedOrder(voidRecord);

    // Audit log
    const auditEntry = buildServerAuditEntry({
      timestamp: voidRecord.date_time || new Date().toISOString(),
      staff_id: (req as any).user?.staffId || voidRecord.voided_by_staff_id || 'STAFF',
      staff_name: voidRecord.voided_by_staff_name || 'Staff',
      staff_role: (req as any).user?.role || voidRecord.voided_by_role || 'Cashier',
      category: 'Sales',
      action: 'ORDER_VOIDED',
      details: `Voided order ${voidRecord.order_label} (${getServerCurrency()}${voidRecord.total_amount?.toLocaleString()}). Reason: ${voidRecord.void_reason}. Notes: ${voidRecord.void_notes || 'None'}`,
      severity: 'WARNING',
    });
    db.auditLogs.unshift(auditEntry);
    sqliteDb.addAuditLog(auditEntry);

    saveDatabase();
    broadcast('ORDER_VOIDED_UPDATE', {
      voidRecord,
      parkedOrders: db.parkedOrders,
      auditLog: auditEntry,
    });

    res.json({
      success: true,
      voidRecord,
      parkedOrders: db.parkedOrders,
      auditLog: auditEntry,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/orders/void:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 7. Update Customer Discount Rate (Admin / Manager)
// Updates a customer's standing discount percentage and notes, writes an audit entry, and broadcasts
app.post('/api/customers/:id/discount', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const customerId = req.params.id;
    const { discount_percent, discount_notes, authorized_by } = req.body;

    const cust = db.customers.find(c => c.customer_id === customerId);
    if (!cust) {
      return res.status(404).json({ success: false, error: 'Customer not found' });
    }

    const parsedDiscount = Number(discount_percent);
    if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 100) {
      return res.status(400).json({ success: false, error: 'Discount percentage must be between 0 and 100.' });
    }

    cust.discount_percent = parsedDiscount;
    cust.discount_notes = discount_notes || '';

    // Audit log
    const custDiscEntry = buildServerAuditEntry({
      staff_id: (req as any).user?.staffId || authorized_by || 'MANAGER',
      staff_name: authorized_by || 'Manager',
      role: (req as any).user?.role || 'Manager',
      category: 'Customer',
      action: 'DISCOUNT_APPLIED',
      details: `Customer ${cust.full_name} (${cust.customer_id}) discount rate set to ${cust.discount_percent}% by ${authorized_by}`,
      severity: 'INFO',
    });
    db.auditLogs.unshift(custDiscEntry);
    sqliteDb.addAuditLog(custDiscEntry);

    saveDatabase();
    broadcast('CUSTOMER_DISCOUNT_UPDATED', {
      customer: cust,
      auditLog: custDiscEntry,
    });

    res.json({
      success: true,
      customer: cust,
      auditLog: custDiscEntry,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/customers/:id/discount:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

    // 8. Add or Update Customer (protects authoritative debt balance & financial history on profile updates)
    // Creates, updates, or deletes a customer while preserving server-side balances and ledgers on edits
app.post('/api/customers', requireAuth, (req: Request, res: Response) => {
  try {
    const { customer, action } = req.body;
    if (!customer || !customer.customer_id) {
      return res.status(400).json({ success: false, error: 'Customer data required' });
    }

    const idx = db.customers.findIndex(c => c.customer_id === customer.customer_id);
    if (action === 'DELETE') {
      const reqUser = (req as any).user;
      if (reqUser && !['Manager', 'Admin', 'Super Admin'].includes(reqUser.role)) {
        return res.status(403).json({ success: false, error: 'Forbidden: Manager or Admin permission required to delete customers.' });
      }
      const existingCust = idx !== -1 ? db.customers[idx] : sqliteDb.getById<any>('customers', 'customer_id', customer.customer_id);
      if (existingCust && (Number(existingCust.balance) || 0) > 0.01) {
        return res.status(400).json({
          success: false,
          error: `Cannot delete customer "${existingCust.full_name || customer.customer_id}" while they have an unpaid debt balance of ${getServerCurrency()}${Number(existingCust.balance).toLocaleString()}.`,
        });
      }
      db.customers = db.customers.filter(c => c.customer_id !== customer.customer_id);
      sqliteDb.deleteCustomer(customer.customer_id);
    } else {
      let safeCustomer = { ...customer };
      if (idx !== -1) {
        // Never allow routine profile edits to overwrite server-authoritative financial balances or ledgers
        const existingInDb = sqliteDb.getById<any>('customers', 'customer_id', customer.customer_id) || db.customers[idx];
        safeCustomer = {
          ...existingInDb,
          ...customer,
          balance: Number(existingInDb?.balance ?? db.customers[idx]?.balance) || 0,
          credit_history: existingInDb?.credit_history ?? db.customers[idx]?.credit_history ?? [],
          repayment_history: existingInDb?.repayment_history ?? db.customers[idx]?.repayment_history ?? [],
          balance_adjustments: existingInDb?.balance_adjustments ?? db.customers[idx]?.balance_adjustments ?? [],
        };
        sqliteDb.upsertCustomer(safeCustomer);
        db.customers[idx] = safeCustomer;
      } else {
        sqliteDb.upsertCustomer(safeCustomer);
        db.customers.unshift(safeCustomer);
      }
    }

    saveDatabase();
    broadcast('CUSTOMER_UPDATED', { customers: db.customers });

    res.json({
      success: true,
      customer: idx !== -1 ? db.customers[idx] : db.customers[0],
      customers: db.customers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/customers:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 8b. Bulk Import / Upsert Customers
// Creates a pre-import migration backup snapshot in SQLite before bulk-upserting customer records
app.post('/api/customers/bulk', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { customers: newCustomers, updateExisting = true } = req.body;
    if (!Array.isArray(newCustomers) || newCustomers.length === 0) {
      return res.status(400).json({ success: false, error: 'Customers array required' });
    }

    const backupSnapshot = sqliteDb.createMigrationBackup('customers');
    const result = sqliteDb.bulkUpsertCustomers(newCustomers, { updateExisting });
    db.customers = sqliteDb.getTable('customers');

    saveDatabase();
    broadcast('CUSTOMER_UPDATED', { customers: db.customers });

    res.json({
      success: true,
      ...result,
      backupSnapshot,
      customers: db.customers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/customers/bulk:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 9. Add or Update Product
// Creates, updates, or deletes a single inventory SKU in SQLite and memory, then broadcasts to terminals
app.post('/api/products', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { product, action, preserveServerQuantity } = req.body;
    if (!product || !product.item_sn) {
      return res.status(400).json({ success: false, error: 'Product data required' });
    }

    if (action === 'DELETE') {
      db.products = db.products.filter(p => p.item_sn !== product.item_sn);
      sqliteDb.deleteProduct(product.item_sn);
    } else {
      // Stock is owned by the server (sales, refunds, receiving, counts). Edits that do not
      // explicitly modify stock must never overwrite live stock with a stale client copy.
      const existingProd = db.products.find(p => p.item_sn === product.item_sn);
      const prevQty = existingProd ? (Number(existingProd.quantity) || 0) : 0;
      if (existingProd && (preserveServerQuantity || product.quantity === undefined || product.quantity === null)) {
        product.quantity = existingProd.quantity;
      }
      const nextQty = Number(product.quantity) || 0;
      sqliteDb.upsertProduct(product);
      const qtyDelta = Math.round((nextQty - prevQty) * 1000) / 1000;
      if (!existingProd && nextQty > 0) {
        sqliteDb.addStockMovement({
          timestamp: new Date().toISOString(),
          item_sn: product.item_sn,
          item_name: product.item_name || product.item_sn,
          movement_type: 'INITIAL_STOCK',
          reference_id: `INIT-${product.item_sn}`,
          opening_balance: 0,
          additions: nextQty,
          stock_sold: 0,
          other_deductions: 0,
          returns_added: 0,
          closing_balance: nextQty,
          unit: product.product_measure_unit || 'units',
          staff_id: (req as any).staff?.staff_id || '',
          staff_name: (req as any).staff?.staff_name || '',
          notes: 'Initial opening stock on product creation',
        });
      } else if (existingProd && Math.abs(qtyDelta) > 0.0001) {
        sqliteDb.addStockMovement({
          timestamp: new Date().toISOString(),
          item_sn: product.item_sn,
          item_name: product.item_name || existingProd.item_name || product.item_sn,
          movement_type: 'MANUAL_ADJUSTMENT',
          reference_id: `ADJ-${Date.now()}`,
          opening_balance: prevQty,
          additions: qtyDelta > 0 ? qtyDelta : 0,
          stock_sold: 0,
          other_deductions: qtyDelta < 0 ? Math.abs(qtyDelta) : 0,
          returns_added: 0,
          closing_balance: nextQty,
          unit: product.product_measure_unit || existingProd.product_measure_unit || 'units',
          staff_id: (req as any).staff?.staff_id || '',
          staff_name: (req as any).staff?.staff_name || '',
          notes: 'Manual inventory quantity update',
        });
      }
      const idx = db.products.findIndex(p => p.item_sn === product.item_sn);
      if (idx !== -1) {
        db.products[idx] = { ...db.products[idx], ...product };
      } else {
        db.products.unshift(product);
      }
    }

    saveDatabase();
    broadcast('PRODUCTS_UPDATED', { products: db.products });

    res.json({
      success: true,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/products:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 9b. Bulk Add or Update Products
// Batch-upserts an array of inventory products (e.g., from CSV/Excel import) and broadcasts the refreshed catalog
app.post('/api/products/bulk', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { products: newProducts } = req.body;
    if (!Array.isArray(newProducts) || newProducts.length === 0) {
      return res.status(400).json({ success: false, error: 'Products array required' });
    }

    for (const prod of newProducts) {
      if (!prod || !prod.item_sn) continue;
      const idx = db.products.findIndex(p => p.item_sn === prod.item_sn);
      const prevQty = idx !== -1 ? (Number(db.products[idx].quantity) || 0) : 0;
      if (idx !== -1 && (prod.quantity === undefined || prod.quantity === null)) {
        prod.quantity = db.products[idx].quantity;
      }
      const nextQty = Number(prod.quantity) || 0;
      sqliteDb.upsertProduct(prod);
      const bulkDelta = Math.round((nextQty - prevQty) * 1000) / 1000;
      if (Math.abs(bulkDelta) > 0.0001) {
        sqliteDb.addStockMovement({
          timestamp: new Date().toISOString(),
          item_sn: prod.item_sn,
          item_name: prod.item_name || prod.item_sn,
          movement_type: 'BULK_IMPORT',
          reference_id: `IMPORT-${Date.now()}`,
          opening_balance: prevQty,
          additions: bulkDelta > 0 ? bulkDelta : 0,
          stock_sold: 0,
          other_deductions: bulkDelta < 0 ? Math.abs(bulkDelta) : 0,
          returns_added: 0,
          closing_balance: nextQty,
          unit: prod.product_measure_unit || 'units',
          staff_id: (req as any).staff?.staff_id || '',
          staff_name: (req as any).staff?.staff_name || '',
          notes: 'Bulk catalog import stock update',
        });
      }
      if (idx !== -1) {
        db.products[idx] = { ...db.products[idx], ...prod };
      } else {
        db.products.unshift(prod);
      }
    }

    saveDatabase();
    broadcast('PRODUCTS_UPDATED', { products: db.products });

    res.json({
      success: true,
      count: newProducts.length,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/products/bulk:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 10a. Cycle Counts Query (supports optional date-range, varianceType, and search filters)
// Returns filtered stocktake history from SQLite, or the full table when no filter parameters are supplied
app.get('/api/stock-movements', (req: Request, res: Response) => {
  try {
    const itemSn = typeof req.query.item_sn === 'string' && req.query.item_sn.trim() ? req.query.item_sn.trim() : undefined;
    const startDate = typeof req.query.startDate === 'string' && req.query.startDate.trim() ? req.query.startDate.trim() : undefined;
    const endDate = typeof req.query.endDate === 'string' && req.query.endDate.trim() ? req.query.endDate.trim() : undefined;
    const movements = sqliteDb.getStockMovements({ itemSn, startDate, endDate });
    res.json({
      success: true,
      movements,
      count: movements.length,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in GET /api/stock-movements:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/cycle-counts', (req: Request, res: Response) => {
  try {
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
    const varianceType = typeof req.query.varianceType === 'string' ? (req.query.varianceType as any) : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const hasFilter = Boolean(startDate || endDate || (varianceType && varianceType !== 'ALL') || search);

    if (hasFilter) {
      const cycleCounts = sqliteDb.getCycleCounts({ startDate, endDate, varianceType, search });
      return res.json({
        success: true,
        cycleCounts,
        count: cycleCounts.length,
        version: db.version,
      });
    }

    const cycleCounts = sqliteDb.getTable('cycle_counts');
    db.cycleCounts = cycleCounts;
    res.json({
      success: true,
      cycleCounts,
      count: cycleCounts.length,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10b-batch. Batch Physical Stocktake Reconciliation (multiple items in one atomic transaction)
// Saves multiple counted SKUs together and optionally reconciles live product stock to match counted quantities
app.post('/api/cycle-counts/batch', requireRole('Supervisor', 'Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { countRecords, adjustStock } = req.body;
    if (!Array.isArray(countRecords) || countRecords.length === 0) {
      return res.status(400).json({ success: false, error: 'Non-empty countRecords array is required' });
    }

    for (const rec of countRecords) {
      const rawQty = rec?.counted_qty ?? rec?.counted_quantity;
      const parsedQty = Number(rawQty);
      if (rawQty === undefined || rawQty === null || rawQty === '' || !Number.isFinite(parsedQty) || parsedQty < 0) {
        return res.status(400).json({
          success: false,
          error: `Valid non-negative counted quantity is required for item ${rec?.item_name || rec?.item_sn || 'unknown'}.`,
        });
      }
      rec.counted_qty = parsedQty;
      rec.counted_quantity = parsedQty;
    }

    sqliteDb.recordBatchCycleCounts(countRecords, Boolean(adjustStock));

    db.cycleCounts = sqliteDb.getTable('cycle_counts');
    if (adjustStock) {
      db.products = sqliteDb.getTable('products');
    }

    saveDatabase();
    broadcast('CYCLE_COUNT_UPDATED', {
      cycleCounts: db.cycleCounts,
      products: db.products,
    });

    res.json({
      success: true,
      count: countRecords.length,
      cycleCounts: db.cycleCounts,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/cycle-counts/batch:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 10b. Cycle Count Adjustment & Reconciliation (Supervisor / Manager / Admin)
// Records a single physical stock count, optionally updates product on-hand quantity, checkpoints WAL, and broadcasts
app.post('/api/cycle-counts', requireRole('Supervisor', 'Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { countRecord, adjustStock } = req.body;
    if (!countRecord || !countRecord.count_id) {
      return res.status(400).json({ success: false, error: 'Count record required' });
    }

    const rawQty = countRecord.counted_qty ?? countRecord.counted_quantity;
    const countedQty = Number(rawQty);
    if (rawQty === undefined || rawQty === null || rawQty === '' || !Number.isFinite(countedQty) || countedQty < 0) {
      return res.status(400).json({ success: false, error: 'A valid non-negative counted quantity is required.' });
    }
    countRecord.counted_qty = countedQty;
    countRecord.counted_quantity = countedQty;

    // Direct atomic write to SQLite database (updates both cycle_counts and products.quantity)
    sqliteDb.recordCycleCount(countRecord, Boolean(adjustStock));

    if (!Array.isArray(db.cycleCounts)) {
      db.cycleCounts = [];
    }
    db.cycleCounts.unshift(countRecord);

    if (adjustStock && countRecord.item_sn) {
      const prod = db.products.find(p => p.item_sn === countRecord.item_sn);
      if (prod) {
        prod.quantity = countedQty;
      }
    }

    saveDatabase();
    sqliteDb.checkpoint('PASSIVE');
    broadcast('CYCLE_COUNT_UPDATED', {
      cycleCounts: db.cycleCounts,
      products: db.products,
    });

    res.json({
      success: true,
      cycleCounts: db.cycleCounts,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/cycle-counts:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 10c. Customer Debt Settlement / Pay Later Repayment
// Records a customer credit payment (Cash, Bank, or POS), atomically lowers their debt balance in SQLite & memory,
// appends to repayment history, and broadcasts CUSTOMER_DEBT_SETTLED to all connected terminals.
app.post('/api/customers/settle-debt', requireAuth, (req: Request, res: Response) => {
  try {
    const {
      customer_id,
      amount_paid,
      payment_method,
      staff_id,
      staff_name,
      notes,
      bank_account_id,
      bank_name,
      bank_account_number,
      pos_terminal_id,
      pos_terminal_name,
      reference_number,
    } = req.body;

    if (!customer_id) {
      return res.status(400).json({ success: false, error: 'Customer ID is required' });
    }
    const cleanAmount = Number(amount_paid ?? req.body.amount) || 0;
    if (cleanAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Payment amount must be greater than zero' });
    }

    const cust = db.customers.find(c => c.customer_id === customer_id);
    if (!cust) {
      return res.status(404).json({ success: false, error: 'Customer not found' });
    }

    const prevBal = Number(cust.balance) || 0;
    if (prevBal <= 0.01) {
      return res.status(400).json({
        success: false,
        error: `Customer "${cust.full_name || customer_id}" has no outstanding debt balance to settle.`,
      });
    }
    if (cleanAmount > prevBal + 0.01) {
      return res.status(400).json({
        success: false,
        error: `Payment amount (${getServerCurrency()}${cleanAmount.toLocaleString()}) exceeds customer's current debt balance (${getServerCurrency()}${prevBal.toLocaleString()}).`,
      });
    }
    const newBal = Math.max(0, Math.round((prevBal - cleanAmount) * 100) / 100);

    const repaymentRecord = {
      repayment_id: `PAY-DEBT-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
      customer_id,
      customer_name: cust.full_name || cust.name || '',
      amount_paid: cleanAmount,
      payment_method: payment_method || 'Cash',
      bank_account_id: bank_account_id || null,
      bank_name: bank_name || null,
      bank_account_number: bank_account_number || null,
      pos_terminal_id: pos_terminal_id || null,
      pos_terminal_name: pos_terminal_name || null,
      reference_number: reference_number || null,
      date_time: new Date().toISOString(),
      staff_id: staff_id || 'STAFF',
      staff_name: staff_name || 'Staff',
      previous_balance: prevBal,
      remaining_balance: newBal,
      notes: notes || 'Customer debt payment received',
    };

    // Commit to SQLite (atomic update of customer balance, credit history, repayment record, and audit log)
    sqliteDb.recordCustomerDebtRepayment(repaymentRecord);

    // Update in-memory
    cust.balance = newBal;
    if (!Array.isArray(cust.repayment_history)) cust.repayment_history = [];
    cust.repayment_history.unshift(repaymentRecord);

    if (!Array.isArray(db.customerDebtRepayments)) {
      db.customerDebtRepayments = [];
    }
    db.customerDebtRepayments.unshift(repaymentRecord);

    saveDatabase();
    broadcast('CUSTOMER_DEBT_SETTLED', {
      repayment: repaymentRecord,
      updatedCustomer: cust,
      customer: cust,
    });

    res.json({
      success: true,
      repayment: repaymentRecord,
      updatedCustomer: cust,
      customer: cust,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/customers/settle-debt:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 10c-2. Audited Manager/Admin Customer Balance Reconciliation
// Resolves customer debt balance discrepancies via SYNC_TO_LEDGER, DEBIT_ADJUSTMENT, or CREDIT_ADJUSTMENT
// with a mandatory verification reason and automatic audit trail recording.
app.post('/api/customers/reconcile-balance', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const {
      customer_id,
      mode,
      target_balance,
      adjustment_amount,
      ledger_balance_at_time,
      reason,
      staff_id,
      staff_name,
      authorized_by,
    } = req.body || {};

    if (!customer_id) {
      return res.status(400).json({ success: false, error: 'Customer ID is required.' });
    }
    if (!['SYNC_TO_LEDGER', 'DEBIT_ADJUSTMENT', 'CREDIT_ADJUSTMENT'].includes(mode)) {
      return res.status(400).json({ success: false, error: 'Invalid reconciliation mode.' });
    }
    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, error: 'A verification reason is required for audited balance reconciliation.' });
    }

    const result = sqliteDb.reconcileCustomerBalance({
      customer_id,
      mode,
      target_balance: Number(target_balance) || 0,
      adjustment_amount: Number(adjustment_amount) || 0,
      ledger_balance_at_time: Number(ledger_balance_at_time) || 0,
      reason: String(reason).trim(),
      staff_id: staff_id || 'STAFF',
      staff_name: staff_name || 'Manager',
      authorized_by: authorized_by || staff_name || 'Manager',
    });

    const idx = db.customers.findIndex(c => c.customer_id === customer_id);
    if (idx !== -1) {
      db.customers[idx] = result.customer;
    } else {
      db.customers.unshift(result.customer);
    }

    // Refresh audit logs snapshot in memory and broadcast single changed customer + latest audit entry
    db.auditLogs = sqliteDb.getAuditLogs({ limit: 500 });
    const latestReconAudit = db.auditLogs[0] || null;

    saveDatabase();
    broadcast('CUSTOMER_UPDATED', {
      customer: result.customer,
      updatedCustomer: result.customer,
      auditLog: latestReconAudit,
    });

    res.json({
      success: true,
      customer: result.customer,
      adjustment: result.adjustment,
      auditLog: latestReconAudit,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/customers/reconcile-balance:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to reconcile customer balance' });
  }
});

// 10d. Query Customer Debt Repayments: returns all recorded credit repayment transactions from SQLite
app.get('/api/customers/debt-repayments', (_req: Request, res: Response) => {
  try {
    const repayments = sqliteDb.getCustomerDebtRepayments();
    res.json({ success: true, repayments, version: db.version });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11a. Stock Transfers Query: returns all inter-location stock transfer records (hydrating from SQLite if needed)
app.get('/api/transfers', (_req: Request, res: Response) => {
  try {
    if (!Array.isArray(db.stockTransfers)) {
      db.stockTransfers = sqliteDb.getTable('stock_transfers');
    }
    res.json({
      success: true,
      stockTransfers: db.stockTransfers,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11b. Stock Transfer (Manager): persists a new stock movement record, checkpoints WAL, and broadcasts to terminals
app.post('/api/transfers', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { transferRecord } = req.body;
    if (!transferRecord || !transferRecord.transfer_id) {
      return res.status(400).json({ success: false, error: 'Transfer record required' });
    }
    const transferQty = Number(transferRecord.quantity);
    if (!Number.isFinite(transferQty) || transferQty <= 0) {
      return res.status(400).json({ success: false, error: 'Transfer quantity must be a positive number.' });
    }

    db.stockTransfers.unshift(transferRecord);
    sqliteDb.addStockTransfer(transferRecord);

    saveDatabase();
    sqliteDb.checkpoint('PASSIVE');
    broadcast('STOCK_TRANSFER_UPDATED', {
      stockTransfers: db.stockTransfers,
    });

    res.json({
      success: true,
      stockTransfers: db.stockTransfers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/transfers:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 12a. Purchase Orders GET (Full List Query): returns all purchase orders (hydrating from SQLite if needed)
app.get('/api/purchase-orders', (_req: Request, res: Response) => {
  try {
    if (!Array.isArray(db.purchaseOrders)) {
      db.purchaseOrders = sqliteDb.getTable('purchase_orders');
    }
    res.json({
      success: true,
      purchaseOrders: db.purchaseOrders,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. Purchase Orders (Multi-Item & Cumulative Goods Receiving)
// Full PO lifecycle endpoint supporting creation/metadata updates, DELETE, CANCEL, and
// partial/full goods receiving (RECEIVE / RECEIVE_PARTIAL). Normalizes legacy single-item
// payloads, protects server-side receiving totals, increments product stock & updates unit
// cost/expiry upon receipt, tracks receiving_history, updates PO status, and writes an audit log.
app.post('/api/purchase-orders', requireRole('Supervisor', 'Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const reqUser = (req as any).user;
    const { action, newExpiryDate } = req.body;
    const po = req.body.po;
    const po_id = req.body.po_id || po?.po_id || req.body.id;

    if (!po_id && (!po || !po.po_id)) {
      return res.status(400).json({ success: false, error: 'Purchase order data or ID required' });
    }

    if (reqUser) {
      const isReceiving = action === 'RECEIVE' || action === 'RECEIVE_PARTIAL';
      const allowedPoRoles = isReceiving
        ? ['Supervisor', 'Manager', 'Admin', 'Super Admin']
        : ['Manager', 'Admin', 'Super Admin'];
      if (!allowedPoRoles.includes(reqUser.role)) {
        return res.status(403).json({
          success: false,
          error: `Forbidden: Requires ${allowedPoRoles.join(' or ')} permission`,
        });
      }
    }

    const resolvedPoId = po_id || po?.po_id;

    if (!Array.isArray(db.purchaseOrders)) {
      db.purchaseOrders = sqliteDb.getTable('purchase_orders');
    }

    const idx = db.purchaseOrders.findIndex(p => p.po_id === resolvedPoId);
    let targetPo = idx !== -1 ? db.purchaseOrders[idx] : (po ? { ...po } : null);

    // Handle Delete action (block deleting already-received POs to preserve inventory audit trail)
    if (action === 'DELETE') {
      if (targetPo && (targetPo.status === 'RECEIVED' || targetPo.status === 'PARTIALLY_RECEIVED')) {
        return res.status(400).json({
          success: false,
          error: `Cannot delete Purchase Order ${resolvedPoId} because goods have already been received (${targetPo.status}).`,
        });
      }
      db.purchaseOrders = db.purchaseOrders.filter(p => p.po_id !== resolvedPoId);
      sqliteDb.deletePurchaseOrder(resolvedPoId);
      saveDatabase();
      sqliteDb.checkpoint('PASSIVE');
      broadcast('PURCHASE_ORDERS_UPDATED', {
        purchaseOrders: db.purchaseOrders,
        products: db.products,
      });
      return res.json({
        success: true,
        purchaseOrders: db.purchaseOrders,
        products: db.products,
        version: db.version,
      });
    }

    if (!targetPo) {
      return res.status(404).json({ success: false, error: `Purchase Order ${resolvedPoId} not found` });
    }

    // Ensure multi-item structure and normalize items
    if (!Array.isArray(targetPo.items) || targetPo.items.length === 0) {
      if (po && Array.isArray(po.items) && po.items.length > 0) {
        targetPo.items = po.items.map((it: any) => ({
          item_sn: it.item_sn || 'ITEM-DEFAULT',
          item_name: it.item_name || it.item_sn || 'Stock Item',
          quantity_ordered: Number(it.quantity_ordered) || 0,
          quantity_received: Number(it.quantity_received) || 0,
          quantity_pending: Math.max(0, Math.round(((Number(it.quantity_ordered) || 0) - (Number(it.quantity_received) || 0)) * 1000) / 1000),
          unit_cost: Number(it.unit_cost) || 0,
          total_cost: Number(it.total_cost) || Math.round((Number(it.quantity_ordered) || 0) * (Number(it.unit_cost) || 0) * 100) / 100,
          expiry_date: it.expiry_date,
        }));
      } else {
        const ord = Number(targetPo.quantity_ordered || po?.quantity_ordered) || 0;
        const rec = Number(targetPo.quantity_received || po?.quantity_received) || 0;
        const uCost = Number(targetPo.unit_cost || po?.unit_cost) || 0;
        targetPo.items = [{
          item_sn: targetPo.item_sn || po?.item_sn || 'ITEM-DEFAULT',
          item_name: targetPo.item_name || po?.item_name || targetPo.item_sn || 'Stock Item',
          quantity_ordered: ord,
          quantity_received: rec,
          quantity_pending: Math.max(0, Math.round((ord - rec) * 1000) / 1000),
          unit_cost: uCost,
          total_cost: Number(targetPo.total_cost || po?.total_cost) || Math.round(ord * uCost * 100) / 100,
        }];
      }
    }
    if (!Array.isArray(targetPo.receiving_history)) {
      targetPo.receiving_history = [];
    }

    // Only update non-receiving properties if creating or updating metadata (never overwrite receiving counters with client state)
    if (po && action !== 'RECEIVE' && action !== 'RECEIVE_PARTIAL' && action !== 'CANCEL') {
      targetPo = {
        ...targetPo,
        ...po,
        items: targetPo.items, // preserve server-authoritative receiving state
      };
    }

    // Handle Cancel action
    if (action === 'CANCEL') {
      targetPo.status = 'CANCELLED';
      if (idx !== -1) {
        db.purchaseOrders[idx] = targetPo;
      } else {
        db.purchaseOrders.unshift(targetPo);
      }
      sqliteDb.upsertPurchaseOrder(targetPo);
      saveDatabase();
      sqliteDb.checkpoint('PASSIVE');
      broadcast('PURCHASE_ORDERS_UPDATED', {
        purchaseOrders: db.purchaseOrders,
        products: db.products,
      });
      return res.json({
        success: true,
        po: targetPo,
        purchaseOrders: db.purchaseOrders,
        products: db.products,
        version: db.version,
      });
    }

    // Handle Goods Receiving (Partial, Cumulative, or Full) — Idempotent, Validated & Atomic
    if (action === 'RECEIVE' || action === 'RECEIVE_PARTIAL') {
      if (targetPo.status === 'CANCELLED') {
        return res.status(400).json({
          success: false,
          error: `Cannot receive goods on cancelled Purchase Order ${targetPo.po_id}.`,
        });
      }
      if (targetPo.status === 'RECEIVED') {
        return res.status(400).json({
          success: false,
          error: `Purchase Order ${targetPo.po_id} has already been fully received.`,
        });
      }

      const receiptBatch = req.body.receiptBatch || req.body.receipt_batch;
      const incomingReceiptId = receiptBatch?.receipt_id;
      if (incomingReceiptId && targetPo.receiving_history.some((h: any) => h.receipt_id === incomingReceiptId)) {
        // Idempotent retry: already recorded, return current state without double-adding stock
        return res.json({
          success: true,
          alreadyProcessed: true,
          po: targetPo,
          purchaseOrders: db.purchaseOrders,
          products: db.products,
          version: db.version,
        });
      }

      const receivedItems = req.body.receivedItems || req.body.items;
      const itemsToReceive: Array<{ item_sn: string; quantity_received: number; expiry_date?: string }> =
        receiptBatch?.items || receivedItems || (targetPo.item_sn ? [{ item_sn: targetPo.item_sn, quantity_received: Number(targetPo.quantity_ordered) || 0, expiry_date: newExpiryDate }] : []);

      // Pre-validate quantities and prevent over-receiving beyond ordered quantity
      const allowOverReceive = Boolean(req.body.allowOverReceive);
      const validItemsToReceive = itemsToReceive.filter(rx => Number(rx.quantity_received) > 0);
      if (validItemsToReceive.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'At least one item with a positive received quantity is required.',
        });
      }
      for (const rx of validItemsToReceive) {
        const batchQty = Number(rx.quantity_received);
        if (!Number.isFinite(batchQty) || batchQty <= 0) {
          return res.status(400).json({ success: false, error: `Invalid received quantity for ${rx.item_sn}.` });
        }
        const existingLine = targetPo.items.find((i: any) => i.item_sn === rx.item_sn);
        if (existingLine && !allowOverReceive) {
          const ordered = Number(existingLine.quantity_ordered) || 0;
          const prevRec = Number(existingLine.quantity_received) || 0;
          if (ordered > 0 && prevRec + batchQty > ordered + 0.005) {
            const remaining = Math.max(0, Math.round((ordered - prevRec) * 1000) / 1000);
            return res.status(400).json({
              success: false,
              error: `Received quantity (${batchQty}) for ${existingLine.item_name || rx.item_sn} exceeds remaining pending quantity (${remaining}).`,
            });
          }
        }
      }

      let totalReceivedInThisBatch = 0;
      const batchLogItems: string[] = [];
      const updatedProductsToPersist: any[] = [];

      for (const rx of validItemsToReceive) {
        const batchQty = Number(rx.quantity_received) || 0;
        if (batchQty <= 0) continue;

        totalReceivedInThisBatch += batchQty;

        // 1. Update line item in PO: accumulate cumulative received, decrease pending
        let lineItem = targetPo.items.find((i: any) => i.item_sn === rx.item_sn);
        if (!lineItem) {
          lineItem = {
            item_sn: rx.item_sn,
            item_name: rx.item_sn,
            quantity_ordered: batchQty,
            quantity_received: 0,
            quantity_pending: batchQty,
            unit_cost: 0,
            total_cost: 0,
          };
          targetPo.items.push(lineItem);
        }

        const prevReceived = Number(lineItem.quantity_received) || 0;
        const newCumulativeReceived = Math.round((prevReceived + batchQty) * 1000) / 1000;
        lineItem.quantity_received = newCumulativeReceived;
        lineItem.quantity_pending = Math.max(0, Math.round(((Number(lineItem.quantity_ordered) || 0) - newCumulativeReceived) * 1000) / 1000);
        if (rx.expiry_date) {
          lineItem.expiry_date = rx.expiry_date;
        }

        // 2. Stage product stock increment (persisted atomically with PO below)
        const prod = db.products.find(p => p.item_sn === rx.item_sn);
        if (prod) {
          const prevStock = Number(prod.quantity) || 0;
          const newStock = Math.round((prevStock + batchQty) * 1000) / 1000;
          prod.quantity = newStock;
          if (rx.expiry_date) {
            prod.expiry_date = rx.expiry_date;
          }
          if (lineItem && lineItem.unit_cost) {
            prod.item_cost = Number(lineItem.unit_cost);
          }
          updatedProductsToPersist.push(prod);
          batchLogItems.push(`${prod.item_name} (+${batchQty} ${prod.product_measure_unit || 'units'}, now: ${newStock})`);
        } else {
          batchLogItems.push(`${rx.item_sn} (+${batchQty})`);
        }
      }

      // Append receipt batch to history
      const normalizedBatch = {
        receipt_id: incomingReceiptId || `REC-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
        received_at: receiptBatch?.received_at || new Date().toISOString(),
        received_by_staff_id: reqUser?.staffId || receiptBatch?.received_by_staff_id || receiptBatch?.receivedByStaffId || req.body.staff_id || 'STAFF',
        received_by_staff_name: receiptBatch?.received_by_staff_name || receiptBatch?.receivedByStaffName || req.body.staff_name || 'Staff',
        received_by_role: reqUser?.role || receiptBatch?.received_by_role || 'Supervisor',
        delivery_note_ref: receiptBatch?.delivery_reference || receiptBatch?.delivery_note_ref || receiptBatch?.deliveryReference || '',
        notes: receiptBatch?.receipt_notes || receiptBatch?.notes || receiptBatch?.receiptNotes || 'Goods receipt',
        items: validItemsToReceive.map(it => {
          const matched = targetPo.items.find((ti: any) => ti.item_sn === it.item_sn);
          return {
            item_sn: it.item_sn,
            item_name: matched?.item_name || it.item_sn,
            quantity_received: Number(it.quantity_received) || 0,
            expiry_date: it.expiry_date || matched?.expiry_date,
          };
        }),
      };
      targetPo.receiving_history.unshift(normalizedBatch);

      // Recalculate top-level aggregate quantities
      targetPo.quantity_ordered = targetPo.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_ordered) || 0), 0);
      targetPo.quantity_received = targetPo.items.reduce((sum: number, it: any) => sum + (Number(it.quantity_received) || 0), 0);
      targetPo.quantity_pending = Math.max(0, Math.round((targetPo.quantity_ordered - targetPo.quantity_received) * 1000) / 1000);

      // Check whether ALL items are fully received
      const allFullyReceived = targetPo.items.every((i: any) =>
        (Number(i.quantity_received) || 0) >= (Number(i.quantity_ordered) || 0)
      );

      if (allFullyReceived) {
        targetPo.status = 'RECEIVED';
        targetPo.actual_delivery_date = new Date().toISOString().split('T')[0];
      } else {
        targetPo.status = 'PARTIALLY_RECEIVED';
      }

      // Tamper-evident Audit Log Entry
      const staffName = normalizedBatch.received_by_staff_name;
      const auditEntry = buildServerAuditEntry({
        staff_id: normalizedBatch.received_by_staff_id,
        staff_name: staffName,
        staff_role: normalizedBatch.received_by_role,
        category: 'Purchasing',
        action: allFullyReceived ? 'GOODS_RECEIVED' : 'PARTIAL_GOODS_RECEIVED',
        details: `${allFullyReceived ? 'Fully Received' : 'Partially Received'} PO ${targetPo.po_id}. Items: ${batchLogItems.join(', ')}. Receiver: ${staffName}. Pending remaining: ${targetPo.quantity_pending}.`,
        severity: 'SUCCESS',
      });
      db.auditLogs.unshift(auditEntry);

      // Commit stock increments, updated PO, and audit log together in one atomic SQLite transaction
      sqliteDb.receivePurchaseOrder(targetPo, updatedProductsToPersist, auditEntry);
    } else {
      // Non-receiving PO create / metadata update
      sqliteDb.upsertPurchaseOrder(targetPo);
    }

    if (idx !== -1) {
      db.purchaseOrders[idx] = targetPo;
    } else {
      db.purchaseOrders.unshift(targetPo);
    }

    saveDatabase();
    sqliteDb.checkpoint('PASSIVE');

    broadcast('PURCHASE_ORDERS_UPDATED', {
      purchaseOrders: db.purchaseOrders,
      products: db.products,
    });

    res.json({
      success: true,
      po: targetPo,
      purchaseOrders: db.purchaseOrders,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/purchase-orders:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 12b. Purchase Orders DELETE: permanently removes a purchase order by ID and broadcasts the updated list
app.delete('/api/purchase-orders/:id', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ success: false, error: 'ID required' });

    if (!Array.isArray(db.purchaseOrders)) {
      db.purchaseOrders = sqliteDb.getTable('purchase_orders');
    }
    const existingPo = db.purchaseOrders.find(p => p.po_id === id || p.id === id);
    if (existingPo && (existingPo.status === 'RECEIVED' || existingPo.status === 'PARTIALLY_RECEIVED')) {
      return res.status(400).json({
        success: false,
        error: `Cannot delete Purchase Order ${id} because goods have already been received (${existingPo.status}).`,
      });
    }
    db.purchaseOrders = db.purchaseOrders.filter(p => p.po_id !== id && p.id !== id);
    sqliteDb.deletePurchaseOrder(id);

    saveDatabase();
    sqliteDb.checkpoint('PASSIVE');
    broadcast('PURCHASE_ORDERS_UPDATED', {
      purchaseOrders: db.purchaseOrders,
      products: db.products,
    });

    res.json({
      success: true,
      purchaseOrders: db.purchaseOrders,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12c. Bulk Import / Upsert Purchase Orders
// Creates a SQLite migration backup first, bulk-upserts purchase orders, and optionally updates product stock
app.post('/api/purchase-orders/bulk', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { purchaseOrders: newOrders, updateExisting = true, updateInventory = false } = req.body;
    if (!Array.isArray(newOrders) || newOrders.length === 0) {
      return res.status(400).json({ success: false, error: 'Purchase orders array required' });
    }

    const backupSnapshot = sqliteDb.createMigrationBackup('purchase_orders');
    const result = sqliteDb.bulkUpsertPurchaseOrders(newOrders, { updateExisting, updateInventory });
    db.purchaseOrders = sqliteDb.getTable('purchase_orders');
    if (updateInventory) {
      db.products = sqliteDb.getTable('products');
    }

    saveDatabase();
    broadcast('PURCHASE_ORDERS_UPDATED', {
      purchaseOrders: db.purchaseOrders,
      products: db.products,
    });

    res.json({
      success: true,
      ...result,
      backupSnapshot,
      purchaseOrders: db.purchaseOrders,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/purchase-orders/bulk:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 12b. Dedicated Store Discount PIN Management (Manager / Admin)
// Fetches the store's discount security policy (stacking rules, max discount cap, cost floor, PIN status)
app.get('/api/settings/discount-pin', (_req: Request, res: Response) => {
  try {
    const config = db.discountSecurityConfig || sqliteDb.getDiscountSecurityConfig();
    res.json({
      success: true,
      discountSecurityConfig: config,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in GET /api/settings/discount-pin:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Rotates the hashed store discount override PIN and updates discount guardrails after verifying a Manager/Admin PIN
app.post('/api/settings/discount-pin', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { newPin, managerPin, staff_id, staff_name, stacking_policy, max_discount_percent_cap, enforce_cost_floor } = req.body;

    // Verify manager credentials
    const cleanMgrPin = String(managerPin || '').trim();
    const authorizedManager = db.employees.find(
      e => (e.role === 'Manager' || e.role === 'Admin' || e.role === 'Super Admin') &&
        (verifyPin(cleanMgrPin, e.pin) || (e.password ? verifyPin(cleanMgrPin, e.password) : false))
    );

    if (!authorizedManager) {
      return res.status(403).json({ success: false, error: 'Invalid Manager PIN. Only Managers and Admins can configure discount security and rules.' });
    }

    const currentConfig = db.discountSecurityConfig || sqliteDb.getDiscountSecurityConfig();
    const updatedConfig = {
      ...currentConfig,
      id: 'DISCOUNT_SECURITY_CONFIG',
      is_configured: true,
      updated_at: new Date().toISOString(),
      updated_by_staff_id: authorizedManager.staff_id || staff_id,
      updated_by_staff_name: authorizedManager.staff_name || staff_name,
    };

    if (newPin && String(newPin).trim().length >= 4) {
      updatedConfig.discount_pin = hashPin(String(newPin).trim());
    }
    if (stacking_policy) {
      updatedConfig.stacking_policy = stacking_policy;
    }
    if (typeof max_discount_percent_cap === 'number') {
      updatedConfig.max_discount_percent_cap = max_discount_percent_cap;
    }
    if (typeof enforce_cost_floor === 'boolean') {
      updatedConfig.enforce_cost_floor = enforce_cost_floor;
    }

    db.discountSecurityConfig = updatedConfig;
    sqliteDb.upsertDiscountSecurityConfig(updatedConfig);

    const discSecAudit = {
      id: `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      staff_id: authorizedManager.staff_id,
      staff_name: authorizedManager.staff_name,
      staff_role: authorizedManager.role,
      category: 'Security',
      action: 'DISCOUNT_PIN_ROTATED',
      details: `Discount security policy & PIN updated by ${authorizedManager.staff_name} (${authorizedManager.role}).`,
      severity: 'WARNING',
      hash: `hash_${Date.now()}`,
    };
    db.auditLogs.unshift(discSecAudit);
    sqliteDb.addAuditLog(discSecAudit);

    saveDatabase();
    broadcast('DISCOUNT_SECURITY_UPDATED', { discountSecurityConfig: updatedConfig });

    res.json({
      success: true,
      discountSecurityConfig: updatedConfig,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in POST /api/settings/discount-pin:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12c. Management Discount Rules (Manager / Admin)
// Lists all configured automatic or conditional promotional discount rules
app.get('/api/discount-rules', (_req: Request, res: Response) => {
  try {
    const discountRules = db.discountRules || sqliteDb.getDiscountRules();
    res.json({
      success: true,
      discountRules,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in GET /api/discount-rules:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Creates, updates, or deletes a promotional discount rule, logs an audit entry, and broadcasts to terminals
app.post('/api/discount-rules', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { rule, action, staff_id, staff_name, staff_role } = req.body;
    if (!rule && action !== 'RESET') {
      return res.status(400).json({ success: false, error: 'Rule data is required' });
    }

    if (!Array.isArray(db.discountRules)) {
      db.discountRules = sqliteDb.getDiscountRules();
    }

    const staffTitle = staff_name ? `${staff_name} (${staff_role || 'Manager'})` : 'Store Manager';

    if (action === 'DELETE') {
      const targetId = rule.rule_id;
      db.discountRules = db.discountRules.filter((r: any) => r.rule_id !== targetId);
      sqliteDb.deleteDiscountRule(targetId);

      db.auditLogs.unshift({
        id: `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        staff_id: staff_id || 'STAFF',
        staff_name: staff_name || 'Staff',
        staff_role: staff_role || 'Manager',
        category: 'Discounts',
        action: 'DISCOUNT_RULE_DELETED',
        details: `Discount rule "${rule.name || targetId}" removed by ${staffTitle}.`,
        severity: 'WARNING',
        hash: `hash_${Date.now()}`,
      });
    } else {
      const ruleId = rule.rule_id || `RULE_${Date.now()}`;
      const normalizedRule = {
        ...rule,
        rule_id: ruleId,
        name: String(rule.name).trim(),
        description: String(rule.description || '').trim(),
        condition_type: rule.condition_type,
        threshold_value: Number(rule.threshold_value) || 0,
        discount_type: rule.discount_type,
        discount_value: Number(rule.discount_value) || 0,
        scope: rule.scope || 'BASKET',
        requires_manager_approval: Boolean(rule.requires_manager_approval),
        max_discount_cap: rule.max_discount_cap ? Number(rule.max_discount_cap) : undefined,
        is_active: rule.is_active !== false,
        updated_at: new Date().toISOString(),
      };

      const existingIdx = db.discountRules.findIndex((r: any) => r.rule_id === ruleId);
      if (existingIdx !== -1) {
        db.discountRules[existingIdx] = normalizedRule;
      } else {
        db.discountRules.push(normalizedRule);
      }

      sqliteDb.upsertDiscountRule(normalizedRule);

      const discRuleAudit = {
        id: `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        staff_id: staff_id || 'STAFF',
        staff_name: staff_name || 'Staff',
        staff_role: staff_role || 'Manager',
        category: 'Discounts',
        action: existingIdx !== -1 ? 'DISCOUNT_RULE_UPDATED' : 'DISCOUNT_RULE_CREATED',
        details: `Discount rule "${normalizedRule.name}" ${existingIdx !== -1 ? 'modified' : 'created'} by ${staffTitle}.`,
        severity: 'INFO',
        hash: `hash_${Date.now()}`,
      };
      db.auditLogs.unshift(discRuleAudit);
      sqliteDb.addAuditLog(discRuleAudit);
    }

    saveDatabase();
    broadcast('DISCOUNT_RULES_UPDATED', { discountRules: db.discountRules });

    res.json({
      success: true,
      discountRules: db.discountRules,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in POST /api/discount-rules:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12d. Dynamic Product Category Management (Supervisor / Manager / Admin)
// Returns all store-defined product categories
app.get('/api/categories', (_req: Request, res: Response) => {
  try {
    const categories = db.categories || sqliteDb.getCategories();
    res.json({
      success: true,
      categories,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in GET /api/categories:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Creates, renames/updates, or deletes product categories; when renamed, cascades the new name across matching products
app.post('/api/categories', requireRole('Supervisor', 'Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const action = req.body.action || 'CREATE';
    const cat = req.body.category || {};
    const catId = cat.id || req.body.id || (action === 'CREATE' ? `CAT-${Date.now()}` : undefined);
    const catName = cat.name !== undefined ? cat.name : req.body.name;
    const catDesc = cat.description !== undefined ? cat.description : req.body.description;
    const oldName = req.body.oldName || cat.oldName;
    const staff_id = req.body.staff_id;
    const staff_name = req.body.staff_name;
    const staff_role = req.body.staff_role;

    if (!Array.isArray(db.categories)) {
      db.categories = sqliteDb.getCategories();
    }

    const staffTitle = staff_name ? `${staff_name} (${staff_role || 'Staff'})` : 'Authorized Staff';
    let normalizedCat: any = null;

    if (action === 'DELETE') {
      const targetId = catId || req.body.id;
      if (!targetId) {
        return res.status(400).json({ success: false, error: 'Category ID is required for deletion' });
      }

      const deletedCat = db.categories.find((c: any) => c.id === targetId);
      db.categories = db.categories.filter((c: any) => c.id !== targetId);
      sqliteDb.deleteCategory(targetId);

      const auditEntry = {
        id: `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        staff_id: staff_id || 'STAFF',
        staff_name: staff_name || 'Staff',
        staff_role: staff_role || 'Supervisor',
        category: 'Inventory',
        action: 'CATEGORY_DELETED',
        details: `Product Category "${deletedCat?.name || targetId}" removed by ${staffTitle}.`,
        severity: 'INFO',
        hash: `hash_${Date.now()}`,
      };
      db.auditLogs.unshift(auditEntry);
      sqliteDb.addAuditLog(auditEntry);
    } else {
      if (!catName || !String(catName).trim()) {
        return res.status(400).json({ success: false, error: 'Category name is required' });
      }

      const targetId = catId || `CAT-${Date.now()}`;
      normalizedCat = {
        ...cat,
        id: targetId,
        name: String(catName).trim(),
        description: catDesc !== undefined ? String(catDesc).trim() : '',
        created_at: cat.created_at || req.body.created_at || new Date().toISOString(),
        created_by: staffTitle,
      };

      const existingIdx = db.categories.findIndex((c: any) => c.id === targetId || c.name.toLowerCase() === normalizedCat.name.toLowerCase());
      const isRename = existingIdx !== -1 && oldName && oldName !== normalizedCat.name;

      if (existingIdx !== -1) {
        db.categories[existingIdx] = { ...db.categories[existingIdx], ...normalizedCat };
      } else {
        db.categories.push(normalizedCat);
      }
      sqliteDb.upsertCategory(normalizedCat);

      // If renamed, update all associated products in inventory & SQLite
      let updatedProductsCount = 0;
      if (isRename) {
        if (!Array.isArray(db.products)) {
          db.products = sqliteDb.getTable('products');
        }
        for (const prod of db.products) {
          if (prod.product_category === oldName) {
            prod.product_category = normalizedCat.name;
            sqliteDb.upsertProduct(prod);
            updatedProductsCount++;
          }
        }
      }

      const auditEntry = {
        id: `AUDIT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        staff_id: staff_id || 'STAFF',
        staff_name: staff_name || 'Staff',
        staff_role: staff_role || 'Supervisor',
        category: 'Inventory',
        action: existingIdx !== -1 ? 'CATEGORY_UPDATED' : 'CATEGORY_CREATED',
        details: `Category "${normalizedCat.name}" ${existingIdx !== -1 ? 'updated' : 'created'} by ${staffTitle}.${updatedProductsCount > 0 ? ` Updated ${updatedProductsCount} products.` : ''}`,
        severity: 'SUCCESS',
        hash: `hash_${Date.now()}`,
      };
      db.auditLogs.unshift(auditEntry);
      sqliteDb.addAuditLog(auditEntry);
    }

    saveDatabase();
    sqliteDb.checkpoint('PASSIVE');

    broadcast('CATEGORIES_UPDATED', {
      categories: db.categories,
      products: db.products,
    });

    res.json({
      success: true,
      category: normalizedCat,
      categories: db.categories,
      products: db.products,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in POST /api/categories:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 13. Employees / Staff (sanitized: never expose PIN or password hashes to client screens)
app.get('/api/employees', (_req: Request, res: Response) => {
  try {
    if (!Array.isArray(db.employees)) {
      db.employees = sqliteDb.getTable('employees');
    }
    res.json({
      success: true,
      employees: sanitizeEmployees(db.employees),
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Creates, updates, or deletes a staff account, preserving existing PIN/password hashes on profile edits
app.post('/api/employees', requireRole('Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { employee, action } = req.body;
    if (!employee || !employee.staff_id) {
      return res.status(400).json({ success: false, error: 'Employee data with valid staff_id is required' });
    }

    if (!Array.isArray(db.employees)) {
      db.employees = sqliteDb.getTable('employees');
    }

    if (action === 'DELETE') {
      db.employees = db.employees.filter(e => e.staff_id !== employee.staff_id);
      sqliteDb.deleteEmployee(employee.staff_id);
    } else {
      const idx = db.employees.findIndex(e => e.staff_id === employee.staff_id);
      const existing = idx !== -1
        ? db.employees[idx]
        : sqliteDb.getById<any>('employees', 'staff_id', employee.staff_id);
      const mergedEmployee = {
        ...(existing || {}),
        ...employee,
        // Preserve authoritative stored hashes when profile edits omit pin/password
        pin: employee.pin ? employee.pin : (existing?.pin || ''),
        password: employee.password ? employee.password : (existing?.password ?? undefined),
      };
      sqliteDb.upsertEmployee(mergedEmployee);
      if (idx !== -1) {
        db.employees[idx] = mergedEmployee;
      } else {
        db.employees.unshift(mergedEmployee);
      }
    }

    saveDatabase();
    sqliteDb.checkpoint('FULL');
    const safeEmployees = sanitizeEmployees(db.employees);
    broadcast('EMPLOYEES_UPDATED', { employees: safeEmployees });

    res.json({
      success: true,
      employees: safeEmployees,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/employees:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 14. POS Terminal Setup & Account Mapping
// Lists all configured POS card terminals and bank transfer settlement accounts
app.get('/api/pos-terminals', (req: Request, res: Response) => {
  res.json({
    success: true,
    posTerminals: db.posTerminals || [],
    version: db.version,
  });
});

// Creates, updates, or deletes a POS terminal/bank mapping; ensures only one default exists per terminal type
app.post('/api/pos-terminals', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { terminal, action } = req.body;
    if (!terminal || !terminal.id) {
      return res.status(400).json({ success: false, error: 'Terminal data required' });
    }

    if (!Array.isArray(db.posTerminals)) {
      db.posTerminals = [];
    }

    if (action === 'DELETE') {
      db.posTerminals = db.posTerminals.filter(t => t.id !== terminal.id);
      sqliteDb.deletePosTerminal(terminal.id);
    } else {
      // If marking as default, reset previous default of same type in both RAM and SQLite
      if (terminal.is_default) {
        db.posTerminals.forEach(t => {
          if (t.type === terminal.type && t.id !== terminal.id && t.is_default) {
            t.is_default = false;
            sqliteDb.upsertPosTerminal(t);
          }
        });
      }
      sqliteDb.upsertPosTerminal(terminal);
      const idx = db.posTerminals.findIndex(t => t.id === terminal.id);
      if (idx !== -1) {
        db.posTerminals[idx] = { ...db.posTerminals[idx], ...terminal };
      } else {
        db.posTerminals.unshift(terminal);
      }
    }

    saveDatabase();
    broadcast('POS_TERMINALS_UPDATED', { posTerminals: db.posTerminals });

    res.json({
      success: true,
      posTerminals: db.posTerminals,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/pos-terminals:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// Permanently deletes a POS terminal or bank settlement account mapping by ID
app.delete('/api/pos-terminals/:id', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ success: false, error: 'ID required' });

    if (!Array.isArray(db.posTerminals)) db.posTerminals = [];
    db.posTerminals = db.posTerminals.filter(t => t.id !== id);
    sqliteDb.deletePosTerminal(id);

    saveDatabase();
    broadcast('POS_TERMINALS_UPDATED', { posTerminals: db.posTerminals });

    res.json({
      success: true,
      posTerminals: db.posTerminals,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14b. Suppliers Management
// Returns the list of product suppliers
app.get('/api/suppliers', (req: Request, res: Response) => {
  res.json({
    success: true,
    suppliers: db.suppliers || [],
    version: db.version,
  });
});

// Creates, updates, or deletes a supplier record in SQLite and memory, then broadcasts to terminals
app.post('/api/suppliers', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { supplier, action } = req.body;
    if (!supplier || (!supplier.supplier_id && !supplier.id)) {
      return res.status(400).json({ success: false, error: 'Supplier data required' });
    }
    const sId = supplier.supplier_id || supplier.id;
    supplier.supplier_id = sId;

    if (!Array.isArray(db.suppliers)) db.suppliers = [];

    if (action === 'DELETE') {
      const hasOpenPo = (db.purchaseOrders || []).some(
        (p: any) => p.supplier_id === sId && (p.status === 'PENDING' || p.status === 'PARTIALLY_RECEIVED')
      );
      if (hasOpenPo) {
        return res.status(400).json({
          success: false,
          error: 'Cannot delete supplier with open or partially received purchase orders.',
        });
      }
      db.suppliers = db.suppliers.filter(s => s.supplier_id !== sId);
      sqliteDb.deleteSupplier(sId);
    } else {
      sqliteDb.upsertSupplier(supplier);
      const idx = db.suppliers.findIndex(s => s.supplier_id === sId);
      if (idx !== -1) {
        db.suppliers[idx] = { ...db.suppliers[idx], ...supplier };
      } else {
        db.suppliers.unshift(supplier);
      }
    }

    saveDatabase();
    broadcast('SUPPLIERS_UPDATED', { suppliers: db.suppliers });

    res.json({
      success: true,
      suppliers: db.suppliers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/suppliers:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Permanently removes a supplier record by ID
app.delete('/api/suppliers/:id', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) return res.status(400).json({ success: false, error: 'ID required' });

    const hasOpenPo = (db.purchaseOrders || []).some(
      (p: any) => p.supplier_id === id && (p.status === 'PENDING' || p.status === 'PARTIALLY_RECEIVED')
    );
    if (hasOpenPo) {
      return res.status(400).json({
        success: false,
        error: 'Cannot delete supplier with open or partially received purchase orders.',
      });
    }

    sqliteDb.deleteSupplier(id);
    if (!Array.isArray(db.suppliers)) db.suppliers = [];
    db.suppliers = db.suppliers.filter(s => s.supplier_id !== id);

    saveDatabase();
    broadcast('SUPPLIERS_UPDATED', { suppliers: db.suppliers });

    res.json({
      success: true,
      suppliers: db.suppliers,
      version: db.version,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 16b. Bulk Import / Upsert Suppliers
// Takes a pre-import migration backup snapshot in SQLite before bulk-upserting suppliers
app.post('/api/suppliers/bulk', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { suppliers: newSuppliers, updateExisting = true } = req.body;
    if (!Array.isArray(newSuppliers) || newSuppliers.length === 0) {
      return res.status(400).json({ success: false, error: 'Suppliers array required' });
    }

    const backupSnapshot = sqliteDb.createMigrationBackup('suppliers');
    const result = sqliteDb.bulkUpsertSuppliers(newSuppliers, { updateExisting });
    db.suppliers = sqliteDb.getTable('suppliers');

    saveDatabase();
    broadcast('SUPPLIERS_UPDATED', { suppliers: db.suppliers });

    res.json({
      success: true,
      ...result,
      backupSnapshot,
      suppliers: db.suppliers,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/suppliers/bulk:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 14c. Local Image Upload for Items
// Decodes a base64 image or data URI, determines a safe file extension & filename,
// saves it into the persistent UPLOADS_DIR folder, and returns its `/uploads/...` URL.
app.post('/api/upload-image', requireAuth, (req: Request, res: Response) => {
  try {
    const fileData = req.body.fileData || req.body.image;
    const fileName = req.body.fileName || req.body.filename;
    if (!fileData || typeof fileData !== 'string') {
      return res.status(400).json({ success: false, error: 'Image data payload required' });
    }

    let buffer: Buffer;
    let extension = '.png';

    const matches = fileData.match(/^data:([A-Za-z0-9.+/-]+);base64,(.+)$/);
    if (matches && matches.length === 3) {
      const mime = matches[1].toLowerCase();
      if (mime.includes('svg')) {
        return res.status(400).json({ success: false, error: 'SVG uploads are not permitted for security reasons. Please use PNG, JPEG, WEBP, or GIF.' });
      }
      if (mime.includes('jpeg') || mime.includes('jpg')) extension = '.jpg';
      else if (mime.includes('png')) extension = '.png';
      else if (mime.includes('webp')) extension = '.webp';
      else if (mime.includes('gif')) extension = '.gif';
      else {
        return res.status(400).json({ success: false, error: 'Unsupported image format. Allowed: PNG, JPEG, WEBP, GIF.' });
      }
      buffer = Buffer.from(matches[2], 'base64');
    } else {
      buffer = Buffer.from(fileData, 'base64');
    }

    // Enforce 5 MB decoded image ceiling
    if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Image size must be between 1 byte and 5 MB.' });
    }

    // Verify file magic bytes (PNG, JPEG, GIF, WEBP) to reject disguised scripts/non-images
    const isPng = buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isGif = buffer.length >= 4 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38;
    const isWebp = buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
    if (!isPng && !isJpeg && !isGif && !isWebp) {
      return res.status(400).json({ success: false, error: 'Invalid image content. File must be a valid PNG, JPEG, WEBP, or GIF.' });
    }
    if (isPng) extension = '.png';
    else if (isJpeg) extension = '.jpg';
    else if (isGif) extension = '.gif';
    else if (isWebp) extension = '.webp';

    if (fileName) {
      const originalExt = path.extname(fileName).toLowerCase();
      if (originalExt === '.svg') {
        return res.status(400).json({ success: false, error: 'SVG uploads are not permitted for security reasons.' });
      }
    }

    const cleanBase = fileName
      ? path.basename(fileName, path.extname(fileName)).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 30)
      : 'item';
    const savedName = `img_${Date.now()}_${cleanBase}${extension}`;
    const targetPath = path.join(UPLOADS_DIR, savedName);

    fs.writeFileSync(targetPath, buffer);

    const relativeUrl = `/uploads/${savedName}`;
    res.json({
      success: true,
      url: relativeUrl,
      fileName: savedName,
    });
  } catch (err: any) {
    console.error('Error in /api/upload-image:', err);
    res.status(500).json({ success: false, error: err.message || 'Image upload failed' });
  }
});

// 14d. Receipt & Branding Customization Settings
// Returns business receipt header/footer, logo, and thermal paper width configuration
app.get('/api/receipt-settings', (req: Request, res: Response) => {
  const settings = sqliteDb.getReceiptSettings() || db.receiptSettings;
  res.json({
    success: true,
    settings,
    version: db.version,
  });
});

// Updates store receipt branding & print layout settings (authenticated), logs an audit entry, and broadcasts
app.post('/api/receipt-settings', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { settings } = req.body;
    if (!settings) {
      return res.status(400).json({ success: false, error: 'Receipt settings payload required' });
    }

    db.receiptSettings = settings;
    sqliteDb.upsertReceiptSettings(settings);

    // Record audit trail entry
    const auditEntry = {
      id: `AUD-${Date.now().toString().slice(-6)}`,
      timestamp: new Date().toISOString(),
      staff_id: (req as any).user?.staffId || 'ADMIN',
      staff_name: settings.updated_by_staff_name || 'Manager/Admin',
      role: (req as any).user?.role || 'Admin',
      category: 'Administration',
      action: 'RECEIPT_SETTINGS_UPDATED',
      details: `Receipt branding updated by ${settings.updated_by_staff_name || 'Admin'}. Business: "${settings.business_name}", Logo: ${settings.logo_base64 ? 'Active' : 'None'}, Roll: ${settings.paper_width}.`,
      severity: 'INFO',
    };
    db.auditLogs.unshift(auditEntry);
    sqliteDb.addAuditLog(auditEntry);

    saveDatabase(db);
    broadcast('RECEIPT_SETTINGS_UPDATED', {
      version: db.version,
      settings: db.receiptSettings,
      auditEntry,
    });

    res.json({
      success: true,
      settings: db.receiptSettings,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/receipt-settings:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 15. Cash Reconciliation & Transfer to Bank
// Lists all recorded cash drops (POS_TO_BANK) and float replenishments (BANK_TO_POS)
app.get('/api/cash-transfers', (req: Request, res: Response) => {
  res.json({
    success: true,
    cashTransfers: db.cashTransfers || [],
    version: db.version,
  });
});

// Records a cash-to-bank deposit or bank-to-drawer float replenishment in SQLite with a detailed financial audit log
app.post('/api/cash-transfers', requireRole('Manager', 'Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    const { transfer } = req.body;
    if (!transfer || !transfer.transfer_id) {
      return res.status(400).json({ success: false, error: 'Transfer data required' });
    }

    const transferType = transfer.transfer_type || (transfer.destination_bank_name ? 'POS_TO_BANK' : 'BANK_TO_POS');
    if (!['POS_TO_BANK', 'BANK_TO_POS'].includes(transferType)) {
      return res.status(400).json({ success: false, error: 'Invalid transfer_type. Expected POS_TO_BANK or BANK_TO_POS.' });
    }
    transfer.transfer_type = transferType;
    const isBankToPos = transferType === 'BANK_TO_POS';

    const amtNum = Number(transfer.amount_transferred ?? transfer.amount);
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      return res.status(400).json({ success: false, error: 'Transfer amount must be a positive number.' });
    }

    if (!Array.isArray(db.cashTransfers)) {
      db.cashTransfers = [];
    }

    db.cashTransfers.unshift(transfer);
    // Write directly to SQLite database with WAL checkpoint
    sqliteDb.addCashTransfer(transfer);

    const remainingFloat = Number(transfer.cashier_cash_after ?? transfer.cashier_cash_remaining) || 0;

    // Record tamper-evident chained audit trail entry
    const auditEntry = buildServerAuditEntry({
      idPrefix: 'AUD',
      timestamp: transfer.date_time || new Date().toISOString(),
      staff_id: (req as any).user?.staffId || transfer.manager_staff_id || 'MANAGER',
      staff_name: transfer.manager_staff_name || 'Manager',
      role: (req as any).user?.role || transfer.manager_role || 'Manager',
      category: 'Finance',
      action: isBankToPos ? 'BANK_TO_POS_FLOAT_REPLENISHMENT' : 'CASH_TRANSFER_TO_BANK',
      details: isBankToPos
        ? `Manager ${transfer.manager_staff_name} replenished ${getServerCurrency()}${amtNum.toLocaleString()} float from ${transfer.bank_name || transfer.destination_bank_name || 'Bank'} to Cashier ${transfer.cashier_staff_name} (${transfer.cashier_staff_id}). New cashier float: ${getServerCurrency()}${remainingFloat.toLocaleString()}. Note: "${transfer.notes || ''}"`
        : `Manager ${transfer.manager_staff_name} transferred ${getServerCurrency()}${amtNum.toLocaleString()} cash from Cashier ${transfer.cashier_staff_name} (${transfer.cashier_staff_id}) to ${transfer.destination_bank_name || 'Bank'} (${transfer.destination_account_number || ''}). Remaining cashier float: ${getServerCurrency()}${remainingFloat.toLocaleString()}. Note: "${transfer.notes || ''}"`,
      severity: 'SUCCESS',
      metadata: {
        transfer_id: transfer.transfer_id,
        transfer_type: transferType,
        amount: amtNum,
        cashier_id: transfer.cashier_staff_id,
        deposit_slip: transfer.deposit_slip_number,
      },
    });

    db.auditLogs.unshift(auditEntry);
    sqliteDb.addAuditLog(auditEntry);

    saveDatabase();
    broadcast('CASH_TRANSFER_PROCESSED', {
      transfer,
      auditLog: auditEntry,
    });

    res.json({
      success: true,
      transfer,
      auditLog: auditEntry,
      version: db.version,
    });
  } catch (err: any) {
    console.error('Error in /api/cash-transfers:', err);
    res.status(500).json({ success: false, error: err.message || 'Internal server error' });
  }
});

// 16. Admin Reset to Default: removes the JSON mirror file, reloads state from SQLite, and notifies terminals
app.post('/api/admin/reset', requireRole('Admin', 'Super Admin'), (req: Request, res: Response) => {
  try {
    if (fs.existsSync(DB_FILE)) {
      fs.unlinkSync(DB_FILE);
    }
    db = loadDatabase();
    broadcast('DATABASE_RESET', { version: db.version });
    res.json({ success: true, message: 'JSON mirror cleared and state reloaded from SQLite', version: db.version, db });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 16b. Legacy Factory Data Reset placeholder (Consolidated into strict Super Admin /api/admin/factory-reset above)
// See line 345 for the unified, cryptographically enforced SQLite WAL purge implementation.

// 17. Database Backup Export & Restore (Accessible to all authorized staff)

/**
 * Shared route handler that builds a complete, self-contained JSON export of
 * every POS table and configuration object for download or off-machine archival.
 */
const handleDatabaseBackup = (req: Request, res: Response) => {
  try {
    const snapshot = sqliteDb.getSnapshot({ includeStockMovements: true });
    const backupData = {
      system: 'SMARTSALES POS & INVENTORY',
      version: db.version || snapshot?.version || 1,
      export_date: new Date().toISOString(),
      products: db.products || snapshot?.products || [],
      customers: db.customers || snapshot?.customers || [],
      suppliers: db.suppliers || snapshot?.suppliers || [],
      employees: db.employees || snapshot?.employees || [],
      purchaseOrders: db.purchaseOrders || snapshot?.purchaseOrders || [],
      sales: snapshot?.sales || db.sales || [],
      refunds: db.refunds || snapshot?.refunds || [],
      auditLogs: snapshot?.auditLogs || db.auditLogs || [],
      cycleCounts: db.cycleCounts || snapshot?.cycleCounts || [],
      stockTransfers: db.stockTransfers || snapshot?.stockTransfers || [],
      stockMovements: snapshot?.stockMovements || [],
      parkedOrders: db.parkedOrders || snapshot?.parkedOrders || [],
      voidedOrders: db.voidedOrders || snapshot?.voidedOrders || [],
      posTerminals: db.posTerminals || snapshot?.posTerminals || [],
      cashTransfers: db.cashTransfers || snapshot?.cashTransfers || [],
      customerDebtRepayments: db.customerDebtRepayments || snapshot?.customerDebtRepayments || sqliteDb.getCustomerDebtRepayments() || [],
      receiptSettings: db.receiptSettings || snapshot?.receiptSettings || sqliteDb.getReceiptSettings() || null,
      discountSecurityConfig: db.discountSecurityConfig || snapshot?.discountSecurityConfig || sqliteDb.getDiscountSecurityConfig() || null,
      categories: db.categories || snapshot?.categories || sqliteDb.getCategories() || [],
      discountRules: db.discountRules || snapshot?.discountRules || sqliteDb.getDiscountRules() || [],
    };

    res.json({
      success: true,
      backup: backupData,
      filename: `smartsales_pos_backup_${new Date().toISOString().slice(0, 10)}.json`,
    });
  } catch (err: any) {
    console.error('Error in GET /api/database/backup:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to export database backup' });
  }
};
// Register both current (`/api/database/backup`) and legacy (`/api/admin/backup`) export aliases
app.get('/api/database/backup', handleDatabaseBackup);
app.get('/api/admin/backup', handleDatabaseBackup);

// Mirrors a live SQLite backup copy into an admin-configured external folder (USB drive or cloud sync directory)
app.post('/api/database/mirror-backup', requireAuth, (req: Request, res: Response) => {
  try {
    let mirrorDir = typeof req.body?.mirrorDir === 'string' ? req.body.mirrorDir.trim() : '';
    if (!mirrorDir) {
      const cfgPath = path.resolve(DATA_DIR, 'backup_mirror_config.json');
      if (fs.existsSync(cfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
        mirrorDir = cfg?.mirrorDir || '';
      }
    }
    if (!mirrorDir) {
      return res.status(400).json({ success: false, error: 'No external backup mirror folder configured.' });
    }
    const result = sqliteDb.mirrorBackupToDir(mirrorDir);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Mirror backup failed' });
  }
});

/**
 * Shared route handler that restores the entire POS database from an uploaded
 * JSON backup file. Guarantees the Super Admin account is preserved so staff
 * cannot lock themselves out, commits a full SQLite snapshot + synchronous JSON
 * backup + TRUNCATE WAL checkpoint, records an audit entry, and broadcasts a reset.
 */
const handleDatabaseRestore = (req: Request, res: Response) => {
  try {
    const { backup, staff_id, staff_name, staff_role } = req.body;
    if (!backup || typeof backup !== 'object') {
      return res.status(400).json({ success: false, error: 'Invalid backup file: Payload must be a valid JSON object' });
    }

    // Structural validation: a real SmartSales backup carries at least one known data collection
    const knownCollections = ['products', 'customers', 'sales', 'employees', 'suppliers', 'purchaseOrders'];
    if (!knownCollections.some(k => Array.isArray((backup as any)[k]))) {
      return res.status(400).json({ success: false, error: 'Invalid backup file: no SmartSales data collections were found' });
    }

    // Safety net: snapshot the current database before it is replaced so a bad restore can be undone
    let preRestoreSnapshot: string | null = null;
    try { preRestoreSnapshot = sqliteDb.createMigrationBackup('pre-restore'); } catch (e: any) { console.warn('[SERVER] Pre-restore backup failed:', e?.message); }

    const operatorName = staff_name ? `${staff_name} (${staff_role || 'Staff'})` : 'Authorized Staff';

    // Ensure pristine or incoming Super Admin is never lost
    let restoredEmployees = Array.isArray(backup.employees) ? backup.employees : [];
    if (!restoredEmployees.some((e: any) => e.role === 'Super Admin' || e.username?.toLowerCase() === 'boluwatife')) {
      const existingSuperAdmin = (db.employees || []).find((e: any) => e.role === 'Super Admin');
      if (existingSuperAdmin) {
        restoredEmployees.unshift(existingSuperAdmin);
      }
    }

    db = {
      version: (db.version || 0) + 1,
      lastUpdated: new Date().toISOString(),
      products: Array.isArray(backup.products) ? backup.products : [],
      customers: Array.isArray(backup.customers) ? backup.customers : [],
      suppliers: Array.isArray(backup.suppliers) ? backup.suppliers : [],
      employees: restoredEmployees,
      purchaseOrders: Array.isArray(backup.purchaseOrders) ? backup.purchaseOrders : [],
      sales: Array.isArray(backup.sales) ? backup.sales : [],
      refunds: Array.isArray(backup.refunds) ? backup.refunds : [],
      auditLogs: Array.isArray(backup.auditLogs) ? backup.auditLogs : [],
      cycleCounts: Array.isArray(backup.cycleCounts) ? backup.cycleCounts : [],
      stockTransfers: Array.isArray(backup.stockTransfers) ? backup.stockTransfers : [],
      parkedOrders: Array.isArray(backup.parkedOrders) ? backup.parkedOrders : [],
      voidedOrders: Array.isArray(backup.voidedOrders) ? backup.voidedOrders : [],
      posTerminals: Array.isArray(backup.posTerminals) ? backup.posTerminals : [],
      cashTransfers: Array.isArray(backup.cashTransfers) ? backup.cashTransfers : [],
      customerDebtRepayments: Array.isArray(backup.customerDebtRepayments) ? backup.customerDebtRepayments : (db.customerDebtRepayments || sqliteDb.getCustomerDebtRepayments() || []),
      receiptSettings: backup.receiptSettings || db.receiptSettings || sqliteDb.getReceiptSettings() || null,
      discountSecurityConfig: backup.discountSecurityConfig || db.discountSecurityConfig || sqliteDb.getDiscountSecurityConfig() || null,
      categories: Array.isArray(backup.categories) ? backup.categories : (db.categories || sqliteDb.getCategories() || []),
      discountRules: Array.isArray(backup.discountRules) ? backup.discountRules : (db.discountRules || sqliteDb.getDiscountRules() || []),
    };

    // Log the restore event into audit log
    const auditEntry = buildServerAuditEntry({
      staff_id: (req as any).user?.staffId || staff_id || 'STAFF',
      staff_name: staff_name || 'Staff',
      staff_role: (req as any).user?.role || staff_role || 'Staff',
      category: 'System',
      action: 'DATABASE_BACKUP_EXPORT',
      details: `Database restored and synchronized from external backup file by ${operatorName}. Restored ${db.products.length} products, ${db.sales.length} sales, ${db.customers.length} customers, ${db.categories?.length || 0} categories${Array.isArray(backup.stockMovements) ? `, ${backup.stockMovements.length} stock movements` : ''}.`,
      severity: 'WARNING',
    });
    db.auditLogs.unshift(auditEntry);

    if (Array.isArray(backup.stockMovements)) {
      (db as any).stockMovements = backup.stockMovements;
    }
    saveDatabase(db, { fullSnapshot: true, syncBackup: true });
    delete (db as any).stockMovements;
    if (db.auditLogs.length > 500) {
      db.auditLogs = db.auditLogs.slice(0, 500);
    }
    sqliteDb.checkpoint('TRUNCATE');
    broadcast('DATABASE_RESTORED', { version: db.version });

    res.json({
      success: true,
      message: 'Database successfully restored and synchronized across all terminals',
      preRestoreSnapshot,
      version: db.version,
      summary: {
        productsCount: db.products.length,
        salesCount: db.sales.length,
        customersCount: db.customers.length,
        suppliersCount: db.suppliers.length,
        categoriesCount: db.categories?.length || 0,
        employeesCount: db.employees.length,
      },
      db,
    });
  } catch (err: any) {
    console.error('Error in database restore:', err);
    res.status(500).json({ success: false, error: err.message || 'Failed to restore database from backup' });
  }
};

// Register both current (`/api/database/restore`) and legacy (`/api/admin/import`) restore aliases
app.post('/api/database/restore', requireRole('Manager', 'Admin', 'Super Admin'), handleDatabaseRestore);
app.post('/api/admin/import', requireRole('Manager', 'Admin', 'Super Admin'), handleDatabaseRestore);

// -------------------------------------------------------------
// VITE DEV SERVER (Dev) / STATIC ASSETS (Prod)
// -------------------------------------------------------------

/**
 * Attaches the frontend web app to Express and begins listening on HOST:PORT.
 * In development, mounts Vite middleware for live HMR; in production, serves
 * compiled static assets from `dist/` with a client-side SPA fallback route.
 */
async function startServer() {
  if (!isProduction) {
    // Development mode: embed Vite dev server as Express middleware
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  } else {
    // In bundled production, server.js is inside dist/ directly alongside index.html
    const distPath = fs.existsSync(path.resolve(__dirname, 'index.html'))
      ? __dirname
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));

    // SPA catch-all: let React Router handle non-API client routes
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api')) {
        return next();
      }
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  // Bind to loopback by default (or explicit HOST override) and start accepting traffic
  const HOST = process.env.HOST || '127.0.0.1';
  app.listen(PORT, HOST, () => {
    console.log(`[POS SERVER] Centralized DB server running on http://${HOST}:${PORT} (${isProduction ? 'Production' : 'Development'})`);
  });
}

/**
 * Gracefully terminates the server on OS stop signals (SIGINT/SIGTERM) by
 * flushing the JSON backup mirror synchronously, checkpointing the SQLite WAL
 * journal to the main database file, and closing the SQLite connection cleanly.
 */
function handleShutdown(signal: string) {
  console.log(`[POS SERVER] Received ${signal}. Flushing database buffers and checkpointing SQLite...`);
  try {
    flushJsonBackupSync(db);
    sqliteDb.checkpoint('TRUNCATE');
    sqliteDb.close();
  } catch (err: any) {
    console.error('[POS SERVER] Error during shutdown flush:', err.message);
  }
  process.exit(0);
}

// Register process lifecycle & crash-logging hooks to safeguard database durability
process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  console.error('[POS SERVER] Unhandled Rejection:', reason);
  writeServerCrashLog('unhandledRejection', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[POS SERVER] Uncaught Exception:', err);
  writeServerCrashLog('uncaughtException', err);
  try {
    flushJsonBackupSync(db);
    sqliteDb.checkpoint('TRUNCATE');
  } catch { }
  process.exit(1);
});
process.on('beforeExit', () => {
  try {
    if (jsonBackupDirty) flushJsonBackupSync(db);
    sqliteDb.checkpoint('TRUNCATE');
  } catch { }
});

// Boot the HTTP server and exit with a non-zero code if startup fails
startServer().catch(err => {
  console.error('[POS SERVER] Failed to start server:', err);
  process.exit(1);
});
