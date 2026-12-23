/** Operands of a saved filter: text and numbers that come from storage, a link or another program. */
import type { ColumnDef } from "../columns/column-def";
import { parseDecimal } from "../values/money";

/** More values than this would stop the page for seconds. */
export const MAX_FILTER_VALUES = 10_000;

/**
 * A filter value of a saved view as the type of its column, or undefined when it has none: a filter that
 * cannot compare shows other rows than it says.
 */
const typedValue = <TRow>({ type, ...column }: ColumnDef<TRow>, value: unknown): unknown => {
  const text = String(value);
  switch (type) {
    case "number":
    case "currency": {
      if (typeof value === "number") return value;
      if (typeof value !== "string" || !parseDecimal(value).ok) return undefined;
      return type === "number" && String(Number(value)) === value ? Number(value) : value;
    }
    case "date":
      return typeof value === "object" ||
        (typeof value === "string" && !Number.isNaN(Date.parse(value)))
        ? value
        : undefined;
    case "boolean":
      return text === "true" || (text === "false" ? false : undefined);
    case "string":
      return typeof value === "object" ? undefined : text;
    default: {
      const values = (column as { values?: readonly unknown[] }).values ?? [];
      return values.find((own) => String(own) === text) ?? value;
    }
  }
};

/** One value or a list of them, typed; undefined when one does not fit, or when there are too many. */
export const typedOperand = <TRow>(column: ColumnDef<TRow>, value: unknown): unknown => {
  if (value == null) return value;
  if (!Array.isArray(value)) return typedValue(column, value);
  const values = value.map((one) => typedValue(column, one));
  return values.length <= MAX_FILTER_VALUES && !values.includes(undefined) ? values : undefined;
};
