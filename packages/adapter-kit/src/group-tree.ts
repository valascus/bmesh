import type {
  AggregationResult,
  AggregationValue,
  GroupChildren,
  GroupRow,
  GroupScopePart,
} from "@hbfs-grid/core";

/**
 * A server-emitted group node. Mirrors the shape `@hbfs-grid/core` projects but is
 * declared locally so adapter authors can hand the kit a plain tree without
 * importing the internal `GroupRow` constructors.
 */
export interface GroupNode {
  field: string;
  key: unknown;
  rowCount: number;
  aggregations?: Record<string, AggregationValue>;
  children?: readonly GroupNode[];
  rows?: readonly unknown[];
}

/**
 * Encode a single group key. Matches `@hbfs-grid/core`'s `group-rows.ts` encoder for
 * `undefined`, `NaN`, `bigint`, `Date`, and primitive keys. Adapters that emit
 * exotic keys (e.g. unregistered symbols) must pre-stringify them; the kit does
 * not reproduce the per-encoder symbol-id counter.
 */
const encodeKey = (key: unknown): string => {
  if (key === undefined) return "undefined";
  if (typeof key === "number" && Number.isNaN(key)) return "number:NaN";
  if (typeof key === "bigint") return `bigint:${key.toString()}`;
  if (key instanceof Date) return `date:${key.toISOString()}`;
  return `${typeof key}:${JSON.stringify(key)}`;
};

const encodePart = (field: string, key: unknown): string => `${field}:${encodeKey(key)}`;

const resolveAggregations = (
  raw: Record<string, AggregationValue> | undefined,
  aggregationKeys: readonly string[],
): AggregationResult => {
  const result: AggregationResult = {};
  for (const key of aggregationKeys) {
    result[key] =
      raw && Object.prototype.hasOwnProperty.call(raw, key) ? (raw[key] as AggregationValue) : null;
  }
  return result;
};

const buildLevel = <TRow>(
  nodes: readonly GroupNode[],
  aggregationKeys: readonly string[],
  level: number,
  parentParts: readonly string[],
  parentPath: readonly GroupScopePart<TRow>[],
): readonly GroupRow<TRow>[] =>
  nodes.map((node) => {
    const parts = [...parentParts, encodePart(node.field, node.key)];
    const path: readonly GroupScopePart<TRow>[] = [
      ...parentPath,
      { field: node.field as GroupScopePart<TRow>["field"], key: node.key },
    ];

    let children: GroupChildren<TRow> | undefined;
    if (node.children && node.children.length > 0) {
      children = {
        kind: "groups",
        groups: buildLevel<TRow>(node.children, aggregationKeys, level + 1, parts, path),
      };
    } else if (node.rows) {
      children = { kind: "rows", rows: node.rows as readonly TRow[] };
    }

    const groupRow: GroupRow<TRow> = {
      kind: "group",
      id: `group:${parts.join("|")}`,
      level,
      field: node.field as GroupRow<TRow>["field"],
      key: node.key,
      path,
      rowCount: node.rowCount,
      aggregations: resolveAggregations(node.aggregations, aggregationKeys),
    };
    if (children) {
      groupRow.children = children;
    }
    return groupRow;
  });

/**
 * Reconstruct an adapter's server group tree into the core {@link GroupRow}
 * projection, assigning levels, composite ids (matching `@hbfs-grid/core`'s encoder
 * for primitive keys), paths, and aggregation records keyed by the requested
 * aggregation `as` names.
 */
export const buildGroupRows = <TRow>(
  nodes: readonly GroupNode[],
  aggregationKeys: readonly string[],
): readonly GroupRow<TRow>[] => buildLevel<TRow>(nodes, aggregationKeys, 0, [], []);
