import type { AggregateValue } from "../aggregates/aggregates";
import {
  compareDimensions,
  currencyScale,
  EMPTY_MONEY,
  formatMoney,
  MONEY_MINUS,
} from "../values/money";

const CURRENCY = /^[A-Z]{3}$/;
/** A finite JS number as text; one that has no exact text is shown as `Intl` writes it. */
const isPlain = (text: string): boolean => /^-?\d+(\.\d+)?$/.test(text);

/** With the decimals of its currency; without one, those that it has. */
const amount = (
  value: number | string | null,
  currency: string | null | undefined,
  locale: string,
): string => {
  if (value === null) return EMPTY_MONEY;
  const text = String(value);
  if (!isPlain(text)) {
    return typeof value === "number"
      ? new Intl.NumberFormat(locale).format(value).replace("-", MONEY_MINUS)
      : text;
  }
  const code = currency && CURRENCY.test(currency) ? currency : "";
  const scale = code ? currencyScale(code) : (text.split(".")[1]?.length ?? 0);
  return formatMoney(text, { currency: code, locale, scale });
};

export interface FormatTotalOptions {
  /** Default "en-US". */
  readonly locale?: string | undefined;
  /** What amounts without a currency are called next to others. Default "–". */
  readonly emptyLabel?: string | undefined;
}

/**
 * The lines of a total, exact: one per currency, sorted by code, with the code in front when there is
 * more than one ("EUR 10.00", "JPY 1,200"). "–" when there was no value to add. No amount becomes a JS
 * number on the way.
 */
export const formatTotal = (
  value: AggregateValue,
  { locale = "en-US", emptyLabel = EMPTY_MONEY }: FormatTotalOptions = {},
): readonly string[] => {
  if (typeof value !== "object" || value === null) return [amount(value, null, locale)];
  if (value.length === 0) return [EMPTY_MONEY];
  return value
    .map((entry) => ({ of: entry.dimensions ?? [entry.dimension], value: entry.value }))
    .sort((a, b) => compareDimensions(a.of, b.of))
    .map(({ of, value: sum }) => {
      const text = amount(sum, of.at(-1), locale);
      return value.length === 1 ? text : `${of.map((d) => d ?? emptyLabel).join(" ")} ${text}`;
    });
};
