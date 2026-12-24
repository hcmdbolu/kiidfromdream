/**
 * SmartSales POS — Electron Desktop Main Process (electron/main.cjs)
 *
 * Entry point for the desktop application shell. Responsible for:
 *  1. Setting up persistent user data storage in the OS Roaming AppData folder
 *     and migrating databases/uploads from earlier product brand folders.
 *  2. Starting and health-checking the embedded Express + SQLite POS backend
 *     server in packaged production builds.
 *  3. Creating and configuring the main application window with context isolation.
 *  4. Providing native desktop capabilities to the UI via IPC handlers (thermal
 *     receipt printing, A4 PDF report export, backup/restore file dialogs,
 *     off-disk mirror folder selection, USB scanner detection, and direct
 *     SQLite audit log reads).
 *  5. Managing application startup, reactivation, and clean shutdown.
 */
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
// Enable Node's built-in `node:sqlite` module inside the Electron runtime
app.commandLine.appendSwitch('experimental-sqlite');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

// Core runtime state and environment configuration
let mainWindow = null;
let serverProcess = null;
const PORT = process.env.PORT || 3000;
const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';

// Ensure the persistent data directory exists in OS Roaming AppData so sales,
// inventory, and settings survive app updates and product rebrands
const appDataRoot = app.getPath('appData');
const appDataDir = path.join(appDataRoot, 'smart-sales', 'data');
if (!fs.existsSync(appDataDir)) {
  fs.mkdirSync(appDataDir, { recursive: true });
}
// Share the resolved data path with the embedded backend server
process.env.POS_DATA_DIR = appDataDir;

// Write timestamped crash/unhandled error stack traces to crash.log (rotates if > 2 MB)
function writeCrashLog(source, err) {
  try {
    const logPath = path.join(appDataDir, 'crash.log');
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > 2 * 1024 * 1024) {
        fs.renameSync(logPath, path.join(appDataDir, 'crash.log.old'));
      }
    } catch { }
    const msg = err && err.stack ? `${err.name || 'Error'}: ${err.message}\n${err.stack}` : String(err);
    fs.appendFileSync(logPath, `\n[${new Date().toISOString()}] [ELECTRON:${source}]\n${msg}\n`, 'utf-8');
  } catch { }
}

process.on('uncaughtException', (err) => {
  console.error('[ELECTRON] Uncaught Exception:', err);
  writeCrashLog('uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[ELECTRON] Unhandled Rejection:', reason);
  writeCrashLog('unhandledRejection', reason);
});

// Single-instance lock prevents a second double-click from starting a duplicate server on port 3000
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// Migrate legacy database from previous app/brand folders if the SmartSales DB doesn't exist yet
// Also carries over SQLite WAL/SHM journal files and uploaded product images to avoid data loss
const userDbPath = path.join(appDataDir, 'pos_database.db');
const userJsonPath = path.join(appDataDir, 'pos_database.json');

if (!fs.existsSync(userDbPath)) {
  const legacyFolders = ['SmartSales POS', 'smartsales-pos', 'KIID FROM DREAM POS', 'kiidfromdream-pos'];
  for (const folder of legacyFolders) {
    const legacyDataDir = path.join(appDataRoot, folder, 'data');
    const legacyDb = fs.existsSync(path.join(legacyDataDir, 'pos_database.db'))
      ? path.join(legacyDataDir, 'pos_database.db')
      : fs.existsSync(path.join(legacyDataDir, 'pos_database.sqlite'))
        ? path.join(legacyDataDir, 'pos_database.sqlite')
        : null;

    if (legacyDb) {
      try {
        fs.copyFileSync(legacyDb, userDbPath);
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(legacyDb + suffix)) {
            fs.copyFileSync(legacyDb + suffix, userDbPath + suffix);
          }
        }
        const legacyUploads = path.join(legacyDataDir, 'uploads');
        const targetUploads = path.join(appDataDir, 'uploads');
        if (fs.existsSync(legacyUploads)) {
          fs.cpSync(legacyUploads, targetUploads, { recursive: true, force: false });
        }
        console.log(`[ELECTRON] Migrated legacy database from ${legacyDataDir} to ${appDataDir}`);
        break;
      } catch (e) {
        console.warn(`[ELECTRON] Failed to migrate legacy DB from ${legacyDataDir}:`, e.message);
      }
    }
  }
}

