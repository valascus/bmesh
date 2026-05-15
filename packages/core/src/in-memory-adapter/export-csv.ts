import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

const escapeCsv = (value: unknown): string => {
  if (value == null) {
    return "";
  }

  const raw = value instanceof Date ? value.toISOString() : String(value);
  return /[",\r\n]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
};

export const exportCsv = <TRow>(rows: readonly TRow[], columns: readonly ColumnDef<TRow>[]): string => {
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
