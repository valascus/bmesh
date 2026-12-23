import type { AggregateValue } from "../aggregates/aggregates";
import type { BMeshMessages } from "../i18n/messages";
import { formatGridMessage } from "../i18n/resolve-message";
import {
  compareDimensions,
  currencyScale,
  EMPTY_MONEY,
  formatMinor,
  readAmount,
  rescaleMinor,
} from "../values/money";

const CURRENCY = /^[A-Z]{3}$/;
/** The text of a number, and not "000123", which is a reference. */
const PLAIN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

const isUnreadable = (value: unknown): boolean =>
  (typeof value === "string" || typeof value === "number") && !readAmount(value);

/** A total that a server sends as "" or NaN is not known either. */
export const markUnknown = (value: AggregateValue): AggregateValue =>
  Array.isArray(value)
    ? value.map((entry) =>
        isUnreadable(entry.value) ? { ...entry, value: null, unknown: true } : entry,
      )
    : isUnreadable(value)
      ? [{ dimension: null, value: null, unknown: true }]
      : value;

/** With the decimals of its currency, and with all it has when those would round it. */
const amount = (value: unknown, currency: string | null | undefined, locale: string): string => {
  if (value === null || value === undefined) return EMPTY_MONEY;
  const own = readAmount(value);
  if (!own || (typeof value === "string" && !PLAIN.test(value))) return String(value);
  const { minor, scale } = own;
  if (currency && CURRENCY.test(currency)) {
    const usual = currencyScale(currency);
    const rounded = rescaleMinor(minor, scale, usual);
    if (usual >= scale || rescaleMinor(rounded, usual, scale) === minor) {
      return formatMinor(rounded, usual, locale);
    }
  }
  return formatMinor(minor, scale, locale);
};

export interface FormatTotalOptions {
  /** Default "en-US". */
  readonly locale?: string | undefined;
  /** What amounts without a currency are called next to others. Default "–". */
  readonly emptyLabel?: string | undefined;
  /** What is said of a total with an amount that cannot be read. Default "not known". */
  readonly unknownLabel?: string | undefined;
  /** The code also when there is one currency: totals of other rows stand above or below it. */
  readonly showCode?: boolean | undefined;
}

/**
 * The lines of a total, exact: one per currency, sorted by code, with the code in front when there is
 * more than one ("EUR 10.00", "JPY 1,200"). "–" when there was no value to add, and `unknownLabel` when
 * one of them could not be read. No digit of a sum is rounded away.
 */
export const formatTotal = (
  total: AggregateValue,
  {
    locale = "en-US",
    emptyLabel = EMPTY_MONEY,
    unknownLabel = "not known",
    showCode,
  }: FormatTotalOptions = {},
): readonly string[] => {
  const value = markUnknown(total);
  if (!Array.isArray(value)) return [amount(value, null, locale)];
  if (value.length === 0) return [EMPTY_MONEY];
  return value
    .map((entry) => ({ ...entry, of: entry.dimensions ?? [entry.dimension] }))
    .sort((a, b) => compareDimensions(a.of, b.of))
    .map(({ of, value: sum, unknown }) => {
      const text = unknown ? unknownLabel : amount(sum, of.at(-1), locale);
      return value.length > 1 || showCode
        ? `${of.map((d: string | null) => d ?? emptyLabel).join(" ")} ${text}`
        : text;
    });
};

/** @internal {@link formatTotal} with the texts of the grid. */
export const formatTotalIn = (
  messages: BMeshMessages | undefined,
  total: AggregateValue,
  locale = "en-US",
  showCode = false,
): readonly string[] =>
  formatTotal(total, {
    locale,
    emptyLabel: formatGridMessage(messages, "bmesh.group.empty", locale),
    unknownLabel: formatGridMessage(messages, "totals.unknown", locale),
    showCode,
  });
