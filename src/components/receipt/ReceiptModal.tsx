/**
 * ReceiptModal.tsx
 * Thermal receipt preview and printing modal for completed SmartSales POS transactions.
 * Supports configurable 58mm and 80mm thermal paper layouts, automatic Electron
 * thermal printer detection with browser print fallback, business branding/logo,
 * itemized line totals, discount authorizations, split payments, and credit/debt
 * purchase schedules with customer signature acknowledgment.
 */
import React from 'react';
import { SaleTransaction } from '../../types';
import { usePos } from '../../context/PosContext';
import { Printer, X, Receipt } from 'lucide-react';

import { getCurrencySymbol } from '../../utils/currency';
/** Props passed to ReceiptModal for displaying a specific sale receipt. */
interface ReceiptModalProps {
  transaction: SaleTransaction | null;
  onClose: () => void;
}

/**
 * Renders a print-ready thermal receipt overlay for a sale transaction,
 * automatically isolating `#printable-receipt` via scoped `@media print` CSS.
 */
export const ReceiptModal: React.FC<ReceiptModalProps> = ({ transaction, onClose }) => {
  // Pull directory lookups and store receipt formatting settings from POS context
  const { customers, employees, receiptSettings } = usePos();
  // Auto-detected native printer name (Electron only) and print-in-progress guard
  const [detectedPrinter, setDetectedPrinter] = React.useState<string | null>(null);
  const [isPrinting, setIsPrinting] = React.useState(false);
  const [copyMode, setCopyMode] = React.useState<'BOTH' | 'CUSTOMER' | 'MERCHANT'>('BOTH');

  // Query Electron for connected printers on mount and prefer recognized thermal POS models
  React.useEffect(() => {
    if (window.electronAPI?.getPrinters) {
      window.electronAPI.getPrinters().then(printers => {
        if (Array.isArray(printers) && printers.length > 0) {
          const thermalMatch = printers.find(p => 
            /pos|thermal|receipt|xp-|rp-|epson|zj-|58|80|munbyn/i.test(p.name) ||
            /pos|thermal|receipt|xp-|rp-|epson|zj-|58|80|munbyn/i.test(p.displayName || '')
          );
          const defaultPrinter = printers.find(p => p.isDefault);
          const chosen = thermalMatch?.name || defaultPrinter?.name || printers[0]?.name;
          if (chosen) setDetectedPrinter(chosen);
        }
      }).catch(() => {});
    }
  }, []);

  // Do not render if no transaction is selected
  if (!transaction) return null;

  // Resolve customer profile and cashier staff record for receipt header metadata
  const customer = customers.find(c => c.customer_id === transaction.customer_id);
  const cashier = employees.find(e => e.staff_id === transaction.staff_id);

  // Trigger native Electron receipt printing when available, falling back to browser window.print()
  const handlePrint = async () => {
    setIsPrinting(true);
    try {
      if (window.electronAPI?.printReceipt) {
        await window.electronAPI.printReceipt({
          deviceName: detectedPrinter || undefined,
          silent: false,
        });
      } else {
        window.print();
      }
    } catch (e) {
      console.warn('Native print error, falling back to window.print:', e);
      window.print();
    } finally {
      setIsPrinting(false);
    }
  };

  // Switch between compact 58mm and standard 80mm thermal paper styling
  const is58mm = receiptSettings.paper_width === '58mm';

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      {/* Scoped print stylesheet: hides app chrome and pins #printable-receipt to thermal paper width */}
      <style>{`
        @media print {
          @page {
            margin: 0;
            size: auto;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
          }
          body * {
            visibility: hidden !important;
          }
          #printable-receipt, #printable-receipt * {
            visibility: visible !important;
          }
          #printable-receipt {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: ${is58mm ? '54mm' : '72mm'} !important;
            max-width: 100% !important;
            margin: 0 !important;
            padding: 1px 2px !important;
            height: fit-content !important;
            max-height: max-content !important;
            border: none !important;
            box-shadow: none !important;
            overflow: visible !important;
            color: #000000 !important;
            font-family: 'Consolas', 'Courier New', ui-monospace, monospace !important;
            line-height: 1.12 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .receipt-copy-break {
            page-break-before: always !important;
            break-before: page !important;
            margin-top: 4px !important;
            padding-top: 4px !important;
            border-top: 1px dashed #000000 !important;
          }
        }
      `}</style>
      <div className={`bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200 transition-all ${
        is58mm ? 'max-w-[242px]' : 'max-w-[288px]'
      } w-full my-auto`}>
        
        {/* Action Header (Sleek & Compact) */}
        <div className="bg-slate-900 text-white px-3.5 py-2.5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center space-x-1.5 overflow-hidden">
            <Receipt className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="text-[11px] font-bold tracking-wide shrink-0">POS RECEIPT</span>
            <span className="text-[9px] font-mono text-slate-400 bg-slate-800 px-1.5 py-0.5 rounded shrink-0">
              {receiptSettings.paper_width || '80mm'}
            </span>
            {detectedPrinter && (
              <span className="text-[8px] font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-500/30 px-1 py-0.5 rounded truncate max-w-[80px]" title={`Auto-detected: ${detectedPrinter}`}>
                {detectedPrinter}
              </span>
            )}
          </div>
          <div className="flex items-center space-x-1.5">
            <button
              onClick={handlePrint}
              disabled={isPrinting}
              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-semibold flex items-center space-x-1 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-3 h-3" />
              <span>{isPrinting ? 'Printing...' : 'Print'}</span>
            </button>
            <button
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Copy Mode Selector: 2 Copies (Default), Customer Only, or Merchant Only */}
        <div className="bg-slate-100 border-b border-slate-200 px-2.5 py-1.5 flex items-center justify-between gap-1 text-[10px]">
          <button
            type="button"
            onClick={() => setCopyMode('BOTH')}
            className={`flex-1 py-1 px-1.5 rounded-md font-bold transition-colors cursor-pointer ${copyMode === 'BOTH' ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-200'}`}
          >
            2 Copies (Both)
          </button>
          <button
            type="button"
            onClick={() => setCopyMode('CUSTOMER')}
            className={`flex-1 py-1 px-1.5 rounded-md font-bold transition-colors cursor-pointer ${copyMode === 'CUSTOMER' ? 'bg-emerald-700 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-200'}`}
          >
            Customer
          </button>
          <button
            type="button"
            onClick={() => setCopyMode('MERCHANT')}
            className={`flex-1 py-1 px-1.5 rounded-md font-bold transition-colors cursor-pointer ${copyMode === 'MERCHANT' ? 'bg-indigo-700 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-200'}`}
          >
            Merchant
          </button>
        </div>

        {/* Printable Thermal Receipt Paper Container */}
        <div className="max-h-[82vh] overflow-y-auto p-2 bg-slate-100/60">
          <div 
            id="printable-receipt" 
            className={`bg-white font-mono text-slate-900 border border-slate-200 shadow-sm mx-auto transition-all ${
              is58mm 
                ? 'w-[212px] px-2 py-1.5 text-[9.5px] leading-tight space-y-1 receipt-58mm' 
                : 'w-[248px] px-2.5 py-1.5 text-[10px] leading-tight space-y-1 receipt-80mm'
            }`}
          >
            
            {(copyMode === 'BOTH' ? (['CUSTOMER COPY', 'MERCHANT COPY'] as const) : copyMode === 'CUSTOMER' ? (['CUSTOMER COPY'] as const) : (['MERCHANT COPY'] as const)).map((copyLabel, copyIndex) => (
              <div key={copyLabel} className={copyIndex > 0 ? 'receipt-copy-break mt-2 pt-1.5 border-t border-dashed border-slate-500 space-y-1' : 'space-y-1'}>
                {/* Official Receipt Copy Heading Banner */}
                <div className="text-center pb-0.5">
                  <span className="inline-block px-2 py-0.5 rounded bg-slate-900 text-white font-black text-[8.5px] tracking-widest uppercase">
                    {copyLabel}
                  </span>
                </div>

            {/* Business Header & Logo (Paper-Saving Compact Layout) */}
            <div className="text-center border-b border-dashed border-slate-400 pb-1 space-y-0.5">
              {receiptSettings.show_logo && receiptSettings.logo_base64 && (
                <div className="flex justify-center mb-0.5">
                  <img
                    src={receiptSettings.logo_base64}
                    alt={receiptSettings.business_name}
                    className="max-h-6 max-w-[100px] object-contain filter grayscale contrast-125"
                  />
                </div>
              )}
              <h2 className="text-[10.5px] font-black tracking-wide text-slate-950 uppercase leading-none">
                {receiptSettings.business_name || 'SMARTSALES LTD'}
              </h2>
              {(receiptSettings.address_line1 || receiptSettings.address_line2) && (
                <p className="text-[8px] text-slate-800 leading-tight">
                  {[receiptSettings.address_line1, receiptSettings.address_line2].filter(Boolean).join(', ')}
                </p>
              )}
              {(receiptSettings.phone_numbers || (receiptSettings.show_tax_details && receiptSettings.tax_or_cac_number)) && (
                <p className="text-[8px] text-slate-800 font-semibold leading-tight">
                  {receiptSettings.phone_numbers ? `Tel: ${receiptSettings.phone_numbers}` : ""}
                  {receiptSettings.phone_numbers && receiptSettings.show_tax_details && receiptSettings.tax_or_cac_number ? " • " : ""}
                  {receiptSettings.show_tax_details && receiptSettings.tax_or_cac_number ? receiptSettings.tax_or_cac_number : ""}
                </p>
              )}
            </div>

            {/* Meta Info (High contrast & tight vertical spacing) */}
            <div className="text-[9px] space-y-0.2 border-b border-dashed border-slate-400 pb-1">
              <div className="flex justify-between">
                <span className="text-slate-500">Txn ID:</span>
                <span className="font-bold text-slate-950 font-mono">{transaction.transaction_id}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Date:</span>
                <span className="text-slate-800">{transaction.date_time}</span>
              </div>
              {receiptSettings.show_cashier_name && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Cashier:</span>
                  <span className="text-slate-800">{cashier ? `${cashier.staff_name} (${cashier.staff_id})` : transaction.staff_id}</span>
                </div>
              )}
              <div className="flex justify-between gap-1">
                <span className="text-slate-700 shrink-0">Customer:</span>
                <span className="font-bold text-slate-950 truncate text-right">
                  {customer ? `${customer.full_name} (${customer.customer_id})` : 'Walk-in'}
                </span>
              </div>
            </div>

            {/* Items Table */}
            <div className="border-b border-dashed border-slate-400 pb-1.5">
              <div className="flex justify-between font-bold text-[8.5px] text-slate-800 pb-0.5 border-b border-slate-300 uppercase tracking-wider">
                <span className="w-[52%]">ITEM</span>
                <span className="w-[20%] text-center">QTY</span>
                <span className="w-[28%] text-right">TOTAL</span>
              </div>

              {/* Line items list (supports multi-item carts and legacy single-item records) */}
              <div className="pt-1 space-y-0.5">
                {transaction.items && transaction.items.length > 0 ? (
                  transaction.items.map((item, idx) => (
                    <div key={idx}>
                      <div className="flex justify-between items-baseline font-semibold text-[9.5px] leading-tight">
                        <span className="w-[50%] truncate font-bold text-slate-950">{item.item_name}</span>
                        <span className="w-[22%] text-center font-semibold text-slate-900 whitespace-nowrap">
                          {item.quantity_sold}{item.unit}
                        </span>
                        <span className="w-[28%] text-right font-black font-mono text-slate-950">
                          {getCurrencySymbol()}{(item.net_amount !== undefined ? item.net_amount : Math.max(0, item.total_amount - (Number(item.discount_amount) || 0))).toLocaleString()}
                        </span>
                      </div>
                      {(Number(item.discount_amount) || 0) > 0 && (
                        <div className="text-[8px] text-slate-800 pl-0.5 flex items-center justify-between leading-none">
                          <span>@{getCurrencySymbol()}{item.unit_price.toLocaleString()}/{item.unit}</span>
                          <span className="font-bold text-emerald-800">
                            Disc: -{getCurrencySymbol()}{(Number(item.discount_amount) || 0).toLocaleString()}
                          </span>
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="flex justify-between font-medium text-[10px]">
                    <span className="font-bold text-slate-950">{transaction.item_name}</span>
                    <span className="text-slate-700">{transaction.quantity_sold} KG</span>
                    <span className="font-black font-mono text-slate-950">{getCurrencySymbol()}{transaction.total_amount.toLocaleString()}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Totals & Discounts */}
            <div className="space-y-0.5 text-[9.5px] border-b border-dashed border-slate-400 pb-1.5">
              <div className="flex justify-between text-slate-700">
                <span>Subtotal:</span>
                <span className="font-bold font-mono text-slate-900">{getCurrencySymbol()}{transaction.total_amount.toLocaleString()}</span>
              </div>

              {transaction.discount_applied > 0 && (
                <div className="flex justify-between text-emerald-700 font-bold">
                  <span>Discount ({transaction.discount_reason || 'Approved'}):</span>
                  <span className="font-mono">-{getCurrencySymbol()}{transaction.discount_applied.toLocaleString()}</span>
                </div>
              )}

              {/* Credit/Pay-Later breakdown vs standard paid total */}
              {transaction.payment_method === 'Credit / Pay Later' ? (
                <div className="space-y-1.5 pt-1 border-t border-slate-300">
                  <div className="flex justify-between text-[11px] font-bold text-slate-800">
                    <span>INVOICE TOTAL:</span>
                    <span className="font-mono">{getCurrencySymbol()}{transaction.final_amount.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-[11px] font-bold text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                    <span>DEPOSIT PAID TODAY:</span>
                    <span className="font-mono font-black">{getCurrencySymbol()}{(transaction.deposit_amount || 0).toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-[12px] font-black text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-300">
                    <span>DEBT INCURRED TODAY:</span>
                    <span className="font-mono">{getCurrencySymbol()}{(transaction.credit_amount ?? Math.max(0, transaction.final_amount - (transaction.deposit_amount || 0))).toLocaleString()}</span>
                  </div>
                </div>
              ) : (
                <div className="flex justify-between text-[11px] font-black text-slate-950 pt-0.5 border-t border-slate-400">
                  <span>TOTAL PAID:</span>
                  <span className="font-mono">{getCurrencySymbol()}{transaction.final_amount.toLocaleString()}</span>
                </div>
              )}

              {(Number(transaction.total_vat_amount) || 0) > 0 && (
                <div className="flex justify-between text-[8.5px] font-semibold text-slate-800 font-mono">
                  <span>Incl. VAT{transaction.vat_rate_applied ? ` (${transaction.vat_rate_applied}%)` : ''}:</span>
                  <span>{getCurrencySymbol()}{Number(transaction.total_vat_amount).toLocaleString()}</span>
                </div>
              )}

              {/* Payment Method / Split Details (Credit terms, Split channels, or Single payment channel) */}
              {transaction.payment_method === 'Credit / Pay Later' ? (
                <div className="bg-indigo-50/70 p-2 rounded border border-indigo-200 text-[9px] space-y-1 my-1">
                  <div className="font-bold text-indigo-950 flex justify-between uppercase">
                    <span>TERMS:</span>
                    <span className="text-indigo-800 font-black">CREDIT / DEBT SALE</span>
                  </div>
                  {(transaction.deposit_amount || 0) > 0 ? (
                    <div className="pt-0.5 space-y-0.5 border-t border-indigo-200/60 text-slate-700">
                      <div className="flex justify-between font-semibold">
                        <span>Deposit Channel:</span>
                        <span className="font-bold text-slate-900">{transaction.deposit_payment_method || 'Cash'}</span>
                      </div>
                      {transaction.pos_terminal_name && (
                        <div className="flex justify-between text-purple-900 font-mono">
                          <span>POS Device:</span>
                          <span className="font-bold">{transaction.pos_terminal_name}</span>
                        </div>
                      )}
                      {transaction.bank_name && !transaction.pos_terminal_name && (
                        <div className="flex justify-between text-blue-900 font-mono">
                          <span>Bank Account:</span>
                          <span className="font-bold">{transaction.bank_name} ({transaction.bank_account_number})</span>
                        </div>
                      )}
                      {transaction.payment_reference && transaction.payment_reference !== 'CASH-DRAWER' && (
                        <div className="flex justify-between text-slate-600 font-mono">
                          <span>Deposit Ref / Slip:</span>
                          <span>{transaction.payment_reference}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-slate-500 font-semibold italic text-[8.5px]">Zero Down Payment (100% Credit Purchase)</div>
                  )}

                  <div className="pt-1 border-t border-indigo-200/60 space-y-0.5 text-slate-700">
                    <div className="flex justify-between font-semibold">
                      <span>Settlement Due Date:</span>
                      <span className="font-bold text-indigo-950 font-mono">{transaction.payment_due_date || 'Within 14 Days'}</span>
                    </div>
                    {customer && (
                      <>
                        <div className="flex justify-between text-slate-600">
                          <span>Previous Debt:</span>
                          <span className="font-mono">{getCurrencySymbol()}{Math.max(0, (Number(customer.balance) || 0) - (Number(transaction.credit_amount) || Math.max(0, transaction.final_amount - (transaction.deposit_amount || 0)))).toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between font-black text-rose-700 border-t border-indigo-200 pt-0.5">
                          <span>Total Balance Owed:</span>
                          <span className="font-mono">{getCurrencySymbol()}{(Number(customer.balance) || 0).toLocaleString()}</span>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="pt-2 text-[8px] text-slate-500 italic text-center">
                    I acknowledge receipt of the above items and agree to settle the outstanding debt of {getCurrencySymbol()}{(transaction.credit_amount ?? Math.max(0, transaction.final_amount - (transaction.deposit_amount || 0))).toLocaleString()} on or before {transaction.payment_due_date || 'due date'}.
                    <div className="border-b border-dashed border-slate-500 mt-2.5 mx-4 mb-0.5"></div>
                    <div className="font-sans font-semibold text-slate-600">Customer Authorized Signature</div>
                  </div>
                </div>
              ) : transaction.payment_splits && transaction.payment_splits.length > 0 ? (
                <div className="bg-slate-50 p-1.5 rounded border border-slate-200 text-[9px] space-y-0.5 my-1">
                  <div className="font-bold text-slate-800 flex justify-between">
                    <span>MODE:</span>
                    <span className="text-emerald-800 font-black">SPLIT PAYMENT</span>
                  </div>
                  <div className="pt-0.5 space-y-0.5 border-t border-slate-200">
                    {transaction.payment_splits.map((s, idx) => (
                      <div key={idx} className="space-y-0.2 border-b border-slate-200/50 pb-0.5 last:border-0 last:pb-0">
                        <div className="flex justify-between text-slate-700">
                          <span>• {s.method}{s.reference ? ` [${s.reference}]` : ''}</span>
                          <span className="font-bold font-mono">{getCurrencySymbol()}{s.amount.toLocaleString()}</span>
                        </div>
                        {(s.pos_terminal_name || s.bank_name) && (
                          <div className="text-[8px] text-slate-500 pl-2">
                            ↳ {s.pos_terminal_name || `${s.bank_name} (${s.bank_account_number})`}
                          </div>
                        )}
                      </div>
                    ))}
                    {transaction.change_due && transaction.change_due > 0 ? (
                      <div className="flex justify-between text-emerald-800 font-bold pt-0.5 border-t border-slate-200">
                        <span>Change Given:</span>
                        <span className="font-mono">{getCurrencySymbol()}{transaction.change_due.toLocaleString()}</span>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="space-y-0.5 pt-0.5 text-[9px]">
                  <div className="flex justify-between text-slate-600">
                    <span>Payment Method:</span>
                    <span className="font-bold uppercase text-slate-800">{transaction.payment_method}</span>
                  </div>
                  {transaction.pos_terminal_name && (
                    <div className="flex justify-between text-purple-900 bg-purple-50 px-1 py-0.5 rounded font-mono">
                      <span>POS Terminal:</span>
                      <span className="font-bold">{transaction.pos_terminal_name}</span>
                    </div>
                  )}
                  {transaction.bank_name && !transaction.pos_terminal_name && (
                    <div className="flex justify-between text-blue-900 bg-blue-50 px-1 py-0.5 rounded font-mono">
                      <span>Bank Account:</span>
                      <span className="font-bold">{transaction.bank_name} ({transaction.bank_account_number})</span>
                    </div>
                  )}
                  {transaction.payment_reference && transaction.payment_reference !== 'CASH-DRAWER' && (
                    <div className="flex justify-between text-slate-600 font-mono">
                      <span>Slip ID:</span>
                      <span>{transaction.payment_reference}</span>
                    </div>
                  )}
                  {transaction.change_due && transaction.change_due > 0 ? (
                    <div className="flex justify-between text-emerald-800 font-bold">
                      <span>Change Given:</span>
                      <span className="font-mono">{getCurrencySymbol()}{transaction.change_due.toLocaleString()}</span>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* Customer & Discount Note */}
            {customer && transaction.discount_applied > 0 && (
              <div className="bg-slate-50 p-1.5 rounded border border-slate-200 text-[8.5px] space-y-0.2">
                <div className="flex justify-between text-slate-700">
                  <span>Authorized Discount:</span>
                  <span className="font-semibold text-emerald-800">{transaction.discount_authorized_by || 'Manager Approved'}</span>
                </div>
              </div>
            )}

            {/* Barcode & Footer Messages */}
            <div className="text-center pt-0.5 space-y-0.5">
              {receiptSettings.show_barcode && (
                <div className="space-y-0.5">
                  <div className="flex justify-center items-center h-2.5 space-x-0.5 px-3">
                    <div className="w-1 h-full bg-slate-900" />
                    <div className="w-0.5 h-full bg-slate-900" />
                    <div className="w-1.5 h-full bg-slate-900" />
                    <div className="w-0.5 h-full bg-slate-900" />
                    <div className="w-2 h-full bg-slate-900" />
                    <div className="w-0.5 h-full bg-slate-900" />
                    <div className="w-1 h-full bg-slate-900" />
                    <div className="w-1.5 h-full bg-slate-900" />
                    <div className="w-0.5 h-full bg-slate-900" />
                    <div className="w-1 h-full bg-slate-900" />
                    <div className="w-2 h-full bg-slate-900" />
                    <div className="w-0.5 h-full bg-slate-900" />
                    <div className="w-1.5 h-full bg-slate-900" />
                  </div>
                  <p className="text-[8px] tracking-widest text-slate-500 font-mono">
                    *{transaction.transaction_id}*
                  </p>
                </div>
              )}

              {receiptSettings.footer_thank_you && (
                <p className="text-[9px] font-bold text-slate-950">
                  {receiptSettings.footer_thank_you}
                </p>
              )}
              {receiptSettings.footer_policy_notice && (
                <p className="text-[8px] text-slate-700 leading-tight">
                  {receiptSettings.footer_policy_notice}
                </p>
              )}
              {receiptSettings.custom_notes && (
                <p className="text-[8px] text-slate-400 italic">
                  {receiptSettings.custom_notes}
                </p>
              )}
            </div>


              </div>
            ))}
          </div>
        </div>

        {/* Footer Action */}
        <div className="p-2.5 bg-slate-100 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="w-full py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold cursor-pointer transition-colors shadow-xs"
          >
            Done
          </button>
        </div>

      </div>
    </div>
  );
};
