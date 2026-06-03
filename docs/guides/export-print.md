# Export & print

hbfs-grid exports the data you are looking at — not just the current virtual page — and
prints the full grid by temporarily devirtualizing it. Export logic lives in
`@hbfs-grid/core`; `downloadBlob` and `printGrid` live in `@hbfs-grid/react`; the optional
`@hbfs-grid/export-excel` package wraps ExcelJS; `@hbfs-grid/base-ui` ships an Export menu.

## The export request

Export is **viewport-independent**. The adapter seam is `exportRows?(request, ctx?)`,
where `request` is an `ExportRequest<TRow>` that carries the active view shape
(`filter`, `sort`, `groupBy`, `aggregations`) but **no `range`** — an export targets a
*scope*, never a page:

```ts
export interface ExportRequest<TRow> {
  scope: "all-filtered" | "selection";
  format: ExportFormat;
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  selection?: ExportSelectionPayload;
  includePinned?: boolean; // default false
}
```

The `InMemoryAdapter` honors this by **not slicing**: `all-filtered` materializes every
row matching `request.filter` (in `sort`/`groupBy` order) instead of paginating.

## `api.exportData`

The grid-level orchestrator resolves the scope, extracts values, builds content, and
returns an `AdapterResult<ExportResult>`:

```ts
const result = await api.exportData({
  format: "csv",
  scope: "all-filtered", // "all-filtered" | "selection" | "loaded" (default "all-filtered")
  values: "raw", // "raw" (default) | "formatted"
  includePinned: false,
  signal: controller.signal, // abortable
  onProgress: ({ exported, total }) => {},
  csv: { delimiter: ",", bom: false, newline: "\r\n" },
});
if (result.ok) {
  // result.value: { format, content: string | Blob | Uint8Array, rowCount }
}
```

### Scopes

- **`all-filtered`** and **`selection`** go through `adapter.exportRows` (server-side
  friendly: the adapter owns the full matched set).
- **`loaded`** is **client-side** — it builds from `api.getLoadedRows()` /
  `api.getLoadedRowIds()` and never calls the adapter.

For a `selection` export of an all-matching selection, `exportData` asserts the
selection's `scope.filter` canonically equals the active view filter before issuing the
request (a T0.8 invariant); an explicit selection sends its `rowIds`.

## Values: raw vs formatted

A single shared extractor returns **native** values: numbers stay numbers, `Date`s stay
`Date`s, booleans stay booleans. `values: "raw"` (the CSV/ADR-0009 default) emits those
native values; `values: "formatted"` runs each cell through `getFormattedCellValue` for
display strings.

## CSV (RFC-4180) and formula-injection safety

The CSV builder quotes any field containing the delimiter, a quote, CR, or LF, and
doubles embedded quotes. It supports a configurable `delimiter`, an optional UTF-8 BOM,
and `\r\n` (default) or `\n` newlines. `Date` cells render as ISO strings;
`null`/`undefined` render as empty.

Formula injection is guarded **only on string / formatted output**: a leading `=`, `+`,
`-`, or `@` is prefix-quoted (`'=SUM(...)`) so spreadsheets do not evaluate the cell.
This sanitizer is **never** applied to native numeric or date values — a raw `-5` is
written as `-5`, never `'-5`. The same sanitizer backs copy-as-TSV string cells.

## Downloading

```ts
import { downloadBlob } from "@hbfs-grid/react";

if (result.ok) {
  downloadBlob(result.value.content, "export.csv", "text/csv;charset=utf-8");
}
```

`downloadBlob` accepts a `string`, `Blob`, or `Uint8Array`, creates an object URL,
clicks a transient anchor, and revokes the URL.

## Excel (optional `@hbfs-grid/export-excel`)

ExcelJS is a **peer dependency** of `@hbfs-grid/export-excel`; install it alongside. Excel
cells are written **native-typed** (numbers/Dates stay typed; only string cells are
formula-sanitized). Wire the workbook builder through the `buildContent` seam so
`@hbfs-grid/react` never imports the Excel package:

```ts
import { buildExcelWorkbook } from "@hbfs-grid/export-excel";

const result = await api.exportData({
  format: "xlsx",
  scope: "all-filtered",
  buildContent: ({ header, rawValues }) =>
    buildExcelWorkbook({ sheetName: "Export", header, rows: rawValues }),
});
if (result.ok) {
  downloadBlob(
    result.value.content,
    "export.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
}
```

`styleCell({ tone })` maps a tone token (`success`/`danger`/`warning`/`info`/`neutral`)
to an ExcelJS fill via `toneToFill`, so conditional-formatting tones survive into the
workbook.

## Printing

```ts
import { printGrid } from "@hbfs-grid/react";

const restore = printGrid(api); // returns an idempotent manual restore()
```

`printGrid` devirtualizes the grid (adds the `hbfs-grid-print-mode` class, expands the
viewport to its full extent so the row pool mounts every loaded row), calls
`window.print()`, then **restores** print-mode/scroll/focused-cell state on the one-shot
`afterprint` event. Restoration is **idempotent** (guarded so the `try/finally` path and
the `afterprint` listener cannot restore twice) and runs even if printing is unavailable
or throws — a cancelled or failed print never leaves the grid devirtualized.

The print stylesheet ships from `@hbfs-grid/themes/print.css`.

## Base-UI Export menu

`@hbfs-grid/base-ui` provides a ready-made menu bound to `exportData` / `printGrid`:

```tsx
import { HBFSGridExportMenu } from "@hbfs-grid/base-ui";

<HBFSGridExportMenu api={api} fileName="rows" xlsxBuilder={buildExcelWorkbook} />;
```

The CSV and Print items always render; the Excel item appears only when an
`xlsxBuilder` is supplied (the menu itself never imports `@hbfs-grid/export-excel`). Item
labels read from the grid's message catalog (`hbfs-grid.export.{menuLabel,csv,excel,print}`)
with English fallbacks.

## Deferred

- **Client-side PDF** is out of scope; PDF routes through `adapter.exportRows(request, "pdf")`.
- **Round-trip import** is not provided.
- **Group header / summary rows** are not emitted: v1 exports leaf rows in group order.
