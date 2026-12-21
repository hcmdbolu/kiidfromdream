/**
 * CartItemRow.tsx
 * Memoized POS cart line-item row displaying item metadata, loose vs. bulk pack badges,
 * live unit profit margin, line subtotal, quantity stepper/decimal input, and scale trigger.
 */
import React, { memo, useState } from 'react';
import { CartItem, Product } from '../../types';
import { Minus, Plus, Scale, Tag, X } from 'lucide-react';

import { getCurrencySymbol } from '../../utils/currency';
/** Props passed from PosTerminal to render and control an individual cart line item. */
export interface CartItemRowProps {
  item: CartItem;
  product?: Product;
  canApplyLineDiscount?: boolean;
  onUpdateQuantity: (item_sn: string, quantity: number, sellUnit?: 'BASE' | 'BULK') => void;
  onApplyLineDiscount?: (itemKey: string, discountType: 'fixed' | 'percent', discountValue: number) => { success: boolean; error?: string };
  onClearLineDiscount?: (itemKey: string) => void;
  onRemove: (item_sn: string, sellUnit?: 'BASE' | 'BULK') => void;
  onOpenWeigh: (product: Product, currentQty: number) => void;
}

/**
 * Renders a single product row inside the active POS cart with quantity adjustment,
 * manual per-product discount control, live gross margin visibility, and scale-weighing modal trigger.
 */
