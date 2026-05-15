import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Predicate } from "../adapter/query";
import {
  getColumnValue,
  isFieldBackedColumn,
  type ColumnDef,
  type FieldBackedColumnDef,
} from "../columns/column-def";
import { Operator, isOperatorValidForColumnType } from "./operators";

export interface FilterContext<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities: AdapterCapabilities;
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

const evaluatePredicateValue = (left: unknown, predicate: Predicate<unknown>): boolean => {
  const right = predicate.value;

  switch (predicate.op) {
    case Operator.Eq:
      return Object.is(left, right);
    case Operator.Neq:
      return !Object.is(left, right);
    case Operator.Gt:
      return comparableValue(left) > comparableValue(right);
    case Operator.Gte:
      return comparableValue(left) >= comparableValue(right);
    case Operator.Lt:
      return comparableValue(left) < comparableValue(right);
    case Operator.Lte:
      return comparableValue(left) <= comparableValue(right);
    case Operator.Between: {
      const [min, max] = asArray(right);
      return comparableValue(left) >= comparableValue(min) && comparableValue(left) <= comparableValue(max);
    }
    case Operator.In:
      return asArray(right).some((value) => Object.is(value, left));
    case Operator.NotIn:
      return !asArray(right).some((value) => Object.is(value, left));
    case Operator.Contains:
      return String(left ?? "").includes(String(right ?? ""));
    case Operator.StartsWith:
      return String(left ?? "").startsWith(String(right ?? ""));
    case Operator.EndsWith:
      return String(left ?? "").endsWith(String(right ?? ""));
    case Operator.IsNull:
      return left == null;
    case Operator.IsNotNull:
      return left != null;
  }
};

const findColumn = <TRow>(
  columns: readonly ColumnDef<TRow>[],
  field: keyof TRow & string,
): FieldBackedColumnDef<TRow> | undefined =>
  columns.find((column): column is FieldBackedColumnDef<TRow> => isFieldBackedColumn(column) && column.field === field);

const validatePredicate = <TRow>(
  predicate: Predicate<TRow>,
  context: FilterContext<TRow>,
): AdapterResult<FieldBackedColumnDef<TRow>> => {
  if (!context.capabilities.filtering.enabled) {
    return err({ kind: "validation", message: "Filtering is not supported by this adapter." });
  }

  const column = findColumn(context.columns, predicate.field);
  if (!column) {
    return err({ kind: "validation", message: `Unknown filter field "${predicate.field}".` });
  }

  const allowedByColumn = column.filterOperators ?? undefined;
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
    case "predicate": {
      const result = validatePredicate(expression.predicate, context);
      return result.ok ? ok(undefined) : result;
    }
  }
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
    case "predicate": {
      const column = findColumn(context.columns, expression.predicate.field);
      if (!column) {
        return false;
      }
      return evaluatePredicateValue(getColumnValue(column, row), expression.predicate as Predicate<unknown>);
    }
  }
};
