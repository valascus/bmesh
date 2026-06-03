import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

/** Export column set: every column except actions columns. */
export const extractExportColumns = <TRow>(
  columns: readonly ColumnDef<TRow>[],
): readonly ColumnDef<TRow>[] => columns.filter((column) => column.type !== "actions");

/** Header label for an export column (header text, falling back to id). */
export const extractColumnHeader = <TRow>(column: ColumnDef<TRow>): string =>
  column.header ?? column.id;

/**
 * Raw extraction: returns NATIVE values (numbers/Dates/booleans stay typed).
 * Downstream text writers (CSV, XLSX string cells, copy-TSV) own formatting and
 * formula-injection sanitization; this extractor never stringifies or quotes.
 */
export const extractRowValueRaw = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  if (isFieldBackedColumn(column) || column.valueGetter) {
    return getColumnValue(column, row);
  }
  return undefined;
};

export const extractRowValuesRaw = <TRow>(
  row: TRow,
  columns: readonly ColumnDef<TRow>[],
): readonly unknown[] => columns.map((column) => extractRowValueRaw(column, row));
