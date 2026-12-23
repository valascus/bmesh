import type { Query } from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { deepValueEquals } from "../grid/state-codec";
import { programmaticFilterFieldIds } from "../query/state-refs";
import type { LivePatch } from "./patch";

/** The fields that a query names, each with the part that does. Made once per query. */
export interface QueryNames {
  readonly parts: ReadonlyMap<string, QueryFacet>;
  /** Those that say which rows match, or in which group they are. */
  readonly counting: ReadonlyMap<string, QueryFacet>;
  /** This part may read any field, and the grid cannot see which: all of them count as named. */
  readonly every: QueryFacet | undefined;
}

export const queryNames = <TRow>(
  query: Omit<Query<TRow>, "range">,
  columns: readonly ColumnDef<TRow>[],
  /** The sums of a flat view are no part of its rows. */
  withSums = !!query.groupBy?.length,
): QueryNames => {
  const { filter, search, params = {}, computedColumns, groupBy = [], sort = [] } = query;
  let every: QueryFacet | undefined = search?.text.trim()
    ? "search"
    : Object.keys(params).length > 0
      ? "params"
      : computedColumns?.length
        ? "computedColumns"
        : undefined;
  const parts = new Map<string, QueryFacet>();
  const add = (part: QueryFacet, names: readonly (string | undefined)[]): void => {
    for (const name of names) {
      if (name === undefined) continue;
      if (!parts.has(name)) parts.set(name, part);
      // A query may use the id of a column, or the key of the server. A patch has the field.
      for (const column of columns) {
        if (column.id !== name && column.serverKey !== name) continue;
        if (!isFieldBackedColumn(column)) every ??= part;
        else if (!parts.has(column.field)) parts.set(column.field, part);
      }
    }
  };
  add("filter", programmaticFilterFieldIds(filter));
  const counting = groupBy.length > 0 ? parts : new Map(parts);
  add(
    "groupBy",
    groupBy.map(({ field }) => field),
  );
  add(
    "sort",
    sort.map(({ field }) => field),
  );
  if (withSums) {
    add(
      "aggregations",
      query.aggregations?.flatMap(({ field, by = [] }) => [field, by].flat()) ?? [],
    );
  }
  return { parts, counting, every };
};

/**
 * Why this patch may change which rows a view has, where they are, or its groups: the field, with the
 * part of the query that names it, or the kind of a patch that is no new value. Undefined when it does
 * not. A row that comes whole also counts for a field that the grid has another value of.
 *
 * `counts`: only what may change how many rows match the query, or are in one of its groups. The order
 * of a flat view says nothing about that; a grouped one is read again for any of its parts.
 */
export const namedBy = <TRow>(
  patch: LivePatch<TRow>,
  { parts, counting, every }: QueryNames,
  loaded: (rowId: string) => TRow | undefined,
  counts = false,
): string | undefined => {
  const { kind } = patch;
  if (kind !== "cell-update" && kind !== "row-update") {
    return counts && kind === "row-move" ? undefined : kind;
  }
  const named = counts ? counting : parts;
  let field: string | undefined;
  if (kind === "cell-update") field = patch.field;
  else {
    const versions = [patch.row, patch.previousRow, loaded(patch.rowId) ?? patch.row];
    const [now, ...before] = versions as Record<string, unknown>[];
    field = (every ? Object.keys(now!) : [...named.keys()]).find((name) =>
      before.some((row) => !deepValueEquals(row[name], now![name])),
    );
  }
  const part = field && (every ?? named.get(field));
  return part && `${field} (${part})`;
};
