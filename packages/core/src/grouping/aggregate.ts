import type { AggregationClause } from "../adapter/query";
import type { DimensionedAggregate } from "../aggregates/aggregates";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { compareSortKeys, sortKeyReader, type SortKey } from "../values/column-values-model";
import { isAmountType } from "../values/read-value";
import { aggregateByDimension } from "./aggregate-by-dimension";

export type AggregationValue = number | string | boolean | Date | null;
/**
 * Aggregates keyed by `AggregationClause.as`: a scalar, or a per-dimension list when the clause
 * has `by` (master plan §7.10, D-20).
 */
export type AggregationResult = Record<string, AggregationValue | readonly DimensionedAggregate[]>;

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
    else {
      const isOutermost = fn === "min" || fn === "max";
      const keyOf = sortKeyReader(column);
      let best: unknown = null;
      let bestKey: SortKey = null;
      let isKnown = isOutermost;
      for (const row of isOutermost ? rows : []) {
        const value = getColumnValue(column, row);
        // Other objects have no order.
        const key = typeof value === "object" && !(value instanceof Date) ? null : keyOf(value);
        if (typeof key === "string" && isAmountType(column.type)) isKnown = false;
        // Empty values are last in both directions.
        if (compareSortKeys(key, bestKey, fn === "min" ? "asc" : "desc") < 0) {
          [best, bestKey] = [value, key];
        }
      }
      // One amount for all rows; as a list of one when it is not known.
      const [own] = isKnown ? [] : aggregateByDimension(rows, { ...aggregation, by: [] }, columns);
      result[as] = own?.unknown ? [own] : ((own?.value ?? best) as AggregationValue);
    }
  }
  return result;
};
