---
title: Export and print
summary: Files and copied cells with the real values of every row, loaded or not.
group: features
order: 15
---

What leaves the grid goes on into spreadsheets and other systems. Two options make it exact: `blockExport()`
for files, `cellCopy()` for Ctrl+C. A grid without them bundles neither.

```tsx
import { blockExport } from "@bmesh/core";
import { cellCopy, useGridApi } from "@bmesh/react";

const exporter = blockExport();
const copier = cellCopy({ onCopy: ({ outcome, cells }) => toast(outcome, cells) });

const api = useGridApi({ adapter, getRowId, exporter, copier });
```

Both are read once, when the grid is created (`ApiExtension`).

## Export a file

```ts
import { downloadBlob } from "@bmesh/react";

const abort = new AbortController();
const result = await api.exportData({
  format: "csv",
  scope: "all-filtered", // or "selection", "loaded"
  csv: { bom: true }, // Excel reads UTF-8 only with it
  signal: abort.signal,
  onProgress: ({ exported, total }) => setProgress(exported, total),
});
if (!result.ok) showError(result.error);
else if (result.value.kind === "job") showQueued(result.value.jobId);
else downloadBlob(result.value.content, "payments.csv", "text/csv;charset=utf-8");
```

- **Rows.** Every row that matches, loaded or not, in the order of the view and of its groups. No group
  headers, totals or lines under a row. `scope: "selection"` has the rows that an action would get: a
  select-all without its exceptions, whole groups, and ticked rows that the filter hides. When nothing is
  selected it is an error and nothing is asked for, as a server takes "no filter" for every row.
- **Columns.** The visible ones in display order, pinned first, with their headers. `columns: "all"` adds the
  hidden ones, and a list of ids picks them. Checkbox, action and marker columns (`system`) are never there.
- **Values.** `exportValue` of the column, else the label of a status (`enumLabels`), else the raw value, with
  decimal strings as they are. `values: "formatted"` writes what the screen shows.
- **Dates.** What a `date` column has is a day: `yyyy-mm-dd`, the one that the grid shows (`dateFormat.timeZone`, else `timeZone` of the definition,
  else the clock of the user). When its `dateFormat` shows a time, it is a moment: ISO, in UTC. Files, copies
  and workbooks do the same.
- **Formulas.** Text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` in front, so that
  a sheet does not run it. An amount never does, in any format. In a `custom` column, which can have anything,
  only a plain decimal string like `-12.50` is an amount.

The result has `rowCount` (`-1` for a file of a server that does not say it), `columnIds`, and `missingRowIds`
for ticked rows that the server does not have any more. `unsavedCells` is the number of cells with an edit that is not
saved, or not known to be: the file has the value of the grid's row there. `readAt` is the time, in ms since 1970, at which the
last answer came.

### The export menu

`BMeshExportMenu` of `@bmesh/base-ui` is a button with CSV, Excel and Print.

```tsx
import { BMeshExportMenu } from "@bmesh/base-ui";

