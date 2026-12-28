import type { Adapter } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import type { ColumnDef, FieldColumnBase } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { changedFields } from "../grid/internal/equality";
import { deepValueEquals } from "../grid/state-codec";
import { encodePathKey, type PathKey } from "../group-tree/path-key";
import { extractStateRefs } from "../query/state-refs";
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
  const refs = extractStateRefs(query);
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
  add("filter", refs.filterIds);
  add("groupBy", refs.groupIds);
  add("sort", refs.sortIds);
  // The sums of a flat view are no part of its rows.
  if (query.groupBy?.length) {
    add("aggregations", refs.aggIds);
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

/** The key that a row has in the group of a field: what the path of its group says. */
export const groupKeyIn = <TRow>(
  adapter: Pick<Adapter<TRow>, "normaliseGroupKey">,
  row: TRow,
  field: string,
): unknown => {
  const value = (row as Record<string, unknown>)[field];
  return adapter.normaliseGroupKey ? adapter.normaliseGroupKey(field, value, row) : value;
};

/** The group that a row is in. */
export const pathOfRowIn = <TRow>(
  adapter: Pick<Adapter<TRow>, "normaliseGroupKey">,
  row: TRow,
  groupBy: readonly { readonly field: unknown }[],
): PathKey =>
  encodePathKey(
    groupBy.map(({ field }) => ({
      field: String(field),
      value: groupKeyIn(adapter, row, String(field)),
    })),
  );

/**
 * A new value of a field that no group names can still move the row to another group, where the key reads
 * other fields too (`normaliseGroupKey`). Told by the row before and after it, when they are known.
 */
export const changesGroup = <TRow>(
  patch: LivePatch<TRow>,
  adapter: Pick<Adapter<TRow>, "normaliseGroupKey">,
  groupBy: readonly { readonly field: unknown }[] | undefined,
  loaded: (rowId: string) => TRow | undefined,
): string | undefined => {
  if (!adapter.normaliseGroupKey || !groupBy?.length || !isValuePatch(patch)) return undefined;
  const before = patch.kind === "row-update" ? patch.previousRow : loaded(patch.rowId);
  const after = rowAfter(patch, before);
  const isSame =
    !before ||
    !after ||
    pathOfRowIn(adapter, before, groupBy) === pathOfRowIn(adapter, after, groupBy);
  return isSame ? undefined : "group key (groupBy)";
};
