/** What the columns themselves ask of a value: a number, a date, an option, required, decimals, length. */
import type { BMeshMessages, ColumnDef, NormalizedColumn } from "@bmesh/core";
import { normalizeColumns } from "@bmesh/core/internal";
import { cellEditorOf, fieldOf, type CellEditorSpec, type ParsedCell } from "../cell/cell-values";

/** `editable` of the column says yes for this row. */
export const isEditableIn = <TRow>(
  column: NormalizedColumn<TRow>,
  row: TRow | undefined,
): boolean => {
  if (column.kind !== "schema" || row === undefined) return false;
  const { editable } = column.column;
  return typeof editable === "function" ? editable(row) : editable === true;
};

const canLock = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  column.kind === "schema" && typeof column.column.editable === "function";

export interface ColumnErrorsOptions<TRow> {
  readonly columns: readonly ColumnDef<TRow>[];
  /** As those of `useRowEditing`. */
  readonly editors?: Readonly<Record<string, CellEditorSpec<TRow>>>;
  /** Of the messages. Default "en-US". */
  readonly locale?: string;
  readonly messages?: BMeshMessages;
}

/**
 * The checks of the columns for the rules of the form: the returned function gives the messages of a row, by
 * field. Row mode asks the same on commit and in `validateAll`; a form that is sent by its own submit button
 * asks neither, and would send "12x" as an amount.
 */
export const columnErrors = <TRow>({
  columns,
  editors,
  locale = "en-US",
  messages = {},
}: ColumnErrorsOptions<TRow>): ((row: TRow) => Record<string, string>) => {
  const all = normalizeColumns({ schema: columns, overlays: [] });
  if (!all.ok) throw new Error(all.error.message);
  const ctx = { locale, messages, now: Date.now };
  const rules = all.value.flatMap((column) => {
    const field = fieldOf(column);
    const rule = cellEditorOf(column, editors?.[column.id], messages);
    return field === undefined || rule === undefined ? [] : [{ column, field, rule }];
  });
  return (row) => {
    const errors: Record<string, string> = {};
    for (const { column, field, rule } of rules) {
      const value = (row as Record<string, unknown>)[field];
      let parsed: ParsedCell | undefined;
      if (isEditableIn(column, row)) parsed = rule.parse(value, row, ctx);
      // Locked now, and perhaps not when it was typed: only what is no value at all is refused.
      else if (canLock(column) && rule.kind !== "select") parsed = rule.read(value, ctx);
      if (parsed?.ok === false) errors[field] ??= parsed.message;
    }
    return errors;
  };
};
