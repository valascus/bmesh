import type { NormalizedColumn, FormatContext } from "./column-overlay";

const numberCache = new Map<string, Intl.NumberFormat>();
const dateCache = new Map<string, Intl.DateTimeFormat>();

/**
 * Drop the cached Intl.NumberFormat / Intl.DateTimeFormat instances. Called by GridApi.setLocale
 * so subsequent formatting picks up the new locale. Cache keys are locale-scoped, so this is only
 * a memory reset, not a correctness fix — but it bounds cache growth across locale switches.
 */
export const clearIntlFormatterCaches = (): void => {
  numberCache.clear();
  dateCache.clear();
};

const getNumberFormatter = (locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat => {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let fmt = numberCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, opts);
    numberCache.set(key, fmt);
  }
  return fmt;
};

const getDateFormatter = (
  locale: string,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let fmt = dateCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, opts);
    dateCache.set(key, fmt);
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
      return getNumberFormatter(ctx.locale, overlay?.numberFormat ?? {}).format(Number(value));
    case "currency": {
      const currency = (schema as { currency?: string }).currency;
      const opts: Intl.NumberFormatOptions = currency
        ? { style: "currency", currency, ...overlay?.numberFormat }
        : { ...overlay?.numberFormat };
      return getNumberFormatter(ctx.locale, opts).format(Number(value));
    }
    case "date":
      return getDateFormatter(ctx.locale, overlay?.dateFormat ?? {}).format(value as Date);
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
