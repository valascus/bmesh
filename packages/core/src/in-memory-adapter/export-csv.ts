import { type ColumnDef } from "../columns/column-def";
import { buildCsv, type CsvBuilderOptions } from "../export/build-csv";
import { extractColumnHeader, extractExportColumns } from "../export/extract-row-values";
import { resolveColumnValues } from "../values/column-values-model";

/** CSV over each column's resolved `exportValue` (master plan §7.15, D-24; default: raw value). */
export const exportCsv = <TRow>(
  rows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
  options: CsvBuilderOptions = {},
): string => {
  const exportable = extractExportColumns(columns);
  const values = exportable.map((column) => resolveColumnValues(column).exportValue);
  return buildCsv({
    header: exportable.map(extractColumnHeader),
    options,
    columnTypes: exportable.map(({ type }) => type),
    rows: rows.map((row) => values.map((exportValue) => exportValue(row))),
  });
};
