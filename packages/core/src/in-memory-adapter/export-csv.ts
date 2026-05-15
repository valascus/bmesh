import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

const escapeCsv = (value: unknown): string => {
  if (value == null) {
    return "";
  }

  const raw = value instanceof Date ? value.toISOString() : String(value);
  const formulaSafe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(formulaSafe) ? `"${formulaSafe.replaceAll('"', '""')}"` : formulaSafe;
};

export const exportCsv = <TRow>(
  rows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
): string => {
  // Adapter CSV export uses query-truth field values. Display/export formatting hooks belong to later export packages.
  const exportable = columns.filter((column) => column.type !== "actions");
  const header = exportable.map((column) => escapeCsv(column.header ?? column.id)).join(",");
  const body = rows.map((row) =>
    exportable
      .map((column) => {
        if (isFieldBackedColumn(column) || column.valueGetter) {
          return escapeCsv(getColumnValue(column, row));
        }
        return "";
      })
      .join(","),
  );

  return [header, ...body].join("\r\n");
};
