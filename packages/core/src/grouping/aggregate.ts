import type { AggregationClause } from "../adapter/query";
import type { DimensionedAggregate } from "../aggregates/aggregates";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { aggregateByDimension } from "./aggregate-by-dimension";

export type AggregationValue = number | string | boolean | Date | null;
/**
 * Aggregates keyed by `AggregationClause.as`: a scalar, or a per-dimension list when the clause
 * has `by` (master plan §7.10, D-20).
 */
export type AggregationResult = Record<string, AggregationValue | readonly DimensionedAggregate[]>;

/** What `min` and `max` compare; undefined for a value without an order. */
const comparable = (value: unknown): number | string | boolean | undefined =>
  value instanceof Date
    ? value.getTime()
    : ["number", "string", "boolean"].includes(typeof value)
      ? (value as number)
      : undefined;

export const aggregateRows = <TRow>(
  rows: readonly TRow[],
  aggregations: readonly AggregationClause<TRow>[] = [],
  columns: readonly ColumnDef<TRow>[] = [],
): AggregationResult => {
  const result: AggregationResult = {};
  for (const aggregation of aggregations) {
    const { as, by, field, function: fn } = aggregation;
    const column = columns.find((own) => isFieldBackedColumn(own) && own.field === field);
    if (by !== undefined) result[as] = aggregateByDimension(rows, aggregation, columns);
    else if (fn === "count") result[as] = rows.length;
    else if (!column) result[as] = null;
    else if (fn === "sum" || fn === "avg") {
      // One amount for all rows; as a list of one when it is not known.
      const own = aggregateByDimension(rows, { ...aggregation, by: [] }, columns);
      result[as] = own[0]?.unknown ? own : (own[0]?.value ?? null);
    } else {
      let best: unknown = null;
      for (const row of rows) {
        const value = getColumnValue(column, row);
        const [own, other] = [comparable(value), comparable(best)];
        if (own === undefined) continue;
        if (other === undefined || (fn === "min" ? own < other : own > other)) best = value;
      }
      result[as] = best as AggregationValue;
    }
  }
  return result;
};
