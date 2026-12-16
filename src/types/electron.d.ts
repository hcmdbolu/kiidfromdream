/**
 * TypeScript declaration file for the Electron desktop preload bridge.
 * Describes native filesystem, printing, PDF export, backup, and HID barcode scanner APIs
 * exposed to the renderer process on window.electronAPI.
 */

/** Native desktop capabilities exposed to the web app by Electron's preload script. */
export interface ElectronAPI {
  getAppVersion: () => Promise<string>;
  getDataDir: () => Promise<string>;
  openDataFolder: () => Promise<boolean>;
  printReceipt: (options?: { silent?: boolean; deviceName?: string }) => Promise<boolean>;
  savePdf?: (options?: { filename?: string; landscape?: boolean }) => Promise<{ success?: boolean; filePath?: string; canceled?: boolean; error?: string }>;
  getPrinters: () => Promise<Array<{ name: string; displayName?: string; isDefault?: boolean }>>;
  toggleFullscreen: () => Promise<boolean>;
  saveBackupFile?: (data: { filename: string; content: string }) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>;
  openBackupFile?: () => Promise<{ success: boolean; filePath?: string; content?: string; canceled?: boolean; error?: string }>;
  getBackupMirrorDir?: () => Promise<string | null>;
  selectBackupMirrorDir?: () => Promise<{ success?: boolean; mirrorDir?: string; canceled?: boolean; error?: string }>;
  onHardwareBarcodeScan?: (callback: (data: { barcode: string; timestamp: number; source: string }) => void) => () => void;
  getConnectedScanners?: () => Promise<Array<{ name: string; vendorId?: number; productId?: number; isHid?: boolean }>>;
  isDesktop: boolean;
}

// Augment the global browser Window interface with the optional Electron desktop bridge
declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