export const CartItemRow: React.FC<CartItemRowProps> = memo(({
  item,
  product,
  canApplyLineDiscount = true,
  onUpdateQuantity,
  onApplyLineDiscount,
  onClearLineDiscount,
  onRemove,
  onOpenWeigh,
}) => {
  const [showDiscountEditor, setShowDiscountEditor] = useState(false);
  const [discType, setDiscType] = useState<'fixed' | 'percent'>(item.discount_type || 'fixed');
  const [discInput, setDiscInput] = useState<string>(item.discount_value ? String(item.discount_value) : '');
  const [discErr, setDiscErr] = useState<string | null>(null);

  const itemKey = item.cart_item_id || `${item.item_sn}_${item.sell_unit || 'BASE'}`;
  const lineDiscount = Number(item.discount_amount) || 0;
  const lineNetTotal = item.net_amount !== undefined ? Number(item.net_amount) : Math.max(0, item.total_amount - lineDiscount);

  // Determine whether this line is sold as a bulk pack and resolve its matching acquisition cost
  const isBulk = item.sell_unit === 'BULK';
  const costPrice = isBulk
    ? (product?.bulk_item_cost ?? (product?.item_cost ? product.item_cost * (item.conversion_factor || 1) : item.cost_price ?? (item.unit_price * 0.6)))
    : (product?.item_cost ?? item.cost_price ?? (item.unit_price * 0.6));

  // Compute real-time line gross profit and profit margin percentage for cashier visibility (after any line discount)
  const lineProfit = Math.round(lineNetTotal - (costPrice * item.quantity_sold));
  const marginPct = lineNetTotal > 0
    ? Math.round((lineProfit / lineNetTotal) * 1000) / 10
    : 0;

  const handleSaveLineDiscount = () => {
    if (!onApplyLineDiscount) return;
    const val = parseFloat(discInput);
    if (isNaN(val) || val < 0) {
      setDiscErr('Enter a valid amount ≥ 0');
      return;
    }
    const res = onApplyLineDiscount(itemKey, discType, val);
    if (!res.success) {
      setDiscErr(res.error || 'Could not apply discount');
      return;
    }
    setDiscErr(null);
    setShowDiscountEditor(false);
  };

  return (
    <div className="py-2.5 border-b border-slate-100 text-xs hover:bg-slate-50/70 rounded-lg px-1.5 transition-colors">
      {/* Row 1: Item Name, Price & Subtotal */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0 pr-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-slate-900 truncate" title={item.item_name}>
              {item.item_name}
            </span>
            {isBulk ? (
              <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 border border-purple-200" title={`Bulk pack: 1 ${item.unit} = ${item.conversion_factor || 1} loose units`}>
                📦 {item.unit} (x{item.conversion_factor || 1})
              </span>
            ) : product?.has_bulk_unit ? (
              <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 border border-slate-200">
                Loose {item.unit}
              </span>
            ) : null}
          </div>
          <div className="flex items-center space-x-1.5 mt-0.5 flex-wrap">
            <span className="text-slate-400 text-[11px] font-mono">
              {item.item_sn} • {getCurrencySymbol()}{item.unit_price.toLocaleString()}/{item.unit}
            </span>
            <span className={`text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded border ${
              marginPct >= 20 
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                : marginPct >= 5 
                ? 'bg-amber-50 text-amber-700 border-amber-200' 
                : 'bg-rose-50 text-rose-700 border-rose-200'
            }`} title={`Line Cost: ${getCurrencySymbol()}${Math.round(costPrice * item.quantity_sold).toLocaleString()} | Profit: ${getCurrencySymbol()}${lineProfit.toLocaleString()}`}>
              {marginPct}% margin
            </span>
          </div>
        </div>

        {/* Line Subtotal, Discount Badge & Remove Action */}
        <div className="text-right shrink-0">
          {lineDiscount > 0 ? (
            <>
              <div className="text-[10px] text-slate-400 line-through font-mono">
                {getCurrencySymbol()}{item.total_amount.toLocaleString()}
              </div>
              <div className="font-bold text-emerald-700 font-mono">
                {getCurrencySymbol()}{lineNetTotal.toLocaleString()}
              </div>
              <div className="text-[9.5px] font-semibold text-emerald-600 font-mono">
                -{getCurrencySymbol()}{lineDiscount.toLocaleString()}{item.discount_type === 'percent' && item.discount_value ? ` (${item.discount_value}%)` : ''}
              </div>
            </>
          ) : (
            <div className="font-bold text-slate-900 font-mono">
              {getCurrencySymbol()}{item.total_amount.toLocaleString()}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 mt-0.5">
            {canApplyLineDiscount && onApplyLineDiscount && (
              <button
                type="button"
                onClick={() => {
                  setDiscType(item.discount_type || 'fixed');
                  setDiscInput(item.discount_value ? String(item.discount_value) : '');
                  setDiscErr(null);
                  setShowDiscountEditor(v => !v);
                }}
                className={`text-[10px] font-semibold flex items-center gap-0.5 hover:underline cursor-pointer ${lineDiscount > 0 ? 'text-emerald-700' : 'text-indigo-600 hover:text-indigo-800'}`}
                title="Apply manual discount to this product line only"
              >
                <Tag className="w-2.5 h-2.5" />
                <span>{lineDiscount > 0 ? 'Edit Disc' : 'Discount'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onRemove(item.item_sn, item.sell_unit)}
              className="text-[10px] text-rose-500 hover:text-rose-700 font-medium hover:underline transition-colors cursor-pointer"
            >
              Remove
            </button>
          </div>
        </div>
      </div>

      {/* Inline Manual Per-Product Discount Editor */}
      {showDiscountEditor && onApplyLineDiscount && (
        <div className="mt-2 p-2 bg-indigo-50/70 border border-indigo-200 rounded-lg space-y-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1 bg-white border border-indigo-200 rounded p-0.5">
              <button
                type="button"
                onClick={() => setDiscType('fixed')}
                className={`px-2 py-0.5 rounded text-[10px] font-bold transition-colors ${discType === 'fixed' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                {getCurrencySymbol()} Fixed
              </button>
              <button
                type="button"
                onClick={() => setDiscType('percent')}
                className={`px-2 py-0.5 rounded text-[10px] font-bold transition-colors ${discType === 'percent' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                % Percent
              </button>
            </div>
            <input
              type="number"
              min="0"
              max={discType === 'percent' ? 100 : item.total_amount}
              step={discType === 'percent' ? '0.5' : '50'}
              value={discInput}
              onChange={(e) => setDiscInput(e.target.value)}
              placeholder={discType === 'percent' ? 'e.g. 5' : 'e.g. 500'}
              className="w-24 px-2 py-1 bg-white border border-indigo-300 rounded text-right font-mono font-bold text-xs text-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
            <button
              type="button"
              onClick={handleSaveLineDiscount}
              className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded font-bold text-[10px]"
            >
              Apply
            </button>
            {lineDiscount > 0 && onClearLineDiscount && (
              <button
                type="button"
                onClick={() => {
                  onClearLineDiscount(itemKey);
                  setShowDiscountEditor(false);
                }}
                className="px-1.5 py-1 bg-rose-100 hover:bg-rose-200 text-rose-700 rounded font-bold text-[10px]"
                title="Remove line discount"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowDiscountEditor(false)}
              className="p-0.5 text-slate-400 hover:text-slate-600"
              title="Close"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {discErr && <p className="text-[10px] text-rose-600 font-semibold">{discErr}</p>}
        </div>
      )}

      {/* Row 2: Weight & Stepper Controls (Responsive 2-tier, never clipped) */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex items-center space-x-1.5 bg-slate-100 border border-slate-200 p-1 rounded-lg shrink-0">
          {/* Decrement Button */}
          <button
            type="button"
            onClick={() => {
              const step = item.quantity_sold <= 2 ? 0.1 : 1;
              onUpdateQuantity(item.item_sn, Math.max(0, Math.round((item.quantity_sold - step) * 10) / 10), item.sell_unit);
            }}
            className="w-6 h-6 rounded bg-white text-slate-700 shadow-xs flex items-center justify-center hover:bg-slate-200 active:scale-95 transition-all"
            title="Decrease weight/qty"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>

          {/* Direct Decimal Weight / Quantity Input */}
          <div className="relative">
            <input
              type="number"
              step="0.05"
              min="0.05"
              max={item.maxAvailable}
              value={item.quantity_sold}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                if (!isNaN(val) && val > 0) {
                  onUpdateQuantity(item.item_sn, val, item.sell_unit);
                }
              }}
              className="w-16 text-center font-bold font-mono text-slate-900 bg-white border border-slate-300 rounded px-1 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
              title="Directly enter weight or quantity (e.g. 1.2 or 1.5)"
            />
          </div>

          {/* Increment Button (+) Always visible and clickable */}
          <button
            type="button"
            onClick={() => {
              const step = item.quantity_sold < 2 ? 0.1 : 1;
              onUpdateQuantity(item.item_sn, Math.round((item.quantity_sold + step) * 10) / 10, item.sell_unit);
            }}
            disabled={item.quantity_sold >= item.maxAvailable}
            className="w-6 h-6 rounded bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white shadow-xs flex items-center justify-center disabled:opacity-50 disabled:bg-slate-300 transition-all"
            title="Increase weight/qty"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          {/* Scale Weight Measurement Tool (only for loose base units) */}
          {product && !isBulk && (
            <button
              type="button"
              onClick={() => onOpenWeigh(product, item.quantity_sold)}
              className="px-2 py-0.5 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 rounded font-medium flex items-center space-x-1 transition-colors text-[11px]"
              title="Open scale weight measurement dialog"
            >
              <Scale className="w-3.5 h-3.5 text-emerald-700" />
              <span className="hidden sm:inline">Scale</span>
            </button>
          )}
        </div>

        {/* Max Stock Available Indicator */}
        <span className="text-[10px] text-slate-500 font-medium truncate">
          Max: {item.maxAvailable} {item.unit}
        </span>
      </div>
    </div>
  );
}, (prev, next) => {
  // Custom shallow comparator: re-render only when this line's quantities, amounts, discounts, or backing stock change
  return (
    prev.item.item_sn === next.item.item_sn &&
    prev.item.sell_unit === next.item.sell_unit &&
    prev.item.quantity_sold === next.item.quantity_sold &&
    prev.item.total_amount === next.item.total_amount &&
    prev.item.discount_amount === next.item.discount_amount &&
    prev.item.net_amount === next.item.net_amount &&
    prev.item.maxAvailable === next.item.maxAvailable &&
    prev.canApplyLineDiscount === next.canApplyLineDiscount &&
    prev.product?.quantity === next.product?.quantity
  );
});

CartItemRow.displayName = 'CartItemRow';
