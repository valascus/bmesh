import type { AggregationClause, GroupClause } from "../adapter/query";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { aggregateRows, type AggregationResult } from "./aggregate";

export interface GroupRow<TRow> {
  kind: "group";
  id: string;
  level: number;
  field: keyof TRow & string;
  key: unknown;
  rowCount: number;
  aggregations: AggregationResult;
  children: readonly GroupRow<TRow>[];
}

const encodeGroupKey = (key: unknown): string => {
  if (key === undefined) {
    return "undefined";
  }
  if (typeof key === "number" && Number.isNaN(key)) {
    return "number:NaN";
  }
  if (key instanceof Date) {
    return `date:${key.toISOString()}`;
  }
  return `${typeof key}:${JSON.stringify(key)}`;
};

const encodeGroupPart = (field: string, key: unknown) => `${field}:${encodeGroupKey(key)}`;

export const groupRows = <TRow>(
  rows: readonly TRow[],
  groupBy: readonly GroupClause<TRow>[] = [],
  aggregations: readonly AggregationClause<TRow>[] = [],
  columns: readonly ColumnDef<TRow>[] = [],
  level = 0,
  parentParts: readonly string[] = [],
): readonly GroupRow<TRow>[] => {
  const groupClause = groupBy[level];
  if (!groupClause) {
    return [];
  }

  const column = columns.find(
    (entry) => isFieldBackedColumn(entry) && entry.field === groupClause.field,
  );
  if (!column) {
    return [];
  }

  const grouped = new Map<unknown, TRow[]>();
  for (const row of rows) {
    const key = getColumnValue(column, row);
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(row);
    } else {
      grouped.set(key, [row]);
    }
  }

  return Array.from(grouped.entries()).map(([key, groupRowsForKey]) => {
    const parts = [...parentParts, encodeGroupPart(groupClause.field, key)];
    return {
      kind: "group",
      id: `group:${parts.join("|")}`,
      level,
      field: groupClause.field,
      key,
      rowCount: groupRowsForKey.length,
      aggregations: aggregateRows(groupRowsForKey, aggregations, columns),
      children: groupRows(groupRowsForKey, groupBy, aggregations, columns, level + 1, parts),
    };
  });
};
