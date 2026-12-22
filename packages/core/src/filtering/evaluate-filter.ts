import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Predicate } from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { Operator, isOperatorValidForColumnType } from "./operators";

export interface FilterContext<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities: AdapterCapabilities;
  /** Row id accessor for `id-in` nodes; without it `id-in` matches nothing (master plan §7.1). */
  getRowId?: (row: TRow) => string;
}

const comparableValue = (value: unknown): number | string | boolean | null | undefined => {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return value;
  }

  return value == null ? value : String(value);
};

const asArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const equals = (left: unknown, right: unknown): boolean =>
  Object.is(comparableValue(left), comparableValue(right));

const compare = (left: unknown, right: unknown): number | undefined => {
  const normalizedLeft = comparableValue(left);
  const normalizedRight = comparableValue(right);

  if (normalizedLeft == null || normalizedRight == null) {
    return undefined;
  }

  if (normalizedLeft < normalizedRight) {
    return -1;
  }

  if (normalizedLeft > normalizedRight) {
    return 1;
  }

  return 0;
};

const evaluatePredicateValue = (left: unknown, predicate: Predicate<unknown>): boolean => {
  const right = predicate.value;

  switch (predicate.op) {
    case Operator.Eq:
      return equals(left, right);
    case Operator.Neq:
      return !equals(left, right);
    case Operator.Gt:
      return (compare(left, right) ?? 0) > 0;
    case Operator.Gte:
      return (compare(left, right) ?? -1) >= 0;
    case Operator.Lt:
      return (compare(left, right) ?? 0) < 0;
    case Operator.Lte:
      return (compare(left, right) ?? 1) <= 0;
    case Operator.Between: {
      const [min, max] = asArray(right);
      const lower = compare(left, min);
      const upper = compare(left, max);
      return lower !== undefined && upper !== undefined && lower >= 0 && upper <= 0;
    }
    case Operator.In:
      return asArray(right).some((value) => equals(value, left));
    case Operator.NotIn:
      return !asArray(right).some((value) => equals(value, left));
    case Operator.Contains:
      if (left == null || right == null) {
        return false;
      }
      return String(left).includes(String(right));
    case Operator.StartsWith:
      if (left == null || right == null) {
        return false;
      }
      return String(left).startsWith(String(right));
    case Operator.EndsWith:
      if (left == null || right == null) {
        return false;
      }
      return String(left).endsWith(String(right));
    case Operator.IsNull:
      return left == null;
    case Operator.IsNotNull:
      return left != null;
  }
};

/**
 * The column a predicate targets: a field-backed column by field, else a derived column by id when
 * it declares `filterValue` (master plan §7.15, D-24).
 */
const findColumn = <TRow>(
  columns: readonly ColumnDef<TRow>[],
  field: string,
): ColumnDef<TRow> | undefined =>
  columns.find((column) => isFieldBackedColumn(column) && column.field === field) ??
  columns.find(
    (column) => !isFieldBackedColumn(column) && column.id === field && !!column.filterValue,
  );

/** In-memory filter value: `filterValue` when declared, else the field value (D-24). */
const filterValueOf = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  if (column.filterValue) return column.filterValue(row);
  return isFieldBackedColumn(column) ? row[column.field] : undefined;
};

const validatePredicate = <TRow>(
  predicate: Predicate<TRow>,
  context: FilterContext<TRow>,
): AdapterResult<ColumnDef<TRow>> => {
  if (!context.capabilities.filtering.enabled) {
    return err({ kind: "validation", message: "Filtering is not supported by this adapter." });
  }

  const column = findColumn(context.columns, predicate.field);
  if (!column) {
    return err({ kind: "validation", message: `Unknown filter field "${predicate.field}".` });
  }

  const allowedByColumn = column.filterOperators;
  if (allowedByColumn && !allowedByColumn.includes(predicate.op)) {
    return err({
      kind: "validation",
      message: `Operator "${predicate.op}" is not enabled for field "${predicate.field}".`,
    });
  }

  if (!context.capabilities.filtering.operators.includes(predicate.op)) {
    return err({
      kind: "validation",
      message: `Operator "${predicate.op}" is not supported by this adapter.`,
    });
  }

  if (!isOperatorValidForColumnType(column.type, predicate.op)) {
    return err({
      kind: "validation",
      message: `Operator "${predicate.op}" is not valid for ${column.type} column "${predicate.field}".`,
    });
  }

  return ok(column);
};

export const validateFilter = <TRow>(
  expression: FilterExpr<TRow> | undefined,
  context: FilterContext<TRow>,
): AdapterResult<void> => {
  if (!expression) {
    return ok(undefined);
  }

  switch (expression.kind) {
    case "and":
    case "or":
      for (const child of expression.children) {
        const result = validateFilter(child, context);
        if (!result.ok) {
          return result;
        }
      }
      return ok(undefined);
    case "not":
      return validateFilter(expression.child, context);
    case "false":
    case "id-in":
      return ok(undefined);
    case "predicate": {
      const result = validatePredicate(expression.predicate, context);
      return result.ok ? ok(undefined) : result;
    }
  }
};

const idSets = /* @__PURE__ */ new WeakMap<readonly string[], ReadonlySet<string>>();
/** An `id-in` list is tested once per row: a set, built once per list. */
const idSet = (ids: readonly string[]): ReadonlySet<string> => {
  let set = idSets.get(ids);
  if (!set) idSets.set(ids, (set = new Set(ids)));
  return set;
};

export const evaluateFilter = <TRow>(
  expression: FilterExpr<TRow> | undefined,
  row: TRow,
  context: FilterContext<TRow>,
): boolean => {
  if (!expression) {
    return true;
  }

  switch (expression.kind) {
    case "and":
      return expression.children.every((child) => evaluateFilter(child, row, context));
    case "or":
      return expression.children.some((child) => evaluateFilter(child, row, context));
    case "not":
      return !evaluateFilter(expression.child, row, context);
    case "false":
      return false;
    case "id-in":
      return context.getRowId !== undefined && idSet(expression.ids).has(context.getRowId(row));
    case "predicate": {
      const column = findColumn(context.columns, expression.predicate.field);
      if (!column) {
        return false;
      }
      return evaluatePredicateValue(
        filterValueOf(column, row),
        expression.predicate as Predicate<unknown>,
      );
    }
  }
};
