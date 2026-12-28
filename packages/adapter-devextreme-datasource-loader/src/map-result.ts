import {
  buildGroupRows,
  decodeOffsetCursor,
  encodeOffsetCursor,
  resolveCursorWindow,
  type GroupNode,
} from "@bmesh/adapter-kit";
import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type AggregateValue,
  type AggregationClause,
  type AggregationValue,
  type GetRowsResponse,
  type GetRowsResponseBase,
  type GroupClause,
  type Query,
} from "@bmesh/core";
import { isGroupItem, type GroupItem, type LoadResultObject } from "./load-options";

/**
 * Re-key a `GroupItem.summary` positional array onto a `GroupNode.aggregations`
 * record using the request's aggregation `as` names. The DevExtreme server echoes
 * summaries in `groupSummary` request order, so position `i` maps to the i-th
 * requested aggregation. A length mismatch is an adapter contract violation.
 */
const summaryToAggregations = <TRow>(
  summary: readonly (number | string | boolean | null)[] | undefined,
  aggregations: readonly AggregationClause<TRow>[],
): AdapterResult<Record<string, AggregationValue>> => {
  const result: Record<string, AggregationValue> = {};
  if (aggregations.length === 0) {
    return ok(result);
  }
  if (!summary || summary.length !== aggregations.length) {
    return err(
      gridError(
        "adapter",
        `GroupItem.summary length (${summary?.length ?? 0}) does not match requested aggregations (${aggregations.length}).`,
      ),
    );
  }
  for (let index = 0; index < aggregations.length; index += 1) {
    const clause = aggregations[index]!;
    result[clause.as] = toScalarAggregation(summary[index]);
  }
  return ok(result);
};

/**
 * Coerce a wire `summary` cell to an {@link AggregationValue}. A well-behaved
 * DevExtreme backend only echoes scalars, but the value comes off an untyped HTTP
 * body, so any non-scalar (object/array) is treated as a missing aggregate (null).
 */
const toScalarAggregation = (value: unknown): AggregationValue => {
  if (value === null || value === undefined) return null;
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    value instanceof Date
  ) {
    return value;
  }
  return null;
};

/**
 * Best-effort leaf-row count for a group whose own `count` is absent. Summing
 * `items.length` is wrong for a multi-level group (it counts child *groups*, not
 * leaf rows), so recurse into nested groups and sum their counts; a flat
 * (leaf-row) items array contributes its own length.
 */
const leafRowCount = (item: GroupItem): number => {
  if (item.count !== undefined) return item.count;
  if (item.items === null) return 0;
  if (item.items.every(isGroupItem)) {
    return (item.items as readonly GroupItem[]).reduce(
      (total, child) => total + leafRowCount(child),
      0,
    );
  }
  return item.items.length;
};

const toGroupNode = <TRow>(
  item: GroupItem,
  groupBy: readonly GroupClause<TRow>[],
  aggregations: readonly AggregationClause<TRow>[],
  level: number,
): AdapterResult<GroupNode> => {
  const clause = groupBy[level];
  if (!clause) {
    return err(
      gridError("adapter", `Received a grouped item beyond the requested group depth (${level}).`),
    );
  }

  const aggregationsResult = summaryToAggregations(item.summary, aggregations);
  if (!aggregationsResult.ok) {
    return aggregationsResult;
  }

  const node: GroupNode = {
    field: String(clause.field),
    key: item.key,
    rowCount: leafRowCount(item),
    aggregations: aggregationsResult.value,
  };

  if (item.items !== null && item.items.length > 0) {
    if (item.items.every(isGroupItem)) {
      const children: GroupNode[] = [];
      for (const child of item.items as readonly GroupItem[]) {
        const mappedChild = toGroupNode<TRow>(child, groupBy, aggregations, level + 1);
        if (!mappedChild.ok) {
          return mappedChild;
        }
        children.push(mappedChild.value);
      }
      node.children = children;
    } else {
      node.rows = item.items as readonly unknown[];
    }
  }

  return ok(node);
};

