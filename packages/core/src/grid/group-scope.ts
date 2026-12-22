import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, GroupClause, Query, Range } from "../adapter/query";
import type { GroupRow, GroupScopePart } from "../grouping/group-rows";
import type { QueryController } from "./internal/seams";

export const buildGroupScopeFilter = <TRow>(
  original: FilterExpr<TRow> | undefined,
  path: readonly GroupScopePart<TRow>[],
): AdapterResult<FilterExpr<TRow> | undefined> => {
  const predicates: FilterExpr<TRow>[] = [];
  for (const part of path) {
    if (part.key === undefined) {
      return err(
        gridError(
          "validation",
          `Cannot build a scoped group query for undefined key on field "${String(part.field)}".`,
        ),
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
): AdapterResult<Query<TRow>> => {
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
