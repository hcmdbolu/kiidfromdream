const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
app.commandLine.appendSwitch('experimental-sqlite');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

let mainWindow = null;
let serverProcess = null;
const PORT = process.env.PORT || 3000;
const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';

// Ensure data directory in OS Roaming AppData to allow persistence across rebrands & updates
const appDataRoot = app.getPath('appData');
const appDataDir = path.join(appDataRoot, 'smart-sales', 'data');
if (!fs.existsSync(appDataDir)) {
  fs.mkdirSync(appDataDir, { recursive: true });
}
process.env.POS_DATA_DIR = appDataDir;

// Migrate legacy database from previous app/brand folders if smart-sales DB doesn't exist yet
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

// Copy initial seed template if database does not yet exist in AppData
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
 * Checks if the backend server is responding on http://localhost:PORT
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
 * Polls until backend is online or timeout expires
 */
async function waitForServer(port, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    const ready = await checkServerReady(port);
    if (ready) return true;
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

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

  waitForServer(PORT).then((ready) => {
    if (ready) {
      mainWindow.loadURL(appUrl);
    } else {
      // Fallback: try loading or load packaged dist/index.html
      const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
      if (fs.existsSync(distIndex)) {
        mainWindow.loadFile(distIndex);
      } else {
        mainWindow.loadURL(appUrl);
      }
    }
  });

  // Open external links in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC Handlers for Native Desktop Capabilities
ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('get-data-dir', () => appDataDir);

ipcMain.handle('open-data-folder', async () => {
  await shell.openPath(appDataDir);
  return true;
});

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

// Native Save Report / Document as PDF Soft Copy
ipcMain.handle('save-pdf', async (_event, options = {}) => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  try {
    const pdfBuffer = await mainWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: Boolean(options.landscape),
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });

    const defaultName = options.filename || `smartsales_report_${new Date().toISOString().slice(0, 10)}.pdf`;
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

ipcMain.handle('toggle-fullscreen', () => {
  if (!mainWindow) return false;
  const isFullScreen = mainWindow.isFullScreen();
  mainWindow.setFullScreen(!isFullScreen);
  return !isFullScreen;
});

// Native Save Dialog for Database Backup
ipcMain.handle('save-backup-file', async (event, { filename, content }) => {
  if (!mainWindow) return { success: false, error: 'No active application window' };
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save POS Database Backup',
      defaultPath: filename || `smartsales_pos_backup_${new Date().toISOString().slice(0, 10)}.json`,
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

// Native Open Dialog for Database Restore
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

// Select & persist External Off-Disk Backup Mirror folder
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

// Hardware Barcode Scanner & USB HID Detection (Optional Fallback)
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

// Native Audit Log IPC Handler (Desktop SQLite direct query fallback)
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

// App lifecycle
app.whenReady().then(() => {
  startBackendServer();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
  }
});
