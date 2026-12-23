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

const cached = <T>(
  formatters: WeakMap<object, Map<string, T>>,
  opts: object,
  key: string,
  make: () => T,
): T => {
  let byKey = formatters.get(opts);
  if (!byKey) formatters.set(opts, (byKey = new Map()));
  let formatter = byKey.get(key);
  if (!formatter) byKey.set(key, (formatter = make()));
  return formatter;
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
  const { locale } = ctx;
  if (overlay?.formatValue) return overlay.formatValue(value, row, column, ctx);

  switch (schema.type) {
    case "number":
    case "currency": {
      const opts = overlay?.numberFormat ?? EMPTY_OPTIONS;
      // Only of a currency column: what else an app writes into its columns says nothing here.
      const currency = (schema.type === "currency" && schema.currency) || undefined;
      return cached(
        cache.numbers,
        opts,
        currency === undefined ? locale : `${locale}|${currency}`,
        () =>
          new Intl.NumberFormat(
            locale,
            currency === undefined ? opts : { style: "currency", currency, ...opts },
          ),
      ).format(Number(value));
    }
    case "date": {
      const opts = overlay?.dateFormat ?? EMPTY_OPTIONS;
      return cached(cache.dates, opts, locale, () => new Intl.DateTimeFormat(locale, opts)).format(
        value as Date,
      );
    }
    case "boolean": {
      const labels = overlay?.booleanLabels;
      if (labels) return value ? labels.true : labels.false;
      // Read here and not with `resolveGridMessage`, which would bring the catalogue into a page without `react`.
      const word = ctx.messages[value ? "grid.yes" : "grid.no"];
      return typeof word === "string" ? word : value ? "Yes" : "No";
    }
    case "enum":
      return overlay?.enumLabels?.[String(value)] ?? String(value);
    case "custom": // it has no text without a `formatValue`, see above
    case "actions":
      return "";
    default:
      return String(value);
  }
};
