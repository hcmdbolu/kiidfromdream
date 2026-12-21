/**
 * currency.ts
 * Global country and currency configuration, symbol lookup, and money formatting
 * utilities for SmartSales POS.
 *
 * Defaults safely to Nigeria (NGN / ₦) so existing Nigerian installations upgrade
 * with zero disruption, while allowing businesses worldwide to select their country
 * and currency during initial setup or in Store Settings.
 *
 * IMPORTANT: Changing the active currency updates display formatting ONLY and
 * never silently converts or mutates historical transaction amounts in SQLite.
 */

export interface CurrencyPreset {
  code: string;
  symbol: string;
  name: string;
  locale: string;
  decimals: number;
  symbolPosition: 'prefix' | 'suffix';
}

export interface CountryPreset {
  code: string;
  name: string;
  defaultCurrencyCode: string;
}

export interface ActiveCurrencyConfig {
  country_code: string;
  country_name: string;
  currency_code: string;
  currency_symbol: string;
  currency_locale: string;
  currency_decimals: number;
  symbol_position: 'prefix' | 'suffix';
}

export const CURRENCY_PRESETS: CurrencyPreset[] = [
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', locale: 'en-NG', decimals: 2, symbolPosition: 'prefix' },
  { code: 'USD', symbol: '$', name: 'US Dollar', locale: 'en-US', decimals: 2, symbolPosition: 'prefix' },
  { code: 'GBP', symbol: '£', name: 'British Pound', locale: 'en-GB', decimals: 2, symbolPosition: 'prefix' },
  { code: 'EUR', symbol: '€', name: 'Euro', locale: 'en-IE', decimals: 2, symbolPosition: 'prefix' },
  { code: 'GHS', symbol: '₵', name: 'Ghanaian Cedi', locale: 'en-GH', decimals: 2, symbolPosition: 'prefix' },
  { code: 'KES', symbol: 'KSh', name: 'Kenyan Shilling', locale: 'en-KE', decimals: 2, symbolPosition: 'prefix' },
  { code: 'ZAR', symbol: 'R', name: 'South African Rand', locale: 'en-ZA', decimals: 2, symbolPosition: 'prefix' },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', locale: 'en-CA', decimals: 2, symbolPosition: 'prefix' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', locale: 'en-AU', decimals: 2, symbolPosition: 'prefix' },
  { code: 'AED', symbol: 'AED ', name: 'UAE Dirham', locale: 'en-AE', decimals: 2, symbolPosition: 'prefix' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee', locale: 'en-IN', decimals: 2, symbolPosition: 'prefix' },
  { code: 'XOF', symbol: 'CFA ', name: 'West African CFA Franc', locale: 'fr-SN', decimals: 0, symbolPosition: 'prefix' },
  { code: 'XAF', symbol: 'FCFA ', name: 'Central African CFA Franc', locale: 'fr-CM', decimals: 0, symbolPosition: 'prefix' },
  { code: 'TZS', symbol: 'TSh', name: 'Tanzanian Shilling', locale: 'en-TZ', decimals: 0, symbolPosition: 'prefix' },
  { code: 'UGX', symbol: 'USh', name: 'Ugandan Shilling', locale: 'en-UG', decimals: 0, symbolPosition: 'prefix' },
  { code: 'RWF', symbol: 'RF', name: 'Rwandan Franc', locale: 'en-RW', decimals: 0, symbolPosition: 'prefix' },
  { code: 'EGP', symbol: 'E£', name: 'Egyptian Pound', locale: 'en-EG', decimals: 2, symbolPosition: 'prefix' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan', locale: 'zh-CN', decimals: 2, symbolPosition: 'prefix' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen', locale: 'ja-JP', decimals: 0, symbolPosition: 'prefix' },
  { code: 'BRL', symbol: 'R$', name: 'Brazilian Real', locale: 'pt-BR', decimals: 2, symbolPosition: 'prefix' },
  { code: 'MXN', symbol: 'MX$', name: 'Mexican Peso', locale: 'es-MX', decimals: 2, symbolPosition: 'prefix' },
  { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', locale: 'en-SG', decimals: 2, symbolPosition: 'prefix' },
  { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit', locale: 'ms-MY', decimals: 2, symbolPosition: 'prefix' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso', locale: 'en-PH', decimals: 2, symbolPosition: 'prefix' },
  { code: 'PKR', symbol: 'Rs', name: 'Pakistani Rupee', locale: 'en-PK', decimals: 2, symbolPosition: 'prefix' },
  { code: 'SAR', symbol: 'SAR ', name: 'Saudi Riyal', locale: 'en-SA', decimals: 2, symbolPosition: 'prefix' },
  { code: 'CHF', symbol: 'CHF ', name: 'Swiss Franc', locale: 'de-CH', decimals: 2, symbolPosition: 'prefix' },
];

export const COUNTRY_PRESETS: CountryPreset[] = [
  { code: 'NG', name: 'Nigeria', defaultCurrencyCode: 'NGN' },
  { code: 'US', name: 'United States', defaultCurrencyCode: 'USD' },
  { code: 'GB', name: 'United Kingdom', defaultCurrencyCode: 'GBP' },
  { code: 'GH', name: 'Ghana', defaultCurrencyCode: 'GHS' },
  { code: 'KE', name: 'Kenya', defaultCurrencyCode: 'KES' },
  { code: 'ZA', name: 'South Africa', defaultCurrencyCode: 'ZAR' },
  { code: 'CA', name: 'Canada', defaultCurrencyCode: 'CAD' },
  { code: 'AU', name: 'Australia', defaultCurrencyCode: 'AUD' },
  { code: 'AE', name: 'United Arab Emirates', defaultCurrencyCode: 'AED' },
  { code: 'IN', name: 'India', defaultCurrencyCode: 'INR' },
  { code: 'DE', name: 'Germany', defaultCurrencyCode: 'EUR' },
  { code: 'FR', name: 'France', defaultCurrencyCode: 'EUR' },
  { code: 'IE', name: 'Ireland', defaultCurrencyCode: 'EUR' },
  { code: 'ES', name: 'Spain', defaultCurrencyCode: 'EUR' },
  { code: 'IT', name: 'Italy', defaultCurrencyCode: 'EUR' },
  { code: 'NL', name: 'Netherlands', defaultCurrencyCode: 'EUR' },
  { code: 'CM', name: 'Cameroon', defaultCurrencyCode: 'XAF' },
  { code: 'SN', name: 'Senegal', defaultCurrencyCode: 'XOF' },
  { code: 'CI', name: "Cote d'Ivoire", defaultCurrencyCode: 'XOF' },
  { code: 'BJ', name: 'Benin', defaultCurrencyCode: 'XOF' },
  { code: 'TZ', name: 'Tanzania', defaultCurrencyCode: 'TZS' },
  { code: 'UG', name: 'Uganda', defaultCurrencyCode: 'UGX' },
  { code: 'RW', name: 'Rwanda', defaultCurrencyCode: 'RWF' },
  { code: 'EG', name: 'Egypt', defaultCurrencyCode: 'EGP' },
  { code: 'CN', name: 'China', defaultCurrencyCode: 'CNY' },
  { code: 'JP', name: 'Japan', defaultCurrencyCode: 'JPY' },
  { code: 'BR', name: 'Brazil', defaultCurrencyCode: 'BRL' },
  { code: 'MX', name: 'Mexico', defaultCurrencyCode: 'MXN' },
  { code: 'SG', name: 'Singapore', defaultCurrencyCode: 'SGD' },
  { code: 'MY', name: 'Malaysia', defaultCurrencyCode: 'MYR' },
  { code: 'PH', name: 'Philippines', defaultCurrencyCode: 'PHP' },
  { code: 'PK', name: 'Pakistan', defaultCurrencyCode: 'PKR' },
  { code: 'SA', name: 'Saudi Arabia', defaultCurrencyCode: 'SAR' },
  { code: 'CH', name: 'Switzerland', defaultCurrencyCode: 'CHF' },
];

export const DEFAULT_CURRENCY_CONFIG: ActiveCurrencyConfig = {
  country_code: 'NG',
  country_name: 'Nigeria',
  currency_code: 'NGN',
  currency_symbol: '₦',
  currency_locale: 'en-NG',
  currency_decimals: 2,
  symbol_position: 'prefix',
};

let activeConfig: ActiveCurrencyConfig = { ...DEFAULT_CURRENCY_CONFIG };

// Hydrate synchronously from cached receipt settings on boot (before React mounts)
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    const raw = window.localStorage.getItem('smartsales_receipt_settings');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        activeConfig = resolveCurrencyConfig(parsed);
      }
    }
  }
} catch {
  // Ignore storage parse failures and fall back to default NGN
}

