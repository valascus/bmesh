import type { NormalizedColumn, FormatContext } from "./column-overlay";

/**
 * Intl formatter caches, keyed by the options object's identity (a column's overlay options are
 * stable objects) and then by locale/currency. Building a string key with `JSON.stringify(opts)`
 * on every formatted cell was the dominant cost of `getFormattedCellValue`.
 */
const EMPTY_OPTIONS: Readonly<Record<string, never>> = Object.freeze({});
let numberCache = new WeakMap<object, Map<string, Intl.NumberFormat>>();
let dateCache = new WeakMap<object, Map<string, Intl.DateTimeFormat>>();

/**
 * Drop the cached Intl.NumberFormat / Intl.DateTimeFormat instances. Called by GridApi.setLocale
 * so subsequent formatting picks up the new locale. Cache keys are locale-scoped, so this is only
 * a memory reset, not a correctness fix — but it bounds cache growth across locale switches.
 */
export const clearIntlFormatterCaches = (): void => {
  numberCache = new WeakMap();
  dateCache = new WeakMap();
};

const getNumberFormatter = (
  locale: string,
  opts: Intl.NumberFormatOptions,
  currency?: string,
): Intl.NumberFormat => {
  let byKey = numberCache.get(opts);
  if (!byKey) {
    byKey = new Map();
    numberCache.set(opts, byKey);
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
  locale: string,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  let byLocale = dateCache.get(opts);
  if (!byLocale) {
    byLocale = new Map();
    dateCache.set(opts, byLocale);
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
      return getNumberFormatter(ctx.locale, overlay?.numberFormat ?? EMPTY_OPTIONS).format(
        Number(value),
      );
    case "currency": {
      const currency = (schema as { currency?: string }).currency;
      return getNumberFormatter(
        ctx.locale,
        overlay?.numberFormat ?? EMPTY_OPTIONS,
        currency || undefined,
      ).format(Number(value));
    }
    case "date":
      return getDateFormatter(ctx.locale, overlay?.dateFormat ?? EMPTY_OPTIONS).format(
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
