import type { AggregateValue } from "../aggregates/aggregates";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { BMeshMessages } from "../i18n/messages";
import { formatGridMessage } from "../i18n/resolve-message";
import {
  compareDimensions,
  currencyScale,
  EMPTY_MONEY,
  formatDecimal,
  formatMinor,
  readAmount,
  rescaleMinor,
  withMoneyMinus,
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

/** How the cells of a column write an amount of its own currency. */
type Symbol = Intl.NumberFormatOptions & { readonly currency: string };

/**
 * The symbol of a column of one currency. Undefined where its cells show none, or where the app writes
 * them (`formatValue`): a total has no row to give it.
 */
const symbolOf = <TRow>(column: NormalizedColumn<TRow> | undefined): Symbol | undefined => {
  const schema = column && column.kind !== "view-only" ? column.column : undefined;
  if (schema?.type !== "currency" || column!.overlay?.formatValue) return undefined;
  // As the cells say it, but for what would round a digit away.
  const options = {
    style: "currency",
    currency: schema.currency,
    ...column!.overlay?.numberFormat,
    notation: "standard" as const,
    maximumSignificantDigits: undefined,
    minimumSignificantDigits: undefined,
  };
  const currency = String(options.currency).toUpperCase();
  return options.style === "currency" && CURRENCY.test(currency)
    ? ({ ...options, currency } as Symbol)
    : undefined;
};

const symbolFormats = new Map<string, Intl.NumberFormat>();

/** `minor` with the symbol, as the locale places it. The digits go to `Intl` as text (INV-10). */
const withSymbol = (minor: bigint, scale: number, locale: string, symbol: Symbol): string => {
  const options = { ...symbol, minimumFractionDigits: scale, maximumFractionDigits: scale };
  const key = locale + JSON.stringify(options);
  let format = symbolFormats.get(key);
  if (!format) symbolFormats.set(key, (format = new Intl.NumberFormat(locale, options)));
  return withMoneyMinus(format.format(formatDecimal(minor, scale) as unknown as number), minor);
};

/**
 * With the decimals of its currency, and with all it has when those would round it. With the symbol of the
 * column where it has one; the second value says so, and the code is then not said as well.
 */
const amount = (
  value: unknown,
  currency: string | null | undefined,
  locale: string,
  symbol?: Symbol,
): readonly [text: string, isSigned?: boolean] => {
  if (value === null || value === undefined) return [EMPTY_MONEY];
  const own = readAmount(value);
  if (!own || (typeof value === "string" && !PLAIN.test(value))) return [String(value)];
  let { minor, scale } = own;
  const of = symbol?.currency ?? currency;
  if (of && CURRENCY.test(of)) {
    const usual = currencyScale(of);
    const rounded = rescaleMinor(minor, scale, usual);
    if (usual >= scale || rescaleMinor(rounded, usual, scale) === minor) {
      [minor, scale] = [rounded, usual];
    }
  }
  // `Intl` takes no more than 100 decimals; some engines 20.
  return symbol && scale <= 20
    ? [withSymbol(minor, scale, locale, symbol), true]
    : [formatMinor(minor, scale, locale)];
};

/**
 * The symbol of the column, when the total is of its currency: no name of a line is another currency, and
 * all lines name it or none does. Otherwise each line says its code and no symbol.
 */
const symbolFor = (
  symbol: Symbol | undefined,
  lines: readonly (readonly (string | null)[])[],
): Symbol | undefined => {
  if (!symbol) return undefined;
  const { currency } = symbol;
  const isNamed = lines[0]!.includes(currency);
  return lines.every(
    (names) =>
      names.includes(currency) === isNamed &&
      names.every((name) => !name || name === currency || !CURRENCY.test(name.toUpperCase())),
  )
    ? symbol
    : undefined;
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

const linesOf = (
  total: AggregateValue,
  {
    locale = "en-US",
    emptyLabel = EMPTY_MONEY,
    unknownLabel = "not known",
    showCode,
  }: FormatTotalOptions = {},
  column?: Symbol,
): readonly string[] => {
  const value = markUnknown(total);
  if (!Array.isArray(value)) return [amount(value, null, locale, column)[0]];
  if (value.length === 0) return [EMPTY_MONEY];
  const entries = value
    .map((entry) => ({ ...entry, of: entry.dimensions ?? [entry.dimension] }))
    .sort((a, b) => compareDimensions(a.of, b.of));
  const symbol = symbolFor(
    column,
    entries.map(({ of }) => of),
  );
  return entries.map(({ of, value: sum, unknown }) => {
    const [text, isSigned] = unknown ? [unknownLabel] : amount(sum, of.at(-1), locale, symbol);
    if (value.length === 1 && !showCode) return text;
    // The symbol says the currency: its code is left out of the names.
    const names = isSigned ? of.filter((name: string | null) => name !== symbol!.currency) : of;
    return [...names.map((name: string | null) => name ?? emptyLabel), text].join(" ");
  });
};

/**
 * The lines of a total, exact: one per currency, sorted by code, with the code in front when there is
 * more than one ("EUR 10.00", "JPY 1,200"). "–" when there was no value to add, and `unknownLabel` when
 * one of them could not be read. No digit of a sum is rounded away.
 */
export const formatTotal: (
  total: AggregateValue,
  options?: FormatTotalOptions,
) => readonly string[] = linesOf;

/**
 * @internal {@link formatTotal} with the texts of the grid. With the `column` of a currency, a total of that
 * one currency has its symbol, as the cells do.
 */
export const formatTotalIn = <TRow>(
  messages: BMeshMessages | undefined,
  total: AggregateValue,
  locale = "en-US",
  showCode = false,
  column?: NormalizedColumn<TRow>,
): readonly string[] =>
  linesOf(
    total,
    {
      locale,
      emptyLabel: formatGridMessage(messages, "bmesh.group.empty", locale),
      unknownLabel: formatGridMessage(messages, "totals.unknown", locale),
      showCode,
    },
    symbolOf(column),
  );