export function getCurrencyPreset(code?: string): CurrencyPreset {
  if (!code) return CURRENCY_PRESETS[0];
  return (
    CURRENCY_PRESETS.find((c) => c.code.toUpperCase() === code.toUpperCase()) ||
    CURRENCY_PRESETS[0]
  );
}

export function getCountryPreset(code?: string): CountryPreset {
  if (!code) return COUNTRY_PRESETS[0];
  return (
    COUNTRY_PRESETS.find((c) => c.code.toUpperCase() === code.toUpperCase()) ||
    COUNTRY_PRESETS[0]
  );
}

export function resolveCurrencyConfig(input?: {
  country_code?: string;
  country_name?: string;
  currency_code?: string;
  currency_symbol?: string;
  currency_locale?: string;
  currency_decimals?: number;
}): ActiveCurrencyConfig {
  const country = getCountryPreset(input?.country_code || 'NG');
  const preset = getCurrencyPreset(input?.currency_code || country.defaultCurrencyCode);
  return {
    country_code: input?.country_code || country.code,
    country_name: input?.country_name || country.name,
    currency_code: input?.currency_code || preset.code,
    currency_symbol: input?.currency_symbol || preset.symbol,
    currency_locale: input?.currency_locale || preset.locale,
    currency_decimals:
      typeof input?.currency_decimals === 'number' && Number.isFinite(input.currency_decimals)
        ? Math.max(0, Math.min(4, Math.floor(input.currency_decimals)))
        : preset.decimals,
    symbol_position: preset.symbolPosition,
  };
}

