import { type ColumnDef } from "../columns/column-def";
import { buildCsv, type CsvBuilderOptions } from "../export/build-csv";
import { extractColumnHeader, extractExportColumns } from "../export/extract-row-values";
import { resolveColumnValues } from "../values/column-values-model";
import { dayTextOf, valueReader } from "../values/read-value";

/** CSV over each column's resolved `exportValue` (master plan §7.15, D-24; default: raw value). */
export const exportCsv = <TRow>(
  rows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
  options: CsvBuilderOptions = {},
): string => {
  const exportable = extractExportColumns(columns);
  const values = exportable.map((column) => {
    const { exportValue } = resolveColumnValues(column);
    const read = valueReader(column);
    // A `Date` is the day that the grid shows, in the time zone of the column.
    return (row: TRow) => {
      const value = exportValue(row);
      return column.type === "date" && value instanceof Date ? dayTextOf(read(value)) : value;
    };
  });
  return buildCsv({
    header: exportable.map(extractColumnHeader),
    options,
    columnTypes: exportable.map(({ type }) => type),
    rows: rows.map((row) => values.map((exportValue) => exportValue(row))),
  });
};
