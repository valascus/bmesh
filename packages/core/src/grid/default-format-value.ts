import { withMoneyMinus } from "../values/money";
import { readDate } from "../values/read-value";
import type { NormalizedColumn, FormatContext } from "./column-overlay";

/**
 * Intl formatter caches, keyed by the options object's identity (a column's overlay options are
 * stable objects) and then by locale/currency. Building a string key with `JSON.stringify(opts)`
 * on every formatted cell was the dominant cost of `getFormattedCellValue`.
 *
 * Each grid owns one cache (`createIntlFormatterCache`), so a locale switch in one grid never
 * drops another grid's formatters (T-FD-12). Calls without a cache use the module-level one.
 */
const EMPTY_OPTIONS: Readonly<Record<string, never>> = /* @__PURE__ */ Object.freeze({});

interface Formatter {
  format(value: number | string): string;
}

/** By what the formatter depends on beside the options, then by those. `clear()` is a memory reset. */
export type IntlFormatterCache = Map<string, WeakMap<object, Formatter>>;

export const createIntlFormatterCache = (): IntlFormatterCache => new Map();

const sharedCache = /* @__PURE__ */ createIntlFormatterCache();

/**
 * Drop the cached Intl formatters of the module-level cache (the one used when no per-grid cache
 * is passed to `defaultFormatValue`). Grids no longer call this: each clears its own cache.
 */
export const clearIntlFormatterCaches = (): void => {
  sharedCache.clear();
};

const cached = (
  cache: IntlFormatterCache,
  opts: object,
  key: string,
  make: () => Formatter,
): Formatter => {
  let byOptions = cache.get(key);
  if (!byOptions) cache.set(key, (byOptions = new WeakMap()));
  let formatter = byOptions.get(opts);
  if (!formatter) byOptions.set(opts, (formatter = make()));
  return formatter;
};

/** @internal The label of an enum value, or the value: a "constructor" finds nothing that is inherited. */
export const enumLabel = <T>(labels: Record<string, string> | undefined, value: T): string | T => {
  const key = String(value);
  return labels && Object.hasOwn(labels, key) ? labels[key]! : value;
};

export const defaultFormatValue = <TRow>(
  value: unknown,
  row: TRow,
  column: NormalizedColumn<TRow>,
  ctx: FormatContext,
  cache: IntlFormatterCache = sharedCache,
): string => {
  if (value == null) return "";

  const { overlay } = column;
  const schema = column.kind === "view-only" ? undefined : column.column;
  const { locale } = ctx;
  if (overlay?.formatValue && overlay.type !== "actions") {
    return overlay.formatValue(value, row, column, ctx);
  }

  switch (schema?.type) {
    case "number":
    case "currency": {
      const opts = overlay?.numberFormat ?? EMPTY_OPTIONS;
      // Only of a currency column: what else an app writes into its columns says nothing here.
      const currency = schema.type === "currency" && schema.currency;
      const text = cached(
        cache,
        opts,
        `${locale}|${currency}`,
        () =>
          new Intl.NumberFormat(locale, {
            ...(currency && { style: "currency", currency }),
            ...opts,
          }) as Formatter,
        // Text goes to `Intl` with all its digits: a number has room for about 16.
      ).format(typeof value === "string" ? value : Number(value));
      // A number is no money: its minus is that of the locale.
      return schema.type === "currency" ? withMoneyMinus(text, value) : text;
    }
    case "date": {
      const opts = overlay?.dateFormat ?? EMPTY_OPTIONS;
      const date = readDate(value);
      if (!date) return String(value);
      // Text without a zone means that day and hour everywhere: it is read and written as UTC.
      const { isEverywhere } = date;
      const { timeZone } = schema;
      return cached(cache, opts, `${locale}/${isEverywhere || timeZone}`, () => {
        const { timeStyle } = opts;
        return new Intl.DateTimeFormat(locale, {
          ...(timeZone && { timeZone }),
          ...opts,
          ...(isEverywhere && {
            timeZone: "UTC",
            // The styles "long" and "full" name the zone too, and the text has none.
            timeZoneName: undefined,
            timeStyle: timeStyle && (timeStyle === "short" ? timeStyle : "medium"),
          }),
        }) as Formatter;
      }).format(date.at);
    }
    case "boolean": {
      const is = value ? "true" : "false";
      // Read here and not with `resolveGridMessage`, which would bring the catalogue into a page without `react`.
      const word = overlay?.booleanLabels?.[is] ?? ctx.messages[value ? "grid.yes" : "grid.no"];
      return typeof word === "string" ? word : value ? "Yes" : "No";
    }
    case "enum":
      return String(enumLabel(overlay?.enumLabels, value));
    case undefined: // these have no text without a `formatValue`, see above
    case "custom":
    case "actions":
      return "";
    default:
      return String(value);
  }
};
