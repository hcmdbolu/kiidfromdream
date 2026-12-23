/**
 * Document printing and PDF export helpers for SmartSales POS.
 * Coordinates temporary <body> CSS classes with @media print isolation rules in index.css
 * to print clean multi-page reports or generate PDF files via Electron's printToPDF bridge.
 */

// Body classes corresponding to printable report containers defined in src/index.css
const ALL_PRINT_BODY_CLASSES = [
  'printing-report',
  'printing-profitability-matrix',
  'printing-customers-directory',
  'printing-statement-of-account',
  'printing-repayment-slip',
  'printing-suppliers-directory',
  'printing-grn-document',
  'printing-inventory-stock',
  'printing-inventory-expired',
  'printing-product-stock-account',
  'printing-discount-refund-return',
  'printing-vat-report',
];

// Remove any stale print mode classes from document.body before activating a new print target
function clearPrintClasses() {
  ALL_PRINT_BODY_CLASSES.forEach((cls) => document.body.classList.remove(cls));
}

/**
 * Triggers native browser/OS print dialog with clean multi-page @media print isolation.
 */
export function triggerPrintSection(bodyClass: string): void {
  clearPrintClasses();
  document.body.classList.add(bodyClass);
  setTimeout(() => {
    window.print();
    setTimeout(() => {
      document.body.classList.remove(bodyClass);
    }, 600);
  }, 80);
}

/**
 * Generates and downloads a soft-copy PDF file via Electron's printToPDF (or browser Print/Save as PDF fallback).
 */
export async function triggerDownloadPdf(
  bodyClass: string,
  filename: string,
  landscape: boolean = false
): Promise<void> {
  clearPrintClasses();
  document.body.classList.add(bodyClass);
  try {
    await new Promise((r) => setTimeout(r, 120));
    if (window.electronAPI?.savePdf) {
      const res = await window.electronAPI.savePdf({ filename, landscape });
      if (res?.error) {
        alert(`Failed to save PDF: ${res.error}`);
      }
    } else {
      window.print();
    }
  } finally {
    setTimeout(() => {
      document.body.classList.remove(bodyClass);
    }, 400);
  }
}
