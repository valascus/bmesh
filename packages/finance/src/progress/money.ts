import { withMoneyMinus } from "@bmesh/core/internal";
import type { FinanceI18nOptions } from "./messages";
import { DEFAULT_FINANCE_LOCALE, resolveFinanceMessage } from "./messages";

/**
 * A money amount as the grid carries it: a decimal string (exact, preferred), a bigint of whole
 * units, or a finite number. Nothing here does arithmetic, so no value passes through float math
 * (INV-10); `Intl.NumberFormat` formats the decimal string exactly.
 *
 * The `formatMoney` of `@bmesh/core` does not replace this one: it writes the amount without the
 * currency symbol and takes decimal text only. A negative amount has U+2212 in both.
 */
export type MoneyAmount = string | number | bigint | null | undefined;

const formatCache = new Map<string, Intl.NumberFormat>();

const numberFormat = (locale: string, currency: string | null | undefined): Intl.NumberFormat => {
  const key = `${locale}|${currency ?? ""}`;
  let format = formatCache.get(key);
  if (!format) {
    try {
      format =
        currency == null || currency === ""
          ? new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
          : new Intl.NumberFormat(locale, { style: "currency", currency });
    } catch {
      // An unknown currency code: plain 2 dp decimals with the code appended by the caller.
      format = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    }
    formatCache.set(key, format);
  }
  return format;
};

const isCurrencyFormat = (format: Intl.NumberFormat): boolean =>
  format.resolvedOptions().style === "currency";

export interface FormatMoneyOptions extends FinanceI18nOptions {
  /** Shown for a missing amount. Default: the catalog's `finance.money.none` ("–"). */
  readonly empty?: string;
}

/**
 * Format an amount in the row's currency, using the currency's own decimals (JPY 0, EUR 2). With no
 * currency the amount shows as 2 dp decimals. A `null`/`undefined`/empty amount is the empty glyph,
 * never `0.00`. A non-finite number is also empty.
 */
export const formatMoney = (
  amount: MoneyAmount,
  currency: string | null | undefined,
  options: FormatMoneyOptions = {},
): string => {
  const empty = options.empty ?? resolveFinanceMessage("finance.money.none", options);
  if (amount == null || amount === "") return empty;
  if (typeof amount === "number" && !Number.isFinite(amount)) return empty;
  const locale = options.locale ?? DEFAULT_FINANCE_LOCALE;
  const format = numberFormat(locale, currency);
  // Intl.NumberFormat accepts decimal strings and formats them exactly (no Number round-trip).
  const text = withMoneyMinus(format.format(amount as number | bigint), amount);
  return currency != null && currency !== "" && !isCurrencyFormat(format)
    ? `${text} ${currency}`
    : text;
};
