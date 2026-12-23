---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/editing": minor
"@bmesh/adapter-server": minor
"@bmesh/export-excel": minor
"@bmesh/base-ui": patch
---

Files and copied cells with real values of every row (D-29, INV-21).

- `blockExport()` for `createGrid({ exporter })`: `exportData` reads the rows in blocks when the adapter has no
  `exportRows`, with progress and an abort. The file has the visible columns, and is of one moment of the server
  or fails as a whole. New options and results: `columns`, `columnIds`, `newerThanScreen`, `missingRowIds`.
- `cellCopy()` for `useGridApi({ copier })`: Ctrl+C copies raw values, reads rows that are not loaded, refuses
  more than 5,000 rows, and tells what came of it (`onCopy`, `api.copyCells`).
- `exportData` resolves to `ExportDataResult`: a `download`, or a queued `job` without `content`.
  `Adapter.exportRows` may return an `AdapterExportResult`. Requests of an export go through the request
  scheduler now, and `stop()` aborts them.
- The formula guard leaves amounts alone, in CSV files (`buildCsv({ columnTypes })`), in workbooks
  (`buildExcelWorkbook({ columnTypes })`) and in a plain Ctrl+C, and covers a leading tab and line end.
- Ctrl+C leaves text that is selected on the page to the browser.
- `parsePasteGrid` reads quoted cells and takes the formula guard off.
- The server `exportJob` says `omitsHiddenRows` when the filter can leave ticked rows out of the file.
