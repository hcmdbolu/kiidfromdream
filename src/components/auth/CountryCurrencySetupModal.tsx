/**
 * CountryCurrencySetupModal.tsx
 * First-time regional & currency setup wizard shown once to an Admin / Super Admin
 * on a brand-new SmartSales installation (zero products and zero sales).
 * Existing stores upgrading from earlier versions automatically default to Nigeria (NGN / ₦)
 * and are never interrupted by this modal.
 */
import React, { useState } from 'react';
import { Globe, CheckCircle2, Coins, AlertCircle } from 'lucide-react';
import { usePos } from '../../context/PosContext';
import {
  COUNTRY_PRESETS,
  CURRENCY_PRESETS,
  getCountryPreset,
  getCurrencyPreset,
  formatCurrency,
  setActiveCurrencyConfig,
} from '../../utils/currency';

interface CountryCurrencySetupModalProps {
  isOpen: boolean;
  onComplete: () => void;
}

export const CountryCurrencySetupModal: React.FC<CountryCurrencySetupModalProps> = ({
  isOpen,
  onComplete,
}) => {
  const { receiptSettings, updateReceiptSettings } = usePos();
  const [countryCode, setCountryCode] = useState<string>(receiptSettings.country_code || 'NG');
  const [currencyCode, setCurrencyCode] = useState<string>(receiptSettings.currency_code || 'NGN');
  const [businessName, setBusinessName] = useState<string>(receiptSettings.business_name || 'SMARTSALES LTD');
  const [isSaving, setIsSaving] = useState(false);

  if (!isOpen) return null;

  const selectedCountry = getCountryPreset(countryCode);
  const selectedCurrency = getCurrencyPreset(currencyCode);

  const handleCountryChange = (newCountryCode: string) => {
    setCountryCode(newCountryCode);
    const preset = getCountryPreset(newCountryCode);
    setCurrencyCode(preset.defaultCurrencyCode);
  };

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    const updatedFields = {
      business_name: businessName.trim() || receiptSettings.business_name || 'SMARTSALES LTD',
      country_code: selectedCountry.code,
      country_name: selectedCountry.name,
      currency_code: selectedCurrency.code,
      currency_symbol: selectedCurrency.symbol,
      currency_locale: selectedCurrency.locale,
      currency_decimals: selectedCurrency.decimals,
      setup_completed: true,
    };
    setActiveCurrencyConfig(updatedFields);
    await updateReceiptSettings(updatedFields);
    setIsSaving(false);
    onComplete();
  };

  // Preview formatted sample amount using the selected currency without mutating active config yet
  const previewSample = (() => {
    try {
      const formatted = (125000.5).toLocaleString(selectedCurrency.locale, {
        minimumFractionDigits: selectedCurrency.decimals > 0 ? 2 : 0,
        maximumFractionDigits: selectedCurrency.decimals,
      });
      return selectedCurrency.symbolPosition === 'suffix'
        ? `${formatted} ${selectedCurrency.symbol}`
        : `${selectedCurrency.symbol}${formatted}`;
    } catch {
      return `${selectedCurrency.symbol}125,000.50`;
    }
  })();

  return (
    <div className="fixed inset-0 z-[100] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
        <div className="bg-slate-900 text-white px-6 py-5 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center shrink-0">
            <Globe className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <h2 className="text-base font-bold tracking-tight">Initial Company, Country & Currency Setup</h2>
            <p className="text-xs text-slate-300 mt-0.5">
              Configure your operating country and display currency before starting operations.
            </p>
          </div>
        </div>

        <form onSubmit={handleConfirm} className="p-6 space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700">Company / Store Name</label>
            <input
              type="text"
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="e.g. SMARTSALES LTD"
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Operating Country</label>
              <select
                value={countryCode}
                onChange={(e) => handleCountryChange(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              >
                {COUNTRY_PRESETS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name} ({c.defaultCurrencyCode})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700">Business Currency</label>
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              >
                {CURRENCY_PRESETS.map((cur) => (
                  <option key={cur.code} value={cur.code}>
                    {cur.code} ({cur.symbol.trim()}) — {cur.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Coins className="w-4 h-4 text-emerald-700 shrink-0" />
              <div className="text-xs">
                <div className="font-bold text-emerald-950">Live Format Preview</div>
                <div className="text-[11px] text-emerald-800">
                  {selectedCountry.name} • {selectedCurrency.code} ({selectedCurrency.symbol.trim()})
                </div>
              </div>
            </div>
            <div className="text-base font-black font-mono text-emerald-900">{previewSample}</div>
          </div>

          <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-[11px] text-amber-900 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              You can update your country or currency later in <strong>Receipt &amp; Store Settings</strong>. Changing the display currency never silently converts historical transaction figures.
            </span>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isSaving ? 'Saving Setup...' : 'Confirm Country & Currency'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
