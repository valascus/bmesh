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
  select-all without its exceptions, whole groups, and ticked rows that the filter hides.
- **Columns.** The visible ones in display order, pinned first, with their headers. `columns: "all"` adds the
  hidden ones, and a list of ids picks them. Checkbox, action and marker columns (`system`) are never there.
- **Values.** `exportValue` of the column, else the label of a status (`enumLabels`), else the raw value:
  decimal strings as they are, dates as `yyyy-mm-dd`. A date whose `dateFormat` shows a time is ISO with its
  offset. `values: "formatted"` writes what the screen shows.
- **Formulas.** Text that starts with `=`, `+`, `-`, `@`, a tab or a line end gets a `'` in front, so that a
  sheet does not run it. Amounts (`number`, `currency` and `custom` columns) never get one.

The result has `rowCount` (`-1` for a file of a server that does not say it), `columnIds`, and `missingRowIds`
for ticked rows that the server does not have any more.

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
a word cannot be noticed. When live changes wait ([`deferredLive()`](../live-updates/)), the file has the
rows of the server and `newerThanScreen` is `true`; `api.applyPending()` first makes both the same.

### Values that are not saved

With [cell editing](../editing/) a value can be on screen that the server does not have: typed, on its way,
refused or being checked. An export never has it, and says nothing about it. Check
`session.getEditing().length` first when your users have to know.

### Excel

`buildContent` gets all rows at once, with `rawValues` (numbers and dates as such) and the `columns`:

```ts
import { buildExcelWorkbook } from "@bmesh/export-excel";

await api.exportData({
  format: "xlsx",
  buildContent: ({ header, rawValues, columns }) =>
    buildExcelWorkbook({ header, rows: rawValues, columnTypes: columns.map((c) => c.type) }),
});
```

The grid works in pieces of a few milliseconds; a builder works in one.

## Copy cells

With `cellCopy()` Ctrl+C (Cmd+C) copies the cell range, or the focused cell, as tab-separated text: `copyValue`
of the column, else what an export has. Cells with a tab or a line end are quoted, as sheets do it, and
[`parsePasteGrid`](../editing/) reads the text back unchanged. Groups and details in the range are left out and
counted (`skippedRows`).

Rows of the range that are not loaded are read first. More than `limit` (`CellCopyOptions`, 5,000) rows are
refused, never cut. `onCopy` gets a `CopyCellsResult`, and the grid says the same to screen readers:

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

Without the option Ctrl+C copies the text on screen, as before, and only of loaded rows.

### Without React

`readCells(api, range, options)` (`ReadCellsOptions`) gives the text of a range as a `ReadCellsResult`, at once
when its rows are loaded, else as a promise. A long range drops the rows at its start from the cache: pass
`endpointOf: rememberCorners(api)`, made when the grid is made. After you filled the clipboard, call
`noteCopied(text)`, so that a paste on this page reads the amounts as they were (`wasCopied`). `splitCopied` and
`pastedCell` take copied text apart. `cellText(value, type)` writes one value as a file has it. `copyMessages`
are the texts that `cellCopy()` adds to the catalog.

## Print

`printGrid(api)` renders every loaded row, opens the print dialog and restores the grid.