export function setActiveCurrencyConfig(input?: {
  country_code?: string;
  country_name?: string;
  currency_code?: string;
  currency_symbol?: string;
  currency_locale?: string;
  currency_decimals?: number;
}): ActiveCurrencyConfig {
  activeConfig = resolveCurrencyConfig(input);
  return activeConfig;
}

export function getActiveCurrencyConfig(): ActiveCurrencyConfig {
  return activeConfig;
}

export function getCurrencySymbol(): string {
  return activeConfig.currency_symbol || '₦';
}

export function getCurrencyCode(): string {
  return activeConfig.currency_code || 'NGN';
}

/**
 * Formats a numeric amount using the active company currency symbol, locale,
 * and decimal rules. Preserves clean whole-number display when NGN or zero-decimal
 * currencies have no fractional part, and formats negative amounts as `-₦1,000`.
 */
export function formatCurrency(
  value: number | string | null | undefined,
  options?: {
    alwaysShowDecimals?: boolean;
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
    showSign?: boolean;
  }
): string {
  const num = Number(value ?? 0);
  const safeNum = Number.isFinite(num) ? num : 0;
  const absVal = Math.abs(safeNum);
  const cfg = activeConfig;
  const maxDigits =
    options?.maximumFractionDigits !== undefined
      ? options.maximumFractionDigits
      : cfg.currency_decimals;
  const hasFraction = Math.abs(absVal - Math.round(absVal)) > 0.0001;
  const minDigits =
    options?.minimumFractionDigits !== undefined
      ? options.minimumFractionDigits
      : options?.alwaysShowDecimals
      ? maxDigits
      : hasFraction
      ? Math.min(2, maxDigits)
      : 0;

  let formatted: string;
  try {
    formatted = absVal.toLocaleString(cfg.currency_locale || 'en-NG', {
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    });
  } catch {
    formatted = absVal.toLocaleString(undefined, {
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    });
  }

  const sign = safeNum < 0 ? '-' : options?.showSign && safeNum > 0 ? '+' : '';
  return cfg.symbol_position === 'suffix'
    ? `${sign}${formatted} ${cfg.currency_symbol}`
    : `${sign}${cfg.currency_symbol}${formatted}`;
}
