import type { Query } from "../adapter/query";
import type { ColumnDef, FieldColumnBase } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { changedFields } from "../grid/internal/equality";
import { deepValueEquals } from "../grid/state-codec";
import { clauseFieldIds, programmaticFilterFieldIds } from "../query/state-refs";
import type { LivePatch } from "./patch";

/**
 * The fields that a query names, each with the part that does. `ANY`: a part that may read every field,
 * and the grid cannot see which.
 */
export type QueryNames = ReadonlyMap<string, QueryFacet>;
const ANY = "";
const HIDDEN = ["search", "params", "computedColumns"] as const;

export type ValuePatch<TRow> = Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" }>;
/** The row with the new value. The one that is there is needed for a patch of one field. */
export const rowAfter = <TRow>(patch: ValuePatch<TRow>, row: TRow | undefined): TRow | undefined =>
  patch.kind === "row-update" ? patch.row : row && { ...row, [patch.field]: patch.value };

export const isValuePatch = <TRow>(patch: LivePatch<TRow>): patch is ValuePatch<TRow> =>
  patch.kind === "cell-update" || patch.kind === "row-update";

/** Made once per query: a stream of patches asks it for each of them. */
export const queryNames = <TRow>(
  query: Omit<Query<TRow>, "range">,
  columns: readonly ColumnDef<TRow>[],
): QueryNames => {
  const names = new Map<string, QueryFacet>();
  // The first part that names a field tells why. A query may use the id of a column or the key of the
  // server; a patch has the field. Nothing tells which fields a column without one reads.
  const add = (part: QueryFacet, fields: readonly string[]): void => {
    const own = (columns as readonly Partial<FieldColumnBase<TRow>>[]).filter(
      ({ id, serverKey }) => fields.includes(id!) || fields.includes(serverKey!),
    );
    for (const field of [...fields, ...own.map((column) => column.field ?? ANY)]) {
      if (!names.has(field)) names.set(field, part);
    }
  };
  for (const part of HIDDEN) if (query[part]) add(part, [ANY]);
  add("filter", programmaticFilterFieldIds(query.filter));
  add("groupBy", clauseFieldIds(query.groupBy));
  add("sort", clauseFieldIds(query.sort));
  // The sums of a flat view are no part of its rows.
  if (query.groupBy?.length) {
    add("aggregations", clauseFieldIds(query.aggregations));
    for (const { by = [] } of query.aggregations ?? []) add("aggregations", [by].flat());
  }
  return names;
};

/**
 * Why this patch may change which rows a view has, where they are, or its groups: the field, with the
 * part of the query that names it, or the kind of a patch that is no new value. Undefined when it does
 * not. A row that comes whole also counts for a field that the grid has another value of.
 *
 * `counts`: only what may change how many rows match the query, or are in one of its groups. An order
 * says nothing about that.
 */
export const namedBy = <TRow>(
  patch: LivePatch<TRow>,
  names: QueryNames,
  loaded: (rowId: string) => TRow | undefined,
  counts = false,
): string | undefined => {
  if (!isValuePatch(patch)) {
    return counts && patch.kind === "row-move" ? undefined : patch.kind;
  }
  const changed =
    patch.kind === "cell-update"
      ? [patch.field]
      : [patch.previousRow, loaded(patch.rowId) ?? patch.row].flatMap((row) =>
          changedFields(row, patch.row, deepValueEquals),
        );
  for (const field of changed) {
    for (const part of [names.get(field), names.get(ANY)]) {
      if (part && !(counts && part === "sort")) return `${field} (${part})`;
    }
  }
  return undefined;
};