/**
 * The cursors of a page that was asked for with one, as `translateQuery` reads them. `total`: of the rows or
 * the top groups; without it a full page has a next one. An empty page has none, so a walk ends.
 */
const cursorsOf = <TRow>(
  { range }: Query<TRow>,
  length: number,
  total: number | undefined,
): Pick<GetRowsResponseBase<TRow>, "nextCursor" | "prevCursor"> => {
  if (range.kind !== "cursor") return {};
  const window = resolveCursorWindow(range, decodeOffsetCursor);
  if (!window.ok) return {};
  const { skip, take } = window.value;
  const end = skip + length;
  const isMore = total !== undefined && total >= 0 ? end < total : length >= take;
  return {
    ...(length > 0 && isMore && { nextCursor: encodeOffsetCursor(end) }),
    ...(skip > 0 && { prevCursor: encodeOffsetCursor(skip) }),
  };
};

/**
 * Map a DevExtreme {@link LoadResultObject} into a core {@link GetRowsResponse}.
 * The `summary` of the answer are the sums over all rows (`totalSummary`). Flat results become a flat response
 * with the leaf `totalCount`; grouped results become a grouped response carrying both the leaf `totalCount` and the top-level
 * `groupCount` (T0.9), with each `GroupItem.summary` re-keyed onto the requested
 * aggregation `as` names and the tree handed to the kit's `buildGroupRows` for
 * consistent ids/levels/paths.
 */
export const mapResult = <TRow>(
  result: LoadResultObject,
  query: Query<TRow>,
): AdapterResult<GetRowsResponse<TRow>> => {
  if (!Array.isArray((result as LoadResultObject | null)?.data)) {
    return err(gridError("adapter", "The answer is no LoadResult: it has no `data`.", result));
  }
  const grouped = !!query.groupBy?.length;
  let aggregates: Record<string, AggregateValue> | undefined;
  if (query.aggregations?.length && result.summary) {
    const sums = summaryToAggregations(result.summary, query.aggregations);
    if (!sums.ok) return sums;
    aggregates = sums.value as Record<string, AggregateValue>;
  }

  /** What an answer has beside its rows or groups. */
  const base: Omit<GetRowsResponseBase<TRow>, "totalCount" | "groupCount"> = {
    ...cursorsOf(query, result.data.length, grouped ? result.groupCount : result.totalCount),
    ...(result.pinnedTop && { pinnedTop: result.pinnedTop as readonly TRow[] }),
    ...(result.pinnedBottom && { pinnedBottom: result.pinnedBottom as readonly TRow[] }),
  };

  if (grouped && query.groupBy) {
    const aggregations = query.aggregations ?? [];
    const nodes: GroupNode[] = [];
    for (const item of result.data) {
      if (!isGroupItem(item)) {
        return err(
          gridError(
            "adapter",
            "Expected a grouped LoadResult but received a flat data item.",
            item,
          ),
        );
      }
      const node = toGroupNode<TRow>(item, query.groupBy, aggregations, 0);
      if (!node.ok) {
        return node;
      }
      nodes.push(node.value);
    }

    const aggregationKeys = aggregations.map((clause) => clause.as);
    const groups = buildGroupRows<TRow>(nodes, aggregationKeys);
    const response: GetRowsResponse<TRow> = { kind: "grouped", groups, ...base };
    if (aggregates) response.aggregates = aggregates;
    if (typeof result.totalCount === "number") response.totalCount = result.totalCount;
    if (typeof result.groupCount === "number") response.groupCount = result.groupCount;
    return ok(response);
  }

  const response: GetRowsResponse<TRow> = {
    kind: "flat",
    rows: result.data as readonly TRow[],
    ...base,
  };
  if (aggregates) response.aggregates = aggregates;
  if (typeof result.totalCount === "number") response.totalCount = result.totalCount;
  return ok(response);
};