const menu = (
  <BMeshExportMenu
    api={api}
    fileName="payments"
    onResult={(result) => {
      if (!result.ok) console.error(result.error.message);
    }}
  />
);
```

| Prop (`BMeshExportMenuProps`) | What it does                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `api`                         | The grid.                                                                                                  |
| `fileName`                    | The name without extension. Default `"export"`.                                                            |
| `scope`                       | `"all-filtered"` (default), `"selection"` or `"loaded"`.                                                   |
| `xlsxBuilder`                 | An `ExportContentBuilder`. Without it there is no Excel item.                                              |
| `onResult`                    | Called after each export. The menu only downloads a file that is ready: say failures and queued jobs here. |

### Who makes the file

An adapter with `exportRows` for the format makes it, and is asked for the ids of the `columns`. The grid
reads the rows itself, `blockSize` (`BlockExportOptions`, 1,000) at a time, when the adapter has no
`exportRows`, answers from memory (`local`), or when you pass `buildContent` or `values: "formatted"`. That
needs the row selection model, which `useGridApi` always passes (`createGrid`: `selection: scopedSelection()`).

A queued job can have `omitsHiddenRows`: the server applies the filter to ticked rows as well, so those that
it hides are not in the file. The background export of server (`exportJob`) does that.

### A file is of one moment

| While the file is read                                  | What happens                                                |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| A live message says that a value changed                | That row is read again, until none changed since            |
| A row comes, goes or moves, or `refresh()` is called    | All rows are read again, three times at most, then an error |
| The sort, filter, groups or adapter change, or it stops | An `aborted` error: "The view changed during the export."   |
| A block fails                                           | The whole export fails with that error                      |
| Columns, scroll position or selection change            | Nothing: the file is as asked for                           |

Changes that nobody tells the grid are found when two blocks do not fit together: each block starts with the
last row of the one before, and the server has to count the same rows each time. A value that changes without
a word cannot be noticed, and neither can one whose message comes after the last answer: the file has what was
changed and told until `readAt`. Show that time with the file when it matters. When live changes wait ([`deferredLive()`](../live-updates/)), the file has the
rows of the server and `newerThanScreen` is `true`; `api.applyPending()` first makes both the same.

### Values that are not saved

With [cell editing](../editing/) a value can be on screen that the server does not have: typed, on its way,
refused or being checked. An export never has it, and says nothing about it. Check
`session.getEditing().length` first when your users have to know.

### Excel

`buildContent` gets all rows at once, with `rawValues` (numbers and dates as such) and the `columnTypes`, which
the workbook needs to tell amounts from text, and days from moments:

```ts
import { buildExcelWorkbook } from "@bmesh/export-excel";

const result = await api.exportData({
  format: "xlsx",
  buildContent: ({ header, rawValues, columnTypes, timeZones }) =>
    buildExcelWorkbook({ header, rows: rawValues, columnTypes, timeZones }),
});
if (result.ok && result.value.kind !== "job" && result.value.textAmounts) {
  warn(result.value.textAmounts);
}
```

An amount that is a decimal string becomes a number cell with the same decimals, so that a sum in the sheet
has it. A number cell keeps 15 digits: an amount with more stays text, exact, and **a sum leaves it out**.
`textAmounts` of the result names these cells (`rowId`, `columnId`); the bytes of a builder say it by their
places (`TextAmounts`). `columnTypes` are of `OutputType`, a `ColumnType` or `datetime`; without the `exporter`
option pass `columns.map((column) => column.type)`, with `datetime` for a `date` column that shows a time.

A sheet has no time zones, so a moment has the date and time that the grid shows: on the clock of the user, or in
the time zone that the column shows (`timeZones`). A CSV file and a copy have it as ISO text in UTC.

With [column groups](../columns/#column-groups), `columnGroups` is the name over each column, for a row above the
header with one merged cell for neighbours of one name:

```ts
import type { ColumnGroup } from "@bmesh/core";
import { buildExcelWorkbook } from "@bmesh/export-excel";

const groups: ColumnGroup[] = [{ id: "bank", header: "Bank", columns: ["date", "amount"] }];
const nameOf = (id: string) => groups.find(({ columns }) => columns.includes(id))?.header;

await api.exportData({
  format: "xlsx",
  buildContent: ({ columns, header, rawValues, columnTypes }) =>
    buildExcelWorkbook({
      columnGroups: columns.map(({ id }) => nameOf(id)),
      header,
      rows: rawValues,
      columnTypes,
    }),
});
```

The grid works in pieces of a few milliseconds; a builder works in one.

### The types, and writing a file yourself

| Type                   | What it is                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `ExportDataOptions`    | The argument of `exportData`.                                                                           |
| `ExportFormat`         | `"csv"`, `"xlsx"` or `"pdf"`. The grid writes CSV itself; the others need an adapter or `buildContent`. |
| `ExportContentBuilder` | `buildContent`: returns a string, `Blob` or `Uint8Array`, or a promise of one.                          |
| `ExportContentInput`   | What it gets: `columns`, `header`, `rows`, `rawValues`, `formattedValues`, `columnTypes`, `timeZones`.  |
| `ExportResult`         | The result with a file (`kind: "download"`), without queued jobs.                                       |
| `CsvBuilderOptions`    | `csv`: `delimiter` (`,`), `bom` (`false`), `newline` (`"\r\n"`).                                        |

`buildCsv` of `@bmesh/core` writes CSV from values that you have (`BuildCsvInput`: `header`, `rows`,
`columnTypes`, `options`), with the same quoting and formula guard. `sanitizeFormula(text)` is the guard alone:
for text, never for numbers or amounts.

```ts
import { buildCsv, sanitizeFormula } from "@bmesh/core";

