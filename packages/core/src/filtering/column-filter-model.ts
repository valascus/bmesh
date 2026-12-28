import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { Operator } from "./operators";
import { allOperators, validOperatorsByColumnType } from "./operators";

export type ScalarColumnFilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "startsWith"
  | "endsWith";

export type ListColumnFilterOperator = "in" | "notIn";
export type NullColumnFilterOperator = "isNull" | "isNotNull";

export type ColumnFilterScalarValue = string | number | boolean;
export type ColumnFilterDateValue = string;
export type ColumnFilterValue = ColumnFilterScalarValue | ColumnFilterDateValue;

export type ColumnFilterModel =
  | { op: ScalarColumnFilterOperator; value: ColumnFilterValue }
  | { op: "between"; value: readonly [ColumnFilterValue, ColumnFilterValue] }
  | { op: ListColumnFilterOperator; values: readonly ColumnFilterValue[] }
  | { op: NullColumnFilterOperator };

export type ColumnFiltersState = Readonly<Record<string, ColumnFilterModel>>;

export interface GetColumnFilterOperatorsInput<TRow> {
  column: NormalizedColumn<TRow>;
  capabilities: AdapterCapabilities;
}

export const isColumnFilterOperator = (op: Operator): op is ColumnFilterModel["op"] =>
  allOperators.includes(op);

/**
 * Normalize a column filter model according to rules:
 * - `value: ""` for text scalar operators normalizes to `null`
 * - `value: undefined`, `null`, or `Number.NaN` normalizes to `null`
 * - `between` normalizes to `null` unless both tuple positions are non-empty
 * - `in` and `notIn` normalize to `null` when `values.length === 0`
 * - Duplicate `in` / `notIn` values are removed
 * - `isNull` and `isNotNull` carry no value and always normalize to themselves
 */
export const normalizeColumnFilterModel = (
  model: ColumnFilterModel | unknown,
): ColumnFilterModel | null => {
  if (typeof model !== "object" || model === null) return null;
  const { op, value, values } = model as Record<string, unknown>;
  if (!allOperators.includes(op as Operator)) return null;
  if (op === "isNull" || op === "isNotNull") return { op };
  if (op === "in" || op === "notIn") {
    if (!Array.isArray(values) || values.length === 0) return null;
    // The same array when nothing was twice.
    const once = [...new Set<ColumnFilterValue>(values)];
    return { op, values: once.length < values.length ? once : values };
  }
  const isBetween = op === "between";
  if (isBetween && !(Array.isArray(value) && value.length === 2)) return null;
  const operands: readonly unknown[] = isBetween ? [...(value as unknown[])] : [value];
  // 0 and false are values.
  return operands.some((one) => one == null || one === "" || Number.isNaN(one))
    ? null
    : ({ op, value: isBetween ? operands : value } as ColumnFilterModel);
};

/** What a column can be compared with, whatever the adapter can do. */
export const operatorsOfColumn = <TRow>({
  type,
  filterOperators,
}: ColumnDef<TRow>): readonly Operator[] => {
  const byType: readonly Operator[] = validOperatorsByColumnType[type];
  return filterOperators ? byType.filter((op) => filterOperators.includes(op)) : byType;
};

export const getColumnFilterOperators = <TRow>({
  column,
  capabilities,
}: GetColumnFilterOperatorsInput<TRow>): readonly ColumnFilterModel["op"][] => {
  const { enabled, operators } = capabilities.filtering;
  if (column.kind === "view-only" || !enabled) return [];
  return operatorsOfColumn(column.column).filter((op) => operators.includes(op));
};
