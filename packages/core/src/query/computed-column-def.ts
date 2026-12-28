import type { ColumnDef } from "../columns/column-def";
import type { ComputedColumnDef } from "./query-surface-model";

/** The time zone of a date column, for a request. */
export const zoneOf = <TRow>(column: ColumnDef<TRow>): { readonly timeZone?: string } =>
  column.type === "date" && column.timeZone ? { timeZone: column.timeZone } : {};

/**
 * The schema column of a computed column (master plan D-17); `own` is the adapter's column whose
 * definition is replaced. The value is on the row as the adapter returned it, under the column's
 * field (default: its id). Only a column that computes this very expression in the browser keeps its
 * `valueGetter`, and with another expression what reads through it goes too.
 */
export const computedColumnDef = <TRow>(
  { id, expression, dataType, timeZone, header, groupable }: ComputedColumnDef,
  own?: ColumnDef<TRow>,
): ColumnDef<TRow> & { readonly field?: string } => {
  const replaced: Record<string, unknown> = { header: id, ...own, type: dataType };
  if (!own?.valueGetter || own.source?.expression !== expression) {
    replaced["field"] ??= own?.serverKey ?? id;
    if (own?.valueGetter) {
      for (const role of ["valueGetter", "sortValue", "filterValue", "exportValue", "copyValue"]) {
        delete replaced[role];
      }
      if (own.searchText !== false) delete replaced["searchText"];
    }
  }
  if (dataType === "enum") replaced["values"] ??= [];
  if (timeZone !== undefined) replaced["timeZone"] = timeZone;
  if (header !== undefined) replaced["header"] = header;
  if (groupable !== undefined) replaced["groupable"] = groupable;
  return { ...replaced, id, source: { kind: "computed", expression } } as never;
};