const csv = buildCsv({ header: ["Reference"], rows: [["=1+1"]], options: { bom: true } });
sanitizeFormula("=1+1"); // "'=1+1"
```

`buildExcelWorkbook` takes an `ExcelExportInput`: `sheetName`, `columnGroups`, `header`, `rows`, `columnTypes`, `timeZones` and
`toneByCell(rowIndex, columnIndex)`, which names a tone for the fill of a cell. `toneToFill(tone)` is the colour
of a tone as ARGB (`undefined` for another word), and `styleCell({ tone })` the `ExcelCellStyle` with that fill,
for a workbook that you build with ExcelJS.

## Copy cells

With `cellCopy()` Ctrl+C (Cmd+C) copies the cell range, or the focused cell, as tab-separated text: `copyValue`
of the column, else what an export has. The text has every column of the range as it is on screen: one without
a value, such as the actions, is an empty cell. Cells with a tab or a line end are quoted, as sheets do it, and
[`parsePasteGrid`](../create-items/#parse-a-paste) reads the text back unchanged. Groups and details in the range are left out and
counted (`skippedRows`).

Rows of the range that are not loaded are read first. More than `limit` (`CellCopyOptions`, 5,000) rows are
refused, never cut. All rows of one copy are of one moment: after a refresh, the rows around the screen are read again. A value that changes meanwhile is read again, and of two copies the last one wins. `onCopy` gets a `CopyCellsResult`, and the grid says the same to screen readers:

| `outcome` (`CopyOutcome`) | When                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------- |
| `copied`                  | `cells` and `rows` say how much, `unsavedCells` how many show another value than the saved one          |
| `blocked`                 | The browser has no clipboard (a page without https), refused it, or lost the focus. `text` has the text |
| `refused`                 | More rows than `limit`                                                                                  |
| `empty`                   | No cell has the focus, or the range has no values                                                       |
| `failed`                  | The rows could not be read, or changed meanwhile; see `error`                                           |
| `aborted`                 | A newer copy took its place, or the view changed                                                        |

`api.copyCells({ signal, onProgress, announce })` (`CopyCellsOptions`) does the same from a button. Text that is
selected on the page, and what is typed in an editor, stays with the browser.

Without the option `api.copyCells()` does nothing: its `outcome` is `failed` and `error` names the option.
Ctrl+C copies the text on screen, as before, and only of loaded rows. That text is **rounded
as the screen is**: a cell that shows £1,235.57 for 1235.567 is copied as £1,235.57.

### Without React

`readCells(api, range, options)` (`ReadCellsOptions`) gives the text of a range as a `ReadCellsResult`, at once
when its rows are loaded, else as a promise. When you
fill the clipboard in a `copy` event, set `COPIED_TYPE` next to the text, as `cellCopy()` does where the browser
lets it (Chrome and Edge): `isCopiedCells(event.clipboardData)` then tells a paste that it is the copy of a grid,
until something else is copied. `splitCopied` and `pastedCell` take copied text apart. `cellText(value, type)` writes one value as a file has it. `copyMessages`
are the texts that `cellCopy()` adds to the catalog.

## Print

`printGrid(api)` renders every loaded row, opens the print dialog and restores the grid.

`printGrid(api, options)` takes `PrintGridOptions`: `root`, the element with the class `bmesh` (by default the
first one of the document, so pass it when a page has two grids), and `printClassName`, the class that the root
has while printing (`bmesh-print-mode`). It returns a function that puts the grid back, which also happens by
itself after printing.
