import type { AggregationClause, GroupClause } from "../adapter/query";
import {
  getColumnValue,
  isFieldBackedColumn,
  type ColumnDef,
  type Field,
} from "../columns/column-def";
import { compareGroupKeys } from "../group-tree/group-tree";
import { aggregateRows, type AggregationResult } from "./aggregate";

export type GroupChildren<TRow> =
  | { kind: "groups"; groups: readonly GroupRow<TRow>[] }
  | { kind: "rows"; rows: readonly TRow[] };

export interface GroupScopePart<TRow> {
  field: Field<TRow>;
  key: unknown;
}

export interface GroupRow<TRow> {
  kind: "group";
  id: string;
  level: number;
  field: keyof TRow & string;
  key: unknown;
  path: readonly GroupScopePart<TRow>[];
  rowCount: number;
  /** Direct child groups; set by adapters that know it for a group whose children are groups. */
  childCount?: number;
  aggregations: AggregationResult;
  children?: GroupChildren<TRow>;
}

const createGroupKeyEncoder = () => {
  const symbolIds = new Map<symbol, number>();

  return (key: unknown): string => {
    if (key === undefined) {
      return "undefined";
    }
    if (typeof key === "number" && Number.isNaN(key)) {
      return "number:NaN";
    }
    if (typeof key === "bigint") {
      return `bigint:${key.toString()}`;
    }
    if (typeof key === "symbol") {
      const globalKey = Symbol.keyFor(key);
      if (globalKey !== undefined) {
        return `symbol:global:${globalKey}`;
      }
      let id = symbolIds.get(key);
      if (id === undefined) {
        id = symbolIds.size + 1;
        symbolIds.set(key, id);
      }
      return `symbol:${key.description ?? ""}#${id}`;
    }
    if (key instanceof Date) {
      return `date:${key.toISOString()}`;
    }
    return `${typeof key}:${JSON.stringify(key)}`;
  };
};

type GroupKeyEncoder = ReturnType<typeof createGroupKeyEncoder>;

/** The key part of a public group id (`group:<field>:<key id>|...`). */
export const groupKeyId: GroupKeyEncoder = createGroupKeyEncoder();

const encodeGroupPart = (field: string, key: unknown, encodeGroupKey: GroupKeyEncoder) =>
  `${field}:${encodeGroupKey(key)}`;

const groupRowsLevel = <TRow>(
  rows: readonly TRow[],
  groupBy: readonly GroupClause<TRow>[],
  aggregations: readonly AggregationClause<TRow>[],
  columns: readonly ColumnDef<TRow>[],
  level: number,
  parentParts: readonly string[],
  parentPath: readonly GroupScopePart<TRow>[],
  encodeGroupKey: GroupKeyEncoder,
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

  const grouped = new Map<unknown, [key: unknown, rows: TRow[]]>();
  for (const row of rows) {
    const key = getColumnValue(column, row);
    // Two dates of one moment are two objects and one group. No text is like the id of an object.
    const id = key && typeof key === "object" ? `\0${encodeGroupKey(key)}` : key;
    const bucket = grouped.get(id);
    if (bucket) {
      bucket[1].push(row);
    } else {
      grouped.set(id, [key, [row]]);
    }
  }

  const entries = Array.from(grouped.values()).sort(([a], [b]) =>
    compareGroupKeys(a, b, groupClause.direction),
  );
  return entries.map(([key, groupRowsForKey]) => {
    const parts = [...parentParts, encodeGroupPart(groupClause.field, key, encodeGroupKey)];
    const path = [...parentPath, { field: groupClause.field, key }];
    const nestedGroups = groupRowsLevel(
      groupRowsForKey,
      groupBy,
      aggregations,
      columns,
      level + 1,
      parts,
      path,
      encodeGroupKey,
    );

    return {
      kind: "group",
      id: `group:${parts.join("|")}`,
      level,
      field: groupClause.field,
      key,
      path,
      rowCount: groupRowsForKey.length,
      aggregations: aggregateRows(groupRowsForKey, aggregations, columns),
      children:
        nestedGroups.length > 0
          ? { kind: "groups", groups: nestedGroups }
          : { kind: "rows", rows: groupRowsForKey },
    };
  });
};

export const groupRows = <TRow>(
  rows: readonly TRow[],
  groupBy: readonly GroupClause<TRow>[] = [],
  aggregations: readonly AggregationClause<TRow>[] = [],
  columns: readonly ColumnDef<TRow>[] = [],
): readonly GroupRow<TRow>[] =>
  groupRowsLevel(rows, groupBy, aggregations, columns, 0, [], [], createGroupKeyEncoder());
