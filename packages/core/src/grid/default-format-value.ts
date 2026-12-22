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

export interface IntlFormatterCache {
  numbers: WeakMap<object, Map<string, Intl.NumberFormat>>;
  dates: WeakMap<object, Map<string, Intl.DateTimeFormat>>;
  /** Drop every cached formatter (a memory reset: keys are locale-scoped). */
  clear(): void;
}

export const createIntlFormatterCache = (): IntlFormatterCache => {
  const cache: IntlFormatterCache = {
    numbers: new WeakMap(),
    dates: new WeakMap(),
    clear() {
      cache.numbers = new WeakMap();
      cache.dates = new WeakMap();
    },
  };
  return cache;
};

const sharedCache = /* @__PURE__ */ createIntlFormatterCache();

/**
 * Drop the cached Intl formatters of the module-level cache (the one used when no per-grid cache
 * is passed to `defaultFormatValue`). Grids no longer call this: each clears its own cache.
 */
export const clearIntlFormatterCaches = (): void => {
  sharedCache.clear();
};

const getNumberFormatter = (
  cache: IntlFormatterCache,
  locale: string,
  opts: Intl.NumberFormatOptions,
  currency?: string,
): Intl.NumberFormat => {
  let byKey = cache.numbers.get(opts);
  if (!byKey) {
    byKey = new Map();
    cache.numbers.set(opts, byKey);
  }
  const key = currency === undefined ? locale : `${locale}|${currency}`;
  let fmt = byKey.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(
      locale,
      currency === undefined ? opts : { style: "currency", currency, ...opts },
    );
    byKey.set(key, fmt);
  }
  return fmt;
};

const getDateFormatter = (
  cache: IntlFormatterCache,
  locale: string,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  let byLocale = cache.dates.get(opts);
  if (!byLocale) {
    byLocale = new Map();
    cache.dates.set(opts, byLocale);
  }
  let fmt = byLocale.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, opts);
    byLocale.set(locale, fmt);
  }
  return fmt;
};

export const defaultFormatValue = <TRow>(
  value: unknown,
  row: TRow,
  column: NormalizedColumn<TRow>,
  ctx: FormatContext,
  cache: IntlFormatterCache = sharedCache,
): string => {
  if (value == null) return "";

  if (column.kind === "view-only") {
    if (column.overlay.type === "actions") return "";
    return column.overlay.formatValue?.(value, row, column, ctx) ?? "";
  }

  const { column: schema, overlay } = column;
  if (overlay?.formatValue) return overlay.formatValue(value, row, column, ctx);

  switch (schema.type) {
    case "number":
      return getNumberFormatter(cache, ctx.locale, overlay?.numberFormat ?? EMPTY_OPTIONS).format(
        Number(value),
      );
    case "currency": {
      const currency = (schema as { currency?: string }).currency;
      return getNumberFormatter(
        cache,
        ctx.locale,
        overlay?.numberFormat ?? EMPTY_OPTIONS,
        currency || undefined,
      ).format(Number(value));
    }
    case "date":
      return getDateFormatter(cache, ctx.locale, overlay?.dateFormat ?? EMPTY_OPTIONS).format(
        value as Date,
      );
    case "boolean": {
      const labels = overlay?.booleanLabels ?? { true: "Yes", false: "No" };
      return value ? labels.true : labels.false;
    }
    case "enum":
      return overlay?.enumLabels?.[String(value)] ?? String(value);
    case "string":
      return String(value);
    case "custom":
      return overlay?.formatValue?.(value, row, column, ctx) ?? "";
    case "actions":
      return "";
    default:
      return String(value);
  }
};