// Copy initial seed template into AppData on first launch when no database file exists yet
if (!fs.existsSync(userDbPath) && !fs.existsSync(userJsonPath)) {
  const resourceJsonPath = path.join(process.resourcesPath || '', 'data', 'pos_database.json');
  const appJsonPath = path.join(__dirname, '..', 'data', 'pos_database.json');
  const defaultJsonPath = fs.existsSync(resourceJsonPath) ? resourceJsonPath : appJsonPath;

  if (fs.existsSync(defaultJsonPath)) {
    try {
      fs.copyFileSync(defaultJsonPath, userJsonPath);
      console.log('[ELECTRON] Seeded pristine database template into AppData');
    } catch (e) {
      console.warn('Could not copy initial JSON database template:', e.message);
    }
  }
}

/**
 * Probes the local backend server health endpoint (http://127.0.0.1:PORT/api/health)
 * with an 800ms timeout to check whether the HTTP API is accepting requests.
 */
function checkServerReady(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
      resolve(res.statusCode === 200 || res.statusCode === 404);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(800, () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * Repeatedly polls `checkServerReady` every 500ms (up to `maxAttempts`) so the
 * desktop window waits for the backend to come online instead of showing an error page.
 */
async function waitForServer(port, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    const ready = await checkServerReady(port);
    if (ready) return true;
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

/**
 * Starts the local POS backend server when running as a packaged desktop app.
 * In development, the backend is launched separately (`npm run dev`). In production,
 * this tries to import `dist/server.js` directly in-process and falls back to
 * spawning an isolated Node child process if in-process import fails.
 */
async function startBackendServer() {
  if (isDev) {
    // In dev mode, server is run externally with npm run dev (or tsx server.ts)
    return;
  }

  // In production packaged mode, import the bundled server directly in-process
  const serverScript = path.join(__dirname, '..', 'dist', 'server.js');
  if (fs.existsSync(serverScript)) {
    try {
      const { pathToFileURL } = require('url');
      process.env.NODE_ENV = 'production';
      process.env.PORT = PORT.toString();
      process.env.POS_DATA_DIR = appDataDir;
      
      console.log(`[ELECTRON] Starting embedded POS server from: ${serverScript}`);
      await import(pathToFileURL(serverScript).href);
      console.log(`[ELECTRON] Embedded POS server loaded successfully on port ${PORT}`);
    } catch (err) {
      console.error('[ELECTRON] Error importing embedded server:', err);
      // Fallback: spawn as separate child process
      try {
        serverProcess = spawn(process.execPath, ['--experimental-sqlite', serverScript], {
          env: {
            ...process.env,
            NODE_ENV: 'production',
            PORT: PORT.toString(),
            POS_DATA_DIR: appDataDir,
            ELECTRON_RUN_AS_NODE: '1',
          },
          stdio: 'inherit',
        });
      } catch (spawnErr) {
        console.error('[ELECTRON] Fallback spawn failed:', spawnErr);
      }
    }
  }
}

/**
 * Creates and maximizes the main SmartSales POS desktop window with strict
 * renderer isolation (`contextIsolation: true`, `nodeIntegration: false`) and
 * the preload bridge (`preload.cjs`). Waits for the local backend server to
 * respond before loading the app URL, falling back to `dist/index.html` if needed.
 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'SMARTSALES - POS & Inventory System',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
    },
  });

  mainWindow.maximize();

  const appUrl = `http://127.0.0.1:${PORT}`;

  // Wait until the local POS server responds before navigating the window
  waitForServer(PORT).then((ready) => {
    if (ready) {
      mainWindow.loadURL(appUrl);
    } else {
      // Fallback: try loading packaged dist/index.html if the HTTP probe timed out
      const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        mainWindow.loadFile(distIndex);
      } else {
        mainWindow.loadURL(appUrl);
      }
    }
  });

  // Route external HTTP/HTTPS links to the OS default browser instead of spawning popups inside the POS
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Release the window reference when closed so garbage collection and reactivation work cleanly
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// =====================================================================
// IPC Handlers for Native Desktop Capabilities
// Exposed safely to the React UI via `electron/preload.cjs`
// =====================================================================

// Returns the installed desktop app version string from package.json
ipcMain.handle('get-app-version', () => app.getVersion());

// Returns the absolute path to the persistent AppData storage folder
ipcMain.handle('get-data-dir', () => appDataDir);

// Opens the persistent AppData folder in the operating system's file explorer
ipcMain.handle('open-data-folder', async () => {
  await shell.openPath(appDataDir);
  return true;
});

// Lists all printers installed on this workstation for receipt/report printer selection
ipcMain.handle('get-printers', async () => {
  if (!mainWindow) return [];
  try {
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers;
  } catch (err) {
    console.warn('[ELECTRON] Error fetching printers:', err.message);
    return [];
  }
});

// Prints a customer receipt from the active window. If no explicit printer is
// passed, auto-detects common thermal POS printers before falling back to the OS default.
ipcMain.handle('print-receipt', async (event, options = {}) => {
  if (!mainWindow) return false;
  
  let targetDevice = options.deviceName || '';
  if (!targetDevice) {
    try {
      const printers = await mainWindow.webContents.getPrintersAsync();
      // 1. Look for thermal POS printers
      const thermalMatch = printers.find(p => 
        /pos|thermal|receipt|xp-|rp-|epson|zj-|58|80|munbyn/i.test(p.name) ||
        /pos|thermal|receipt|xp-|rp-|epson|zj-|58|80|munbyn/i.test(p.displayName || '')
      );
      // 2. Fallback to system default printer
      const defaultPrinter = printers.find(p => p.isDefault);
      targetDevice = thermalMatch?.name || defaultPrinter?.name || '';
      if (targetDevice) {
        console.log(`[ELECTRON] Auto-detected POS thermal printer: ${targetDevice}`);
      }
    } catch (e) {
      console.warn('[ELECTRON] Could not auto-detect printer:', e.message);
    }
  }

  return new Promise((resolve) => {
    mainWindow.webContents.print(
      {
        silent: options.silent ?? false,
        printBackground: true,
        deviceName: targetDevice,
        margins: { marginType: 'none' },
        ...options,
      },
      (success, failureReason) => {
        if (!success) {
          console.warn('Print failed:', failureReason);
        }
        resolve(success);
      }
    );
  });
});

// Native Save Report / Document as PDF Soft Copy: renders the current view to an A4 PDF and prompts where to save it
ipcMain.handle('save-pdf', async (_event, options = {}) => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  const safeOpts = options && typeof options === 'object' ? options : {};
  try {
    const pdfBuffer = await mainWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: Boolean(safeOpts.landscape),
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });

    const rawName = typeof safeOpts.filename === 'string' && safeOpts.filename.trim()
      ? path.basename(safeOpts.filename.trim()).replace(/[^a-zA-Z0-9._-]/g, '_')
      : `smartsales_report_${new Date().toISOString().slice(0, 10)}.pdf`;
    const defaultName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Download Report as PDF (Soft Copy)',
      defaultPath: defaultName,
      filters: [{ name: 'PDF Document (*.pdf)', extensions: ['pdf'] }],
    });

    if (canceled || !filePath) {
      return { canceled: true };
    }

    fs.writeFileSync(filePath, pdfBuffer);
    return { success: true, filePath };
  } catch (err) {
    console.error('[ELECTRON] save-pdf error:', err);
    return { success: false, error: err.message };
  }
});

// Toggles the desktop application window between fullscreen and normal windowed mode
ipcMain.handle('toggle-fullscreen', () => {
  if (!mainWindow) return false;
  const isFullScreen = mainWindow.isFullScreen();
  mainWindow.setFullScreen(!isFullScreen);
  return !isFullScreen;
});

// Native Save Dialog for Database Backup: writes an exported JSON database snapshot to a user-chosen file
ipcMain.handle('save-backup-file', async (event, payload = {}) => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  const { filename, content } = payload && typeof payload === 'object' ? payload : {};
  if (typeof content !== 'string' || content.length === 0) {
    return { success: false, error: 'Backup content must be a non-empty JSON string.' };
  }
  if (Buffer.byteLength(content, 'utf-8') > 50 * 1024 * 1024) {
    return { success: false, error: 'Backup payload exceeds the 50 MB safety limit.' };
  }
  try {
    const rawName = typeof filename === 'string' && filename.trim()
      ? path.basename(filename.trim()).replace(/[^a-zA-Z0-9._-]/g, '_')
      : `smartsales_pos_backup_${new Date().toISOString().slice(0, 10)}.json`;
    const safeFilename = rawName.toLowerCase().endsWith('.json') ? rawName : `${rawName}.json`;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save POS Database Backup',
      defaultPath: safeFilename,
      filters: [{ name: 'JSON Backup (*.json)', extensions: ['json'] }],
    });
    if (canceled || !filePath) {
      return { canceled: true };
    }
    fs.writeFileSync(filePath, content, 'utf-8');
    return { success: true, filePath };
  } catch (err) {
    console.error('[ELECTRON] Save backup dialog error:', err);
    return { success: false, error: err.message };
  }
});

// Native Open Dialog for Database Restore: prompts the user to select a JSON backup file and returns its contents
ipcMain.handle('open-backup-file', async () => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select POS Database Backup File to Restore',
      filters: [{ name: 'JSON Backup (*.json)', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (canceled || !filePaths || filePaths.length === 0) {
      return { canceled: true };
    }
    const targetPath = filePaths[0];
    const content = fs.readFileSync(targetPath, 'utf-8');
    return { success: true, filePath: targetPath, content };
  } catch (err) {
    console.error('[ELECTRON] Open backup dialog error:', err);
    return { success: false, error: err.message };
  }
});

// Reads the previously configured external off-disk backup mirror folder (e.g., USB drive or cloud sync folder)
ipcMain.handle('get-backup-mirror-dir', async () => {
  try {
    const cfgPath = path.join(appDataDir, 'backup_mirror_config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      return cfg.mirrorDir || null;
    }
  } catch {}
  return null;
});

// Opens a native folder picker to select an external backup mirror directory and saves it in backup_mirror_config.json
ipcMain.handle('select-backup-mirror-dir', async () => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Select External Backup Mirror Folder (USB Drive or Cloud Folder)',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths || filePaths.length === 0) {
      return { canceled: true };
    }
    const mirrorDir = filePaths[0];
    const cfgPath = path.join(appDataDir, 'backup_mirror_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ mirrorDir, updatedAt: new Date().toISOString() }, null, 2), 'utf-8');
    return { success: true, mirrorDir };
  } catch (err) {
    console.error('[ELECTRON] Select backup mirror folder error:', err);
    return { success: false, error: err.message };
  }
});

// Hardware Barcode Scanner & USB HID Detection (Optional Fallback):
// Inspects connected USB HID devices for POS barcode scanner usage pages or known scanner manufacturers
ipcMain.handle('get-connected-scanners', async () => {
  try {
    const HID = require('node-hid');
    const devices = HID.devices();
    return devices.filter(d => 
      d.usagePage === 0x8C || 
      /scanner|barcode|honeywell|zebra|symbol|datalogic|eyoyo|netum/i.test(d.product || '') ||
      /scanner|barcode|honeywell|zebra|symbol|datalogic|eyoyo|netum/i.test(d.manufacturer || '')
    ).map(d => ({
      name: d.product || 'USB Barcode Scanner',
      vendorId: d.vendorId,
      productId: d.productId,
      isHid: true
    }));
  } catch (err) {
    return [];
  }
});

// Native Audit Log IPC Handler (Desktop SQLite direct query fallback):
// Reads recent audit entries straight from pos_database.db (clamped to 1–500 rows) when HTTP access is unavailable
ipcMain.handle('get-audit-logs', async (_event, options = {}) => {
  try {
    const dbPath = path.join(appDataDir, 'pos_database.db');
    if (!fs.existsSync(dbPath)) return [];
    const { DatabaseSync } = require('node:sqlite');
    const localDb = new DatabaseSync(dbPath);
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 200));
    const rows = localDb.prepare('SELECT data FROM audit_logs ORDER BY rowid DESC LIMIT ?').all(limit);
    localDb.close();
    return rows.map(r => JSON.parse(r.data));
  } catch (err) {
    console.warn('[ELECTRON IPC] get-audit-logs fallback error:', err.message);
    return [];
  }
});

// =====================================================================
// Application Lifecycle Hooks
// =====================================================================

// Once Electron finishes initializing, boot the backend server and open the POS window
app.whenReady().then(() => {
  startBackendServer();
  createWindow();

  // On macOS, recreate the window when clicking the Dock icon if no windows are open
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Clean up any spawned backend child process when all windows close, and quit on Windows/Linux
app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Ensure any spawned backend child process is terminated before the desktop app exits
app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
  }
});
