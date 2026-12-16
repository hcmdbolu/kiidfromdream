/**
 * SmartSales POS — Electron Preload Bridge (electron/preload.cjs)
 *
 * Runs in an isolated preload context before the web UI loads. Uses Electron's
 * `contextBridge` to safely expose a restricted `window.electronAPI` surface
 * to the React frontend so it can invoke native desktop features (printing,
 * PDF export, backup/restore dialogs, hardware scanners, and local data paths)
 * without exposing raw Node.js or Electron internals to the renderer.
 */
const { contextBridge, ipcRenderer } = require('electron');

// Expose a controlled set of IPC bridges on `window.electronAPI` for the POS UI
contextBridge.exposeInMainWorld('electronAPI', {
  // App metadata & local AppData folder utilities
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getDataDir: () => ipcRenderer.invoke('get-data-dir'),
  openDataFolder: () => ipcRenderer.invoke('open-data-folder'),

  // Receipt printing, A4 PDF report export, and system printer discovery
  printReceipt: (options) => ipcRenderer.invoke('print-receipt', options),
  savePdf: (options) => ipcRenderer.invoke('save-pdf', options),
  getPrinters: () => ipcRenderer.invoke('get-printers'),

  // Desktop window fullscreen toggle (kiosk-style POS mode)
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),

  // Native file/folder dialogs for database backup, restore, and off-disk mirroring
  saveBackupFile: (data) => ipcRenderer.invoke('save-backup-file', data),
  openBackupFile: () => ipcRenderer.invoke('open-backup-file'),
  getBackupMirrorDir: () => ipcRenderer.invoke('get-backup-mirror-dir'),
  selectBackupMirrorDir: () => ipcRenderer.invoke('select-backup-mirror-dir'),

  // Subscribes to push events from USB hardware barcode scanners; returns an unsubscribe cleanup function
  onHardwareBarcodeScan: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('hardware-barcode-scan', handler);
    return () => ipcRenderer.removeListener('hardware-barcode-scan', handler);
  },

  // Queries detected USB HID barcode scanners connected to the workstation
  getConnectedScanners: () => ipcRenderer.invoke('get-connected-scanners'),

  // Direct SQLite audit log fallback used by the desktop app when HTTP lookup is unavailable
  getAuditLogs: (options) => ipcRenderer.invoke('get-audit-logs', options),

  // Flag letting the frontend detect it is running inside the Electron desktop shell
  isDesktop: true,
});
