import { type ColumnDef } from "../columns/column-def";
import { buildCsv } from "../export/build-csv";
import {
  extractColumnHeader,
  extractExportColumns,
  extractRowValuesRaw,
} from "../export/extract-row-values";

export const exportCsv = <TRow>(
  rows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
): string => {
  const exportable = extractExportColumns(columns);
  return buildCsv({
    header: exportable.map(extractColumnHeader),
    rows: rows.map((row) => extractRowValuesRaw(row, exportable)),
  });
};
