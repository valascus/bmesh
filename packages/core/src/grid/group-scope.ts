import { invalid, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, GroupClause, Query, Range } from "../adapter/query";
import type { Field } from "../columns/column-def";
import type { GroupRow, GroupScopePart } from "../grouping/group-rows";
import { filterMisfit, partMisfit } from "../query/check-query";
import type { GridContext, QueryController } from "./internal/seams";

type PathContext<TRow> = Pick<GridContext<TRow>, "adapter" | "capabilities" | "schema">;

/**
 * Why the path of a group cannot be sent as a filter that finds exactly its rows (INV-22): then the group
 * cannot be ticked, and it opens only with children that the adapter brings itself. Undefined when it can.
 */
export const pathMisfit = <TRow>(
  path: readonly { readonly field: unknown; readonly key: unknown }[],
  ctx: PathContext<TRow>,
): string | undefined => {
  const capabilities = ctx.capabilities();
  if (capabilities.grouping.pathIsFilter === false) {
    return 'The adapter declares "capabilities.grouping.pathIsFilter: false".';
  }
  const { local } = ctx.adapter();
  const target = { columns: ctx.schema(), capabilities, ...(local && { local }) };
  for (const { field, key } of path) {
    if (typeof key === "symbol" || (key && typeof key === "object" && !(key instanceof Date))) {
      return `No filter finds an object in "${String(field)}".`;
    }
    const predicate = { field: field as Field<TRow>, op: "eq", value: key } as const;
    // What an adapter in memory gets does not have to be written down.
    const misfit = (local ? partMisfit : filterMisfit)({ kind: "predicate", predicate }, target);
    if (misfit) return misfit.message;
  }
  return undefined;
};

export const buildGroupScopeFilter = <TRow>(
  original: FilterExpr<TRow> | undefined,
  path: readonly GroupScopePart<TRow>[],
): AdapterResult<FilterExpr<TRow> | undefined> => {
  const predicates: FilterExpr<TRow>[] = [];
  for (const part of path) {
    if (part.key === undefined) {
      return invalid(
        `Cannot build a scoped group query for undefined key on field "${String(part.field)}".`,
      );
    }
    predicates.push({
      kind: "predicate",
      predicate: { field: part.field, op: "eq", value: part.key },
    });
  }
  if (predicates.length === 0) return ok(original);
  if (!original)
    return ok(predicates.length === 1 ? predicates[0] : { kind: "and", children: predicates });
  return ok({ kind: "and", children: [original, ...predicates] });
};

export const remainingGroupClauses = <TRow>(
  groupBy: readonly GroupClause<TRow>[] | undefined,
  expandedLevel: number,
): readonly GroupClause<TRow>[] => (groupBy ?? []).slice(expandedLevel + 1);

/** The `getRows` form of a request for the children of a group: the path in the filter, the remaining levels. */
export const scopedGroupQuery = <TRow>(
  query: Pick<QueryController<TRow>, "committed" | "toQuery">,
  group: Pick<GroupRow<TRow>, "path" | "level">,
  range: Range,
  ctx: PathContext<TRow>,
): AdapterResult<Query<TRow>> => {
  const misfit = pathMisfit(group.path, ctx);
  if (misfit) return invalid(misfit);
  const { filter: own, groupBy } = query.committed();
  const filter = buildGroupScopeFilter(own, group.path);
  if (!filter.ok) return filter;
  const child: Query<TRow> = {
    ...query.toQuery(range),
    groupBy: remainingGroupClauses(groupBy, group.level),
  };
  if (filter.value !== undefined) child.filter = filter.value;
  return ok(child);
};
