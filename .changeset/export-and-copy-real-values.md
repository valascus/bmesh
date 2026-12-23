---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/editing": minor
"@bmesh/adapter-server": minor
"@bmesh/export-excel": minor
"@bmesh/base-ui": minor
---

Files and copied cells with real values of every row (D-29, INV-21).

- `blockExport()` for `createGrid({ exporter })`: `exportData` reads the rows in blocks when the adapter has no
  `exportRows`, with progress and an abort. The file has the visible columns, and is of one moment of the server
  or fails as a whole. New options and results: `columns`, `columnIds`, `newerThanScreen`, `missingRowIds`,
  `readAt`, `textAmounts`.
- `<BMeshExportMenu onResult>` tells the app what came of an export: a file, a refusal or a job.
- An export of an empty selection is an error, before any request; it was a file with only a header, and every
  row in the server payload.
- `cellCopy()` for `useGridApi({ copier })`: Ctrl+C copies raw values, reads rows that are not loaded, refuses
  more than 5,000 rows, and tells what came of it (`onCopy`, `api.copyCells`).
- `exportData` resolves to `ExportDataResult`: a `download`, or a queued `job` without `content`. A call that
  passes the file on has to ask for it:

  ```ts
  // before
  if (result.ok) downloadBlob(result.value.content, "rows.csv");
  // now
  if (result.ok && result.value.kind === "download") downloadBlob(result.value.content, "rows.csv");
  ```

  `Adapter.exportRows` may return an `AdapterExportResult`. Requests of an export go through the request
  scheduler now, and `stop()` aborts them.

- The formula guard leaves amounts alone, in CSV files (`buildCsv({ columnTypes })`), in workbooks
  (`buildExcelWorkbook({ columnTypes })`) and in a plain Ctrl+C, and covers a leading tab and line end.
- In a workbook an amount that is a decimal string is a number cell when that keeps its digits. The day of a
  `Date` in a `date` column is the one on the clock of the user, in CSV files too; it could be the day before.
  A `Date` with a time has the time that the grid shows, no longer that of UTC (`timeZones`).
- A server export gets `csv` (delimiter, mark, line end) and, for ticked rows, no `params`.
- Ctrl+C leaves text that is selected on the page to the browser.
- `parsePasteGrid` reads quoted cells of sheets, takes the formula guard off, and reads the copy of a grid
  unchanged with `copied: isCopiedCells(event.clipboardData)`.
- The server `exportJob` says `omitsHiddenRows` when the filter can leave ticked rows out of the file.
