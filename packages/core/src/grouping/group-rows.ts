import type { AggregationClause, GroupClause } from "../adapter/query";
import {
  isFieldBackedColumn,
  type ColumnDef,
  type Field,
  type FieldBackedColumnDef,
} from "../columns/column-def";
import { compareGroupKeys } from "../group-tree/group-tree";
import { groupKeyReader } from "../values/read-value";
import { aggregateRows, type AggregationResult } from "./aggregate";

export type GroupChildren<TRow> =
  | { kind: "groups"; groups: readonly GroupRow<TRow>[] }
  | { kind: "rows"; rows: readonly TRow[] };

export interface GroupScopePart<TRow> {
  field: Field<TRow>;
  /**
   * What an `eq` on the field finds the rows of the group with (INV-22). Of rows in memory: the value that
   * the filter compares, in one form for all that are equal to it. Of a server: what the server sent.
   */
  key: unknown;
}

export interface GroupRow<TRow> {
  kind: "group";
  id: string;
  level: number;
  field: keyof TRow & string;
  /** What the user sees: of rows in memory the value of the first row. The last part of `path` says which group it is. */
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

/** The column that the rows are grouped by: the one that a filter on this field compares. */
export const groupColumnOf = <TRow>(
  columns: readonly ColumnDef<TRow>[],
  field: string,
): FieldBackedColumnDef<TRow> | undefined =>
  columns.find(
    (column): column is FieldBackedColumnDef<TRow> =>
      isFieldBackedColumn(column) && column.field === field,
  );

interface Level<TRow> {
  readonly clause: GroupClause<TRow>;
  readonly column: FieldBackedColumnDef<TRow>;
  readonly readKey: (value: unknown) => unknown;
}

interface Bucket<TRow> {
  readonly key: unknown;
  /** The value of its first row: what the user sees. */
  readonly label: unknown;
  readonly rows: TRow[];
}

/** The rows of each key. Many rows have the same value: a key is made once for each value. */
const bucketsOf = <TRow>(
  rows: readonly TRow[],
  { column, readKey }: Level<TRow>,
  encodeGroupKey: GroupKeyEncoder,
): Bucket<TRow>[] => {
  const buckets: Bucket<TRow>[] = [];
  /** By key and by the values that have it. The key of a key is that key, so the two do not mix. */
  const byValue = new Map<unknown, Bucket<TRow>>();
  const { field, filterValue } = column;
  for (const row of rows) {
    const value = filterValue ? filterValue(row) : row[field];
    let bucket = byValue.get(value);
    if (!bucket) {
      const key = readKey(value);
      // Two objects that say the same are one group. No text is like the id of an object.
      const id = key && typeof key === "object" ? `\0${encodeGroupKey(key)}` : key;
      bucket = byValue.get(id);
      if (!bucket) {
        bucket = { key, label: row[field], rows: [] };
        buckets.push(bucket);
        byValue.set(id, bucket);
      }
      if (id !== value && typeof value !== "object") byValue.set(value, bucket);
    }
    bucket.rows.push(row);
  }
  return buckets;
};

const groupRowsLevel = <TRow>(
  rows: readonly TRow[],
  levels: readonly Level<TRow>[],
  aggregations: readonly AggregationClause<TRow>[],
  columns: readonly ColumnDef<TRow>[],
  level: number,
  parentParts: readonly string[],
  parentPath: readonly GroupScopePart<TRow>[],
  encodeGroupKey: GroupKeyEncoder,
): readonly GroupRow<TRow>[] => {
  const own = levels[level];
  if (!own) return [];
  const { field, direction } = own.clause;
  const buckets = bucketsOf(rows, own, encodeGroupKey).sort((a, b) =>
    compareGroupKeys(a.label, b.label, direction),
  );
  return buckets.map(({ key, label, rows: inside }) => {
    const parts = [...parentParts, encodeGroupPart(field, key, encodeGroupKey)];
    const path = [...parentPath, { field, key }];
    const nestedGroups = groupRowsLevel(
      inside,
      levels,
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
      field,
      key: label,
      path,
      rowCount: inside.length,
      aggregations: aggregateRows(inside, aggregations, columns),
      children:
        nestedGroups.length > 0
          ? { kind: "groups", groups: nestedGroups }
          : { kind: "rows", rows: inside },
    };
  });
};

export const groupRows = <TRow>(
  rows: readonly TRow[],
  groupBy: readonly GroupClause<TRow>[] = [],
  aggregations: readonly AggregationClause<TRow>[] = [],
  columns: readonly ColumnDef<TRow>[] = [],
): readonly GroupRow<TRow>[] => {
  const levels: Level<TRow>[] = [];
  for (const clause of groupBy) {
    const column = groupColumnOf(columns, clause.field);
    // Without its column a level has no groups, and neither has one below it.
    if (!column) break;
    levels.push({ clause, column, readKey: groupKeyReader(column) });
  }
  return groupRowsLevel(rows, levels, aggregations, columns, 0, [], [], createGroupKeyEncoder());
};
