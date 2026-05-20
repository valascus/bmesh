import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, GroupClause } from "../adapter/query";
import type { GroupScopePart } from "../grouping/group-rows";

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
