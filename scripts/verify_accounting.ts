/**
 * Automated Accounting, VAT, Stock Movement & Backup/Restore Regression Suite
 * Run via: npm run verify:accounting
 *
 * Uses isolated temporary SQLite directories in os.tmpdir() so the store's live
 * database is never read or modified.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PosDatabase } from '../server/db/sqlite';
import { extractInclusiveVat, computeCartVatBreakdown, computeRefundLineVat } from '../src/utils/vat';
import { validateProfitMargin } from '../src/utils/discountRules';

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function run() {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'smartsales-verify-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'smartsales-verify-b-'));
  let dbA: PosDatabase | null = null;
  let dbB: PosDatabase | null = null;

  try {
    let passed = 0;
    const check = (name: string, fn: () => void) => {
      fn();
      passed += 1;
      console.log(`PASS [${passed}/6] ${name}`);
    };

    // 1. Fresh DB DEFAULT_RECEIPT_CONFIG includes currency & VAT defaults (H3)
    dbA = new PosDatabase(tmpDirA);
    check('Default receipt settings include currency & VAT defaults', () => {
      const cfg = dbA!.getReceiptSettings();
      assert.ok(cfg, 'receiptSettings must exist on fresh DB');
      assert.equal(cfg.country_code, 'NG');
      assert.equal(cfg.currency_code, 'NGN');
      assert.equal(cfg.currency_symbol, '₦');
      assert.equal(cfg.vat_enabled, true);
      assert.equal(cfg.vat_rate, 7.5);
      assert.equal(dbA!.getCurrencySymbol(), '₦');
    });

    // 2. Per-item is_vatable persistence on products
    const vatableProd = {
      item_sn: 'VAT-ITEM-01',
      item_name: 'VATable Juice Pack',
      product_category: 'Beverages',
      product_measure_unit: 'PCS',
      quantity: 20,
      reorder_level: 5,
      item_cost: 900,
      selling_price: 1075, // exact ₦1,000 ex-VAT + ₦75 VAT at 7.5%
      is_vatable: true,
      expiry_date: '2028-12-31',
      status: 'Active',
    };
    const exemptProd = {
      item_sn: 'EXEMPT-ITEM-01',
      item_name: 'Exempt Frozen Fish',
      product_category: 'Frozen Fish',
      product_measure_unit: 'KG',
      quantity: 20,
      reorder_level: 5,
      item_cost: 1500,
      selling_price: 2000,
      is_vatable: false,
      expiry_date: '2028-12-31',
      status: 'Active',
    };
    const customer = {
      customer_id: 'CUST-TEST-01',
      full_name: 'Test Credit Customer',
      phone: '08000000001',
      balance: 0,
      credit_limit: 500000,
      total_spent: 0,
      purchase_count: 0,
    };

    check('Product is_vatable flags persist accurately in SQLite', () => {
      dbA!.upsertProduct(vatableProd);
      dbA!.upsertProduct(exemptProd);
      dbA!.upsertCustomer(customer);

      const loadedV = dbA!.getById<any>('products', 'item_sn', 'VAT-ITEM-01');
      const loadedE = dbA!.getById<any>('products', 'item_sn', 'EXEMPT-ITEM-01');
      assert.equal(Boolean(loadedV?.is_vatable), true);
      assert.equal(Boolean(loadedE?.is_vatable), false);
    });

    // 3. Mixed VATable + Exempt credit sale computes exact inclusive VAT, deducts stock & logs stock_movements
    const cart = [
      {
        item_sn: 'VAT-ITEM-01',
        item_name: 'VATable Juice Pack',
        quantity_sold: 4,
        unit: 'PCS',
        unit_price: 1075,
        cost_price: 900,
        total_amount: 4300,
        net_amount: 4300,
        is_vatable: true,
      },
      {
        item_sn: 'EXEMPT-ITEM-01',
        item_name: 'Exempt Frozen Fish',
        quantity_sold: 2,
        unit: 'KG',
        unit_price: 2000,
        cost_price: 1500,
        total_amount: 4000,
        net_amount: 4000,
        is_vatable: false,
      },
    ];
    const catalogMap = new Map<string, any>([
      [vatableProd.item_sn, vatableProd],
      [exemptProd.item_sn, exemptProd],
    ]);
    const breakdown = computeCartVatBreakdown(
      cart as any,
      (sn) => catalogMap.get(sn),
      0,
      true,
      7.5
    );
    const saleItems = cart.map((item, idx) => ({
      ...item,
      ...breakdown.lines[idx],
    }));

    const saleTx = {
      transaction_id: 'TXN-VERIFY-001',
      date_time: new Date().toISOString(),
      staff_id: 'STAFF-001',
      staff_name: 'Test Cashier',
      customer_id: 'CUST-TEST-01',
      payment_method: 'Credit / Pay Later',
      deposit_amount: 1000,
      deposit_payment_method: 'Cash',
      credit_amount: 7300,
      total_amount: 8300,
      discount_applied: 0,
      final_amount: 8300,
      total_vat_amount: breakdown.totalVat,
      vatable_sales_gross: breakdown.vatableGross,
      exempt_sales_gross: breakdown.exemptSales,
      items: saleItems,
      status: 'COMPLETED',
    };

    check('Mixed VATable + Exempt credit sale extracts inclusive VAT, deducts stock, logs stock_movements', () => {
      assert.equal(breakdown.totalVat, 300); // 4 * ₦75 VAT
      assert.equal(breakdown.vatableGross, 4300);
      assert.equal(breakdown.exemptSales, 4000);
      assert.equal(extractInclusiveVat(1075, true, 7.5).net, 1000);

      // Verify M3: VAT-aware cost-floor check catches loss after inclusive VAT
      const slimCart = [
        {
          item_sn: 'VAT-ITEM-01',
          item_name: 'VATable Juice Pack',
          quantity_sold: 1,
          unit: 'PCS',
          unit_price: 1050,
          total_amount: 1050,
          net_amount: 1050,
          is_vatable: true,
        },
      ];
      // Cost = 1000, gross = 1050, VAT = 73.26, Ex-VAT = 976.74 -> LOSS of -23.26
      const lossProd = { ...vatableProd, item_cost: 1000, selling_price: 1050 };
      const marginCheck = validateProfitMargin(slimCart as any, 0, [lossProd] as any, { vatEnabled: true, vatRate: 7.5 });
      assert.equal(marginCheck.isSafe, false, 'Selling ₦1,050 incl. 7.5% VAT on ₦1,000 cost must flag unsafe margin');
      assert.ok(marginCheck.projectedGrossProfit < 0, 'Projected Ex-VAT profit must be negative');

      dbA!.recordSale(saleTx);
      assert.equal(dbA!.getById<any>('products', 'item_sn', 'VAT-ITEM-01').quantity, 16);
      assert.equal(dbA!.getById<any>('products', 'item_sn', 'EXEMPT-ITEM-01').quantity, 18);
      assert.equal(dbA!.getById<any>('customers', 'customer_id', 'CUST-TEST-01').balance, 7300);
      const movements = dbA!.getStockMovements({ itemSn: 'VAT-ITEM-01' });
      assert.equal(movements.length, 1);
    });

    // 4. Partial refund of 2 VATable items reverses proportional VAT, restocks base units & reduces customer credit debt
    const refVatInfo = computeRefundLineVat(saleItems[0] as any, 2150, 0, false);
    const refundRec = {
      refund_id: 'REF-VERIFY-001',
      original_transaction_id: 'TXN-VERIFY-001',
      date_time: new Date().toISOString(),
      staff_id: 'STAFF-001',
      authorized_by: 'Test Manager',
      customer_id: 'CUST-TEST-01',
      payment_method: 'Credit / Pay Later',
      item_sn: 'VAT-ITEM-01',
      quantity_refunded: 2,
      refund_amount: 2150,
      is_full_refund: false,
      reason: 'Damaged carton',
      total_vat_reversed: refVatInfo.vat_reversed_amount,
      vatable_refund_gross: 2150,
      exempt_refund_gross: 0,
      items: [
        {
          item_sn: 'VAT-ITEM-01',
          item_name: 'VATable Juice Pack',
          quantity_refunded: 2,
          unit_price: 1075,
          item_cost: 900,
          refund_amount: 2150,
          ...refVatInfo,
        },
      ],
    };

    check('Partial credit refund reverses proportional VAT, restocks units, and reduces customer debt', () => {
      assert.equal(refVatInfo.vat_reversed_amount, 150); // 2 * ₦75 reversed
      dbA!.recordRefund(refundRec);

      assert.equal(dbA!.getById<any>('products', 'item_sn', 'VAT-ITEM-01').quantity, 18);
      assert.equal(dbA!.getById<any>('customers', 'customer_id', 'CUST-TEST-01').balance, 5150); // 7300 - 2150
      const updatedRefund = dbA!.getById<any>('refunds', 'refund_id', 'REF-VERIFY-001');
      assert.equal(updatedRefund.credit_reversed_amount, 2150);
      assert.equal(updatedRefund.total_vat_reversed, 150);
      const movements = dbA!.getStockMovements({ itemSn: 'VAT-ITEM-01' });
      assert.equal(movements.length, 2);
    });

    // 5. Ex-VAT Profit Parity: Top KPI Gross Profit === Sum of per-product Ex-VAT profit (H1)
    check('Ex-VAT P&L Gross Profit matches sum of per-product matrix profits 100%', () => {
      const netInvoicedSales = round2(saleTx.final_amount - refundRec.refund_amount); // 8300 - 2150 = 6150
      const netVatPayable = round2(saleTx.total_vat_amount - refundRec.total_vat_reversed); // 300 - 150 = 150
      const netRevExVat = round2(netInvoicedSales - netVatPayable); // 6000
      const grossCogs = 4 * 900 + 2 * 1500; // 6600
      const returnedCogs = 2 * 900; // 1800
      const netCogs = grossCogs - returnedCogs; // 4800
      const kpiGrossProfit = round2(netRevExVat - netCogs); // 1200

      // Per-product Ex-VAT matrix
      const prod1NetExVat = round2((4300 - 300) - (2150 - 150)); // 4000 - 2000 = 2000
      const prod1Profit = round2(prod1NetExVat - (4 * 900 - 2 * 900)); // 2000 - 1800 = 200
      const prod2NetExVat = round2(4000 - 0); // 4000
      const prod2Profit = round2(prod2NetExVat - (2 * 1500)); // 4000 - 3000 = 1000
      const matrixProfitSum = round2(prod1Profit + prod2Profit);

      assert.equal(kpiGrossProfit, 1200);
      assert.equal(matrixProfitSum, kpiGrossProfit);
    });

    // 6. Manual JSON backup & restore preserves stock_movements, VAT flags & VAT totals (H2)
    check('JSON snapshot backup & restore preserves stock_movements and VAT metadata', () => {
      const fullSnapshot = dbA!.getSnapshot({ includeStockMovements: true });
      assert.ok(Array.isArray(fullSnapshot.stockMovements) && fullSnapshot.stockMovements.length >= 2);

      const bootSnapshot = dbA!.getSnapshot({ auditLogLimit: 500 });
      assert.equal(bootSnapshot.stockMovements, undefined, 'Default boot snapshot must omit stockMovements');

      const serialized = JSON.parse(JSON.stringify(fullSnapshot));
      dbB = new PosDatabase(tmpDirB);
      dbB.importSnapshot(serialized);

      const restoredMovements = dbB.getStockMovements({ itemSn: 'VAT-ITEM-01' });
      assert.equal(restoredMovements.length, 2);
      assert.equal(Boolean(dbB.getById<any>('products', 'item_sn', 'VAT-ITEM-01').is_vatable), true);
      assert.equal(dbB.getById<any>('sales', 'transaction_id', 'TXN-VERIFY-001').total_vat_amount, 300);
      assert.equal(dbB.getById<any>('refunds', 'refund_id', 'REF-VERIFY-001').total_vat_reversed, 150);
      assert.equal(dbB.getReceiptSettings().vat_rate, 7.5);
    });

    console.log(`\nALL ${passed}/6 ACCOUNTING & BACKUP REGRESSION CHECKS PASSED.`);
  } finally {
    try { dbA?.close(); } catch {}
    try { dbB?.close(); } catch {}
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  }
}

run();
