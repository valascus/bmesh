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
  MONEY_MINUS,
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
  const schema = (column as { column?: { type: string; currency?: string } } | undefined)?.column;
  const overlay = column?.overlay;
  if (schema?.type !== "currency" || overlay?.formatValue) return undefined;
  // As the cells say it, but for what would round a digit away.
  const options: Intl.NumberFormatOptions & { roundingIncrement?: undefined } = {
    style: "currency",
    currency: schema.currency!,
    ...overlay?.numberFormat,
    notation: "standard",
    maximumSignificantDigits: undefined,
    minimumSignificantDigits: undefined,
    roundingIncrement: undefined,
  };
  // A total is never without its minus.
  if (options.signDisplay === "never") options.signDisplay = "auto";
  options.currency = `${options.currency}`.toUpperCase();
  return options.style === "currency" && CURRENCY.test(options.currency)
    ? (options as Symbol)
    : undefined;
};

/** One line: with the symbol, `names` go without the currency that it says. */
const lineOf = (
  value: unknown,
  names: readonly (string | null)[],
  locale: string,
  symbol?: Symbol,
): readonly [text: string, names: readonly (string | null)[]] => {
  if (value == null) return [EMPTY_MONEY, names];
  const own = readAmount(value);
  if (!own || (typeof value === "string" && !PLAIN.test(value))) return [String(value), names];
  let { minor, scale } = own;
  const of = symbol?.currency ?? names.at(-1);
  if (of && CURRENCY.test(of)) {
    const usual = currencyScale(of);
    const rounded = rescaleMinor(minor, scale, usual);
    if (usual >= scale || rescaleMinor(rounded, usual, scale) === minor) {
      [minor, scale] = [rounded, usual];
    }
  }
  if (!symbol || scale > 20) return [formatMinor(minor, scale, locale), names];
  // Made each time, about 15 µs: a total is drawn once per group row. The digits go in as text (INV-10).
  const text = new Intl.NumberFormat(locale, {
    ...symbol,
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
  }).format(formatDecimal(minor, scale) as unknown as number);
  return [
    // The minus of money, as in a total without a symbol: the first hyphen of a negative amount is it.
    minor < 0n ? text.replace("-", MONEY_MINUS) : text,
    names.filter((name) => name !== of),
  ];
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
  if (!Array.isArray(value)) return [lineOf(value, [], locale, column)[0]];
  if (value.length === 0) return [EMPTY_MONEY];
  const entries = value
    .map((entry) => ({ ...entry, of: entry.dimensions ?? [entry.dimension] }))
    .sort((a, b) => compareDimensions(a.of, b.of));
  const currency = column?.currency;
  // Of its currency: no name is another one, and all lines name it or none does.
  const symbol = entries.every(
    ({ of }) =>
      of.includes(currency!) === entries[0]!.of.includes(currency!) &&
      of.every((name: string | null) => name === currency || !/^[A-Z]{3}$/i.test(name!)),
  )
    ? column
    : undefined;
  return entries.map(({ of, value: sum, unknown }) => {
    const [text, names] = unknown ? [unknownLabel, of] : lineOf(sum, of, locale, symbol);
    return value.length > 1 || showCode
      ? [...names.map((name: string | null) => name ?? emptyLabel), text].join(" ")
      : text;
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
