import type { AggregationClause } from "../adapter/query";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

export type AggregationValue = number | string | boolean | Date | null;
export type AggregationResult = Record<string, AggregationValue>;

const numeric = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

const comparable = (value: unknown): number | string | boolean | undefined => {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  return undefined;
};

export const aggregateRows = <TRow>(
  rows: readonly TRow[],
  aggregations: readonly AggregationClause<TRow>[] = [],
  columns: readonly ColumnDef<TRow>[] = [],
): AggregationResult => {
  const byField = new Map(columns.filter(isFieldBackedColumn).map((column) => [column.field, column]));
  const result: AggregationResult = {};

  for (const aggregation of aggregations) {
    if (aggregation.function === "count") {
      result[aggregation.as] = rows.length;
      continue;
    }

    const column = aggregation.field ? byField.get(aggregation.field) : undefined;
    if (!column) {
      result[aggregation.as] = null;
      continue;
    }

    const values = rows.map((row) => getColumnValue(column, row)).filter((value) => value != null);

    if (aggregation.function === "sum" || aggregation.function === "avg") {
      const numbers = values.map(numeric).filter((value): value is number => value !== undefined);
      const sum = numbers.reduce((acc, value) => acc + value, 0);
      result[aggregation.as] = aggregation.function === "sum" ? sum : numbers.length === 0 ? null : sum / numbers.length;
      continue;
    }

    const comparableValues = values
      .map((value) => ({ original: value, comparable: comparable(value) }))
      .filter((entry): entry is { original: unknown; comparable: number | string | boolean } => entry.comparable !== undefined);

    if (comparableValues.length === 0) {
      result[aggregation.as] = null;
      continue;
    }

    const sorted = comparableValues.toSorted((left, right) =>
      left.comparable < right.comparable ? -1 : left.comparable > right.comparable ? 1 : 0,
    );
    const selected = aggregation.function === "min" ? sorted[0] : sorted.at(-1);
    result[aggregation.as] = selected?.original instanceof Date ? selected.original : (selected?.original as AggregationValue);
  }

  return result;
};
