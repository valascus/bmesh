import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Predicate } from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { compareAmounts, dayOf, isAmountType, isOfClock, valueReader } from "../values/read-value";
import { Operator, isOperatorValidForColumnType } from "./operators";

export interface FilterContext<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities: AdapterCapabilities;
  /** Row id accessor for `id-in` nodes; without it `id-in` matches nothing (master plan §7.1). */
  getRowId?: (row: TRow) => string;
}

/** How the value of a row may stand to the one of the filter. */
const SIGNS = { gt: [1], gte: [1, 0], lt: [-1], lte: [-1, 0] } as const;

/** What a predicate asks of the value of a row. Its own values are read once. */
const testOf = (
  { op, value: right }: Predicate<unknown>,
  column: Parameters<typeof valueReader>[0],
): ((value: unknown) => boolean) => {
  const read = valueReader(column, isOfClock(right));
  const isAmount = isAmountType(column.type);
  const isDate = column.type === "date";

  /**
   * How a value that was read stands to this one: below, at or above 0, and NaN when the two do not
   * compare. A day is about the day that the cell shows.
   */
  const against = (operand: unknown) => {
    const isDay = isDate && (operand as string | null)?.length === 10;
    const dated = (value: unknown) => (isDay && typeof value === "number" ? dayOf(value) : value);
    const own = dated(read(operand));
    const order = (value: unknown): number => {
      const cell = dated(value);
      const [left, type] = [typeof cell, typeof own];
      // Text that is still text here is no amount, such as "1,000", and no date.
      if (cell == null || own == null || (isDate && left !== type)) return Number.NaN;
      if (isAmount && (left === "string" || type === "string")) return Number.NaN;
      if (left === "object" || type === "object") return compareAmounts(cell, own);
      return cell < own ? -1 : cell > own ? 1 : cell <= own ? 0 : Number.NaN;
    };
    const equals = (value: unknown): boolean =>
      Object.is(dated(value), own) || (isAmount && order(value) === 0);
    return { order, equals };
  };

  const list: readonly unknown[] = Array.isArray(right) ? right : [];
  const isAny = (operands: readonly unknown[], isWanted: boolean) => {
    const all = operands.map(against);
    return (value: unknown): boolean => {
      const own = read(value);
      return all.some(({ equals }) => equals(own)) === isWanted;
    };
  };
  switch (op) {
    case Operator.Eq:
    case Operator.Neq:
      return isAny([right], op === Operator.Eq);
    case Operator.In:
    case Operator.NotIn:
      return isAny(list, op === Operator.In);
    case Operator.Contains:
    case Operator.StartsWith:
    case Operator.EndsWith: {
      // Upper and lower case are the same, as in the search (R-PRO-36).
      const how = op === Operator.Contains ? "includes" : op;
      const text = String(right).toLowerCase();
      return (value) => value != null && right != null && String(value).toLowerCase()[how](text);
    }
    case Operator.IsNull:
      return (value) => value == null;
    case Operator.IsNotNull:
      return (value) => value != null;
    case Operator.Between: {
      const [lower, upper] = [against(list[0]).order, against(list[1]).order];
      return (value) => {
        const own = read(value);
        return lower(own) >= 0 && upper(own) <= 0;
      };
    }
    default: {
      const { order } = against(right);
      const signs: readonly number[] = SIGNS[op];
      return (value) => signs.includes(Math.sign(order(read(value))));
    }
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

type RowTest<TRow> = (row: TRow) => boolean;

/** A filter as one function of a row, for many rows. */
export const rowTest = <TRow>(
  expression: FilterExpr<TRow>,
  context: Pick<FilterContext<TRow>, "columns" | "getRowId">,
): RowTest<TRow> => {
  switch (expression.kind) {
    case "and": {
      const tests = expression.children.map((child) => rowTest(child, context));
      return (row) => tests.every((test) => test(row));
    }
    case "or": {
      const tests = expression.children.map((child) => rowTest(child, context));
      return (row) => tests.some((test) => test(row));
    }
    case "not": {
      const test = rowTest(expression.child, context);
      return (row) => !test(row);
    }
    case "false":
      return () => false;
    case "id-in": {
      const { getRowId } = context;
      const ids = new Set(expression.ids);
      return (row) => getRowId !== undefined && ids.has(getRowId(row));
    }
    case "predicate": {
      const column = findColumn(context.columns, expression.predicate.field);
      if (!column) return () => false;
      const test = testOf(expression.predicate as Predicate<unknown>, column);
      return (row) => test(filterValueOf(column, row));
    }
  }
};

interface Compiled {
  readonly columns: unknown;
  readonly getRowId: unknown;
  readonly test: RowTest<never>;
}
const compiled = /* @__PURE__ */ new WeakMap<object, Compiled>();

/** Whether a row matches. A filter that is asked again with the same columns is read once. */
export const evaluateFilter = <TRow>(
  expression: FilterExpr<TRow> | undefined,
  row: TRow,
  { columns, getRowId }: FilterContext<TRow>,
): boolean => {
  if (!expression) return true;
  let own = compiled.get(expression);
  if (own?.columns !== columns || own.getRowId !== getRowId) {
    own = {
      columns,
      getRowId,
      test: rowTest(expression, { columns, ...(getRowId && { getRowId }) }),
    };
    compiled.set(expression, own);
  }
  return (own.test as RowTest<TRow>)(row);
};
