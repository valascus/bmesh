import type { AdapterCapabilities } from "../adapter/capabilities";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { Operator } from "./operators";
import { validOperatorsByColumnType } from "./operators";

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
  op === "eq" ||
  op === "neq" ||
  op === "gt" ||
  op === "gte" ||
  op === "lt" ||
  op === "lte" ||
  op === "contains" ||
  op === "startsWith" ||
  op === "endsWith" ||
  op === "between" ||
  op === "in" ||
  op === "notIn" ||
  op === "isNull" ||
  op === "isNotNull";

/**
 * Normalize a column filter model according to rules:
 * - `value: ""` for text scalar operators normalizes to `null`
 * - `value: undefined`, `null`, or `Number.NaN` normalizes to `null`
 * - `between` normalizes to `null` unless both tuple positions are non-empty
 * - `in` and `notIn` normalize to `null` when `values.length === 0`
 * - Duplicate `in` / `notIn` values are removed by `Object.is` equality
 * - `isNull` and `isNotNull` carry no value and always normalize to themselves
 */
export const normalizeColumnFilterModel = (
  model: ColumnFilterModel | unknown,
): ColumnFilterModel | null => {
  if (typeof model !== "object" || model === null || !("op" in model)) return null;
  const { op } = model;
  if (typeof op !== "string" || !isColumnFilterOperator(op as Operator)) return null;
  const filterOp = op as ColumnFilterModel["op"];

  // Handle null operators - they always normalize to themselves
  if (filterOp === "isNull" || filterOp === "isNotNull") {
    return { op: filterOp };
  }

  // Handle list operators (in, notIn)
  if (filterOp === "in" || filterOp === "notIn") {
    if (!("values" in model) || !Array.isArray(model.values)) return null;
    if (model.values.length === 0) {
      return null;
    }
    // Remove duplicates using Object.is equality
    const deduped: ColumnFilterValue[] = [];
    for (const value of model.values) {
      let isNew = true;
      for (const existing of deduped) {
        if (Object.is(existing, value)) {
          isNew = false;
          break;
        }
      }
      if (isNew) {
        deduped.push(value);
      }
    }
    // Return as-is if no deduplication occurred, or with new array if it did
    if (deduped.length === model.values.length) {
      return { op: filterOp, values: model.values };
    }
    return { op: filterOp, values: deduped };
  }

  // Handle between operator
  if (filterOp === "between") {
    if (!("value" in model) || !Array.isArray(model.value) || model.value.length !== 2) {
      return null;
    }
    const [first, second] = model.value;
    // Normalize null/undefined/NaN
    const firstInvalid = first === null || first === undefined || Number.isNaN(first);
    const secondInvalid = second === null || second === undefined || Number.isNaN(second);
    // Normalize empty strings
    const firstEmpty = first === "";
    const secondEmpty = second === "";

    if (firstInvalid || secondInvalid || firstEmpty || secondEmpty) {
      return null;
    }
    return { op: filterOp, value: [first, second] };
  }

  // Handle scalar operators (eq, neq, gt, gte, lt, lte, contains, startsWith, endsWith)
  if (!("value" in model)) return null;
  const scalarModel = model as Extract<ColumnFilterModel, { value?: unknown }>;
  const { value } = scalarModel;

  // Normalize undefined, null, or NaN to null
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null;
  }

  // Normalize empty string to null (for text operators)
  if (value === "") {
    return null;
  }

  // All other values are valid (including 0, false, etc.)
  return { op: filterOp, value: value as ColumnFilterValue };
};

export const getColumnFilterOperators = <TRow>({
  column,
  capabilities,
}: GetColumnFilterOperatorsInput<TRow>): readonly ColumnFilterModel["op"][] => {
  // Return empty array for view-only columns
  if (column.kind === "view-only") {
    return [];
  }

  // Return empty array when filtering is disabled
  if (!capabilities.filtering.enabled) {
    return [];
  }

  const columnDef = column.column;

  // Get valid operators for this column type from the model
  const modelValidOperators = validOperatorsByColumnType[columnDef.type];

  // Get adapter-supported operators
  const adapterOperators = capabilities.filtering.operators;

  // Get column-specific filterOperators if defined
  const columnFilterOps = columnDef.filterOperators;

  // Start with model-valid operators
  let validOps: readonly Operator[] = modelValidOperators;

  // Filter by column-specific filterOperators if present
  if (columnFilterOps !== undefined) {
    validOps = validOps.filter((op) => columnFilterOps.includes(op));
  }

  // Filter by adapter capabilities
  validOps = validOps.filter(
    (op): op is ColumnFilterModel["op"] =>
      adapterOperators.includes(op) && isColumnFilterOperator(op),
  );

  return validOps;
};
