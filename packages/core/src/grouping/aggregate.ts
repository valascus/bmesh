import type { AggregationClause } from "../adapter/query";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

export type AggregationValue = number | string | boolean | Date | null;
export type AggregationResult = Record<string, AggregationValue>;

const numeric = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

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
  const byField = new Map(
    columns.filter(isFieldBackedColumn).map((column) => [column.field, column]),
  );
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

    const values: unknown[] = rows
      .map((row) => getColumnValue(column, row))
      .filter((value) => value != null);

    if (aggregation.function === "sum" || aggregation.function === "avg") {
      const numbers = values.map(numeric).filter((value): value is number => value !== undefined);
      const sum = numbers.reduce((acc, value) => acc + value, 0);
      result[aggregation.as] =
        numbers.length === 0 ? null : aggregation.function === "sum" ? sum : sum / numbers.length;
      continue;
    }

    let selected: { original: unknown; comparable: number | string | boolean } | undefined;
    for (const value of values) {
      const comparableCandidate = comparable(value);
      if (comparableCandidate === undefined) {
        continue;
      }
      if (
        !selected ||
        (aggregation.function === "min"
          ? comparableCandidate < selected.comparable
          : comparableCandidate > selected.comparable)
      ) {
        selected = { original: value, comparable: comparableCandidate };
      }
    }

    if (!selected) {
      result[aggregation.as] = null;
      continue;
    }

    result[aggregation.as] =
      selected?.original instanceof Date
        ? selected.original
        : (selected?.original as AggregationValue);
  }

  return result;
};
