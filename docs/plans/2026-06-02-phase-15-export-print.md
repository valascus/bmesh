# Phase 15 — Export + Print Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each step is one action: write a failing test with REAL code, run it and observe the expected FAIL, write the minimal real implementation, run to PASS, then commit with a Conventional Commit message.

**Goal:** Deliver viewport-independent data export (CSV native, Excel via an optional ExcelJS package) and an idempotent `print()` orchestration, built on the new `ExportRequest<TRow>` adapter seam and a single shared raw-value extractor.

**Architecture:** Core owns the `ExportRequest<TRow>` contract, a shared raw/formatted value extractor, an RFC-4180 CSV builder with a downstream formula-injection sanitizer, the scope resolver, and the abortable `exportData` orchestrator plus `getLoadedRows`/`getLoadedRowIds`. React owns `downloadBlob` and the idempotent `print()` devirtualize→print→restore flow. `@hbfs-grid/export-excel` is an optional ExcelJS-peer package providing the workbook builder, a pure `styleCell` mapper, and a default tone-token→fill map. `@hbfs-grid/base-ui` adds the Export menu / Print button.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspace, Vitest (`node` + `happy-dom` projects), React 19, ExcelJS (peer of `export-excel` only), Playwright + `@axe-core/playwright` in `apps/examples`, oxlint/oxfmt, Changesets.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0013-adapter-family-and-authoring-kit.md` (ExportRequest + row/group counts)
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md` (CSV defaults raw; display vs export formatting)
- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 T0.8 (owned here), §5 Phase 15, §9 deferred
- `packages/core/src/adapter/adapter.ts`
- `packages/core/src/adapter/query.ts`
- `packages/core/src/adapter/capabilities.ts`
- `packages/core/src/in-memory-adapter/in-memory-adapter.ts`
- `packages/core/src/in-memory-adapter/export-csv.ts`
- `packages/core/src/grid/create-grid.ts`
- `packages/core/src/grid/grid-api.ts`
- `packages/core/src/grid/query-key.ts` (`canonicalizeViewQuery`)
- `packages/core/src/filtering/column-filter-process.ts` (effective filter = `currentViewQuery.filter`)
- `packages/core/src/selection/selection.ts`
- `packages/react/src/interactions/copy-tsv.ts`
- `packages/export-excel/src/index.ts`

## Prerequisites

- **Phase 14 must be complete** (sequencing §6: "14 before 15"). Phase 15 **consumes** the Phase-14 **Date/bigint serialization codec** for state but does **not** re-implement it. Phase 15 only depends on Phase 14 in two narrow ways: (1) export menus call `api.getState()` (already shipped) to drive the active view; (2) the print restore-set reuses the focused-cell/scroll snapshot already present in `GridSnapshot`. No code in this plan imports the Phase-14 codec directly.
- **T0.2 selection payload shape** (`{kind:'explicit'; rowIds}` | `{kind:'all-matching'; excludedRowIds}`) and `AllMatchingScope = { filter?: FilterExpr<TRow> }` are owned by the earlier selection phase (gates 11/12/13). Phase 15's `ExportRequest.selection` defines its **own** minimal payload type mirroring that shape, and the `exportData` filter-equality assertion compares `request.filter` against the all-matching selection's `scope.filter`. If `AllMatchingScope` is not yet merged in the live `Selection<TRow>` union, the export selection payload is still standalone and self-contained (see Task 6 note). This plan reads `scope.filter` defensively.

## Scope Commitments (from §5 Phase 15)

- `ExportRequest<TRow>` (T0.8): viewport-independent, omits `range`, adds `scope: 'all-filtered' | 'selection'`, optional `selection` payload, `format`, `includePinned?` (default false). Adapter seam becomes `exportRows?(request, ctx?)`.
- InMemory must **stop slicing**: `all-filtered` exports every matching row.
- One **shared raw value extractor** returning native values (numbers/dates stay typed).
- `values: 'raw' | 'formatted'`; CSV defaults **raw** (ADR-0009); Excel native-typed.
- **Formula-injection** is a downstream string/formatted-output sanitizer (`^[=+\-@]` prefix-quote), never applied to native numeric/date values.
- RFC-4180 delimiter-aware CSV quoting; UTF-8 BOM option + configurable delimiter.
- `api.getLoadedRows()` / `api.getLoadedRowIds()` for the client-side `loaded` scope.
- Abortable `api.exportData` with optional `onProgress`.
- React `downloadBlob` + idempotent `print()` (try/finally + one-shot `afterprint`, restore guard).
- `@hbfs-grid/export-excel` (ExcelJS peer): workbook builder + pure `styleCell` + default tone-token→fill mapper. Does **not** block on Phase 10.
- base-ui Export menu / Print button.
- **Deferred (§9):** no client PDF (PDF routes via `adapter.exportRows(...,'pdf')`); no round-trip import; group header/summary rows in export (v1 exports leaf rows in group order).

## Public API Shape

Add to `packages/core/src/adapter/query.ts` / a new `packages/core/src/adapter/export-request.ts`:

```ts
export type ExportSelectionPayload =
  | { kind: "explicit"; rowIds: readonly string[] }
  | { kind: "all-matching"; excludedRowIds: readonly string[] };

export interface ExportRequest<TRow> {
  scope: "all-filtered" | "selection";
  format: ExportFormat;
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  selection?: ExportSelectionPayload;
  includePinned?: boolean;
}
```

Change the `Adapter<TRow>` seam in `packages/core/src/adapter/adapter.ts`:

```ts
exportRows?(
  request: ExportRequest<TRow>,
  ctx?: { signal?: AbortSignal },
): Promise<AdapterResult<Blob | string | Uint8Array>>;
```

Add to `GridApi<TRow>` (`packages/core/src/grid/grid-api.ts`):

```ts
getLoadedRows(): readonly TRow[];
getLoadedRowIds(): readonly string[];
exportData(opts: ExportDataOptions<TRow>): Promise<AdapterResult<ExportResult>>;
```

with:

```ts
export interface ExportDataOptions<TRow> {
  format: ExportFormat;
  scope?: "all-filtered" | "selection" | "loaded";
  values?: "raw" | "formatted";
  includePinned?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { exported: number; total?: number }) => void;
  csv?: CsvBuilderOptions;
}

export interface ExportResult {
  format: ExportFormat;
  content: string | Blob | Uint8Array;
  rowCount: number;
}
```

CSV builder (`packages/core/src/export/build-csv.ts`):

```ts
export interface CsvBuilderOptions {
  delimiter?: string; // default ","
  bom?: boolean; // default false
  newline?: "\r\n" | "\n"; // default "\r\n"
}
```

React (`packages/react/src/exports/download-blob.ts`, `print-grid.ts`):

```ts
export const downloadBlob = (content: Blob | string | Uint8Array, fileName: string, mimeType?: string): void;
export const printGrid = <TRow>(api: GridApi<TRow>, opts?: PrintGridOptions): () => void;
```

Excel (`@hbfs-grid/export-excel`):

```ts
export const buildExcelWorkbook: <TRow>(input: ExcelExportInput<TRow>) => Promise<Uint8Array>;
export const styleCell: (classNames: { tone?: string }) => ExcelCellStyle;
export const toneToFill: (tone: string) => string | undefined;
```

## File Structure

Core:

- Create: `packages/core/src/adapter/export-request.ts` — `ExportRequest<TRow>`, `ExportSelectionPayload`.
- Modify: `packages/core/src/adapter/adapter.ts` — change `exportRows` seam.
- Create: `packages/core/src/export/extract-row-values.ts` — shared raw/formatted extractor.
- Create: `packages/core/src/export/extract-row-values.test.ts`
- Create: `packages/core/src/export/sanitize-formula.ts` — `^[=+\-@]` prefix-quote.
- Create: `packages/core/src/export/sanitize-formula.test.ts`
- Create: `packages/core/src/export/build-csv.ts` — RFC-4180 builder.
- Create: `packages/core/src/export/build-csv.test.ts`
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.ts` — new `exportRows(request)`, stop slicing.
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.test.ts`
- Modify: `packages/core/src/in-memory-adapter/export-csv.ts` — re-route to shared builder/sanitizer (keep its current behavior).
- Modify: `packages/core/src/grid/grid-api.ts` — add `getLoadedRows`, `getLoadedRowIds`, `exportData`, types.
- Modify: `packages/core/src/grid/create-grid.ts` — implement the three methods + scope resolver.
- Create: `packages/core/src/grid/create-grid.export.test.ts`
- Modify: `packages/core/src/testing/adapter-contract.ts` — capability-gated export-request assertions.
- Modify: `packages/core/src/index.ts` — export new symbols.

React:

- Create: `packages/react/src/exports/download-blob.ts`
- Create: `packages/react/src/exports/download-blob.test.ts`
- Create: `packages/react/src/exports/print-grid.ts`
- Create: `packages/react/src/exports/print-grid.test.ts`
- Modify: `packages/react/src/interactions/copy-tsv.ts` — reuse the shared sanitizer for copy-TSV.
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`
- Modify: `packages/react/src/styles.css` — `hbfs-grid-print-mode` class.
- Modify: `packages/react/src/index.ts` — export `downloadBlob`, `printGrid`, `PrintGridOptions`.

Excel:

- Modify: `packages/export-excel/package.json` — add `@hbfs-grid/core` dep + `exceljs` devDependency.
- Modify: `packages/export-excel/src/index.ts` — real exports.
- Create: `packages/export-excel/src/build-excel-workbook.ts`
- Create: `packages/export-excel/src/build-excel-workbook.test.ts`
- Create: `packages/export-excel/src/style-cell.ts`
- Create: `packages/export-excel/src/style-cell.test.ts`
- Modify: `packages/export-excel/README.md`
- Modify: `vitest.config.ts` — add `@hbfs-grid/export-excel` workspace alias.

base-ui:

- Create: `packages/base-ui/src/exports/export-menu.tsx`
- Create: `packages/base-ui/src/exports/export-menu.test.tsx`
- Modify: `packages/base-ui/src/index.ts`

Docs / examples / changeset:

- Modify: `apps/examples/src/basic.tsx` — export/print controls.
- Create: `apps/examples/tests/hbfs-grid-export-print.spec.ts`
- Create: `docs/guides/export-print.md` (per-phase docs section)
- Modify: `docs/plans/INDEX.md`
- Create: `.changeset/phase-15-export-print.md`

---

## Implementation Tasks

### Task 1: Define `ExportRequest<TRow>` and change the adapter seam (T0.8)

**Files:**

- Create: `packages/core/src/adapter/export-request.ts`
- Modify: `packages/core/src/adapter/adapter.ts` (lines 1–45)
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/adapter/export-request.test.ts` (Create)

- [ ] **Step 1: Write failing type/contract test**

Create `packages/core/src/adapter/export-request.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { ExportRequest, ExportSelectionPayload } from "./export-request";
import { isAllFilteredRequest, isSelectionRequest } from "./export-request";

interface Row {
  id: string;
  amount: number;
}

describe("ExportRequest", () => {
  it("models an all-filtered request without a range", () => {
    const request: ExportRequest<Row> = {
      scope: "all-filtered",
      format: "csv",
      sort: [{ field: "amount", direction: "asc" }],
    };
    // @ts-expect-error range is intentionally absent from ExportRequest
    request.range;
    expect(isAllFilteredRequest(request)).toBe(true);
    expect(isSelectionRequest(request)).toBe(false);
  });

  it("models an all-matching selection request carrying only excludedRowIds", () => {
    const selection: ExportSelectionPayload = { kind: "all-matching", excludedRowIds: ["2"] };
    const request: ExportRequest<Row> = {
      scope: "selection",
      format: "csv",
      filter: { kind: "predicate", predicate: { field: "amount", op: "gt" as never, value: 0 } },
      selection,
    };
    expect(isSelectionRequest(request)).toBe(true);
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/adapter/export-request.test.ts`

Expected: FAIL — `export-request.ts` does not exist.

- [ ] **Step 3: Implement `export-request.ts`**

Create `packages/core/src/adapter/export-request.ts`:

```ts
import type { ExportFormat } from "./capabilities";
import type { AggregationClause, FilterExpr, GroupClause, SortClause } from "./query";

export type ExportSelectionPayload =
  | { kind: "explicit"; rowIds: readonly string[] }
  | { kind: "all-matching"; excludedRowIds: readonly string[] };

/**
 * Viewport-independent export descriptor. Reuses Query view fields but omits `range`:
 * an export targets a scope (all matching rows, or a selection), never a single page.
 */
export interface ExportRequest<TRow> {
  scope: "all-filtered" | "selection";
  format: ExportFormat;
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  /** Required when scope === "selection". For all-matching the matched set is request.filter. */
  selection?: ExportSelectionPayload;
  /** Default false: pinned rows are excluded unless explicitly requested. */
  includePinned?: boolean;
}

export const isAllFilteredRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "all-filtered" } => request.scope === "all-filtered";

export const isSelectionRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "selection" } => request.scope === "selection";
```

- [ ] **Step 4: Change the adapter seam**

In `packages/core/src/adapter/adapter.ts`, replace the `exportRows` signature (currently lines 40–44) and update imports. Replace:

```ts
import type { Query } from "./query";
```

with:

```ts
import type { ExportRequest } from "./export-request";
import type { Query } from "./query";
```

and replace the `exportRows` member:

```ts
  exportRows?(
    request: ExportRequest<TRow>,
    ctx?: { signal?: AbortSignal },
  ): Promise<AdapterResult<Blob | string | Uint8Array>>;
```

(Note: `ExportFormat` import on line 1 is now only needed if still referenced elsewhere in the file; keep the existing `import type { AdapterCapabilities, ExportFormat } from "./capabilities";` since `ExportFormat` flows through `ExportRequest` indirectly but is not referenced directly here — drop `ExportFormat` from this import if oxlint flags it unused.)

- [ ] **Step 5: Export from core index**

In `packages/core/src/index.ts`, after the `query` type export block (around line 35), add:

```ts
export type { ExportRequest, ExportSelectionPayload } from "./adapter/export-request";
export { isAllFilteredRequest, isSelectionRequest } from "./adapter/export-request";
```

- [ ] **Step 6: Run test and verify PASS**

Run: `bun run test -- packages/core/src/adapter/export-request.test.ts`

Expected: PASS. The `// @ts-expect-error range` line confirms `range` is absent.

- [ ] **Step 7: Run typecheck (expect failure to surface in InMemory only — fixed in Task 3)**

Run: `bun run typecheck`

Expected: FAIL only at `packages/core/src/in-memory-adapter/in-memory-adapter.ts` (its `exportRows(query, format)` no longer matches the seam). This is expected and fixed in Task 3.

- [ ] **Step 8: Commit**

Commit: `feat(core): add viewport-independent ExportRequest and change adapter exportRows seam`

### Task 2: Shared raw/formatted value extractor

**Files:**

- Create: `packages/core/src/export/extract-row-values.ts`
- Create: `packages/core/src/export/extract-row-values.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/core/src/export/extract-row-values.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import { extractExportColumns, extractRowValuesRaw } from "./extract-row-values";

interface Row {
  id: string;
  amount: number;
  when: Date;
}

const columns: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "when", field: "when", type: "date" },
  { id: "actions", type: "actions", actions: [] },
];

describe("extract-row-values", () => {
  it("drops actions columns from the export column set", () => {
    expect(extractExportColumns(columns).map((c) => c.id)).toEqual(["amount", "when"]);
  });

  it("returns native typed values (numbers and Dates stay typed)", () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const values = extractRowValuesRaw({ id: "a", amount: -5, when }, extractExportColumns(columns));
    expect(values).toEqual([-5, when]);
    expect(values[0]).toBeTypeOf("number");
    expect(values[1]).toBeInstanceOf(Date);
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/export/extract-row-values.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Implement extractor**

Create `packages/core/src/export/extract-row-values.ts`:

```ts
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";

/** Export column set: every column except actions columns. */
export const extractExportColumns = <TRow>(
  columns: readonly ColumnDef<TRow>[],
): readonly ColumnDef<TRow>[] => columns.filter((column) => column.type !== "actions");

/** Header label for an export column (header text, falling back to id). */
export const extractColumnHeader = <TRow>(column: ColumnDef<TRow>): string =>
  column.header ?? column.id;

/**
 * Raw extraction: returns NATIVE values (numbers/Dates/booleans stay typed).
 * Downstream text writers (CSV, XLSX string cells, copy-TSV) own formatting and
 * formula-injection sanitization; this extractor never stringifies or quotes.
 */
export const extractRowValueRaw = <TRow>(column: ColumnDef<TRow>, row: TRow): unknown => {
  if (isFieldBackedColumn(column) || column.valueGetter) {
    return getColumnValue(column, row);
  }
  return undefined;
};

export const extractRowValuesRaw = <TRow>(
  row: TRow,
  columns: readonly ColumnDef<TRow>[],
): readonly unknown[] => columns.map((column) => extractRowValueRaw(column, row));
```

- [ ] **Step 4: Export from core index**

In `packages/core/src/index.ts` add (after the `default-format-value` export, around line 94):

```ts
export {
  extractColumnHeader,
  extractExportColumns,
  extractRowValueRaw,
  extractRowValuesRaw,
} from "./export/extract-row-values";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/core/src/export/extract-row-values.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

Commit: `feat(core): add shared native-value export extractor`

### Task 3: Formula-injection sanitizer + RFC-4180 CSV builder; re-route InMemory CSV + stop slicing

**Files:**

- Create: `packages/core/src/export/sanitize-formula.ts`
- Create: `packages/core/src/export/sanitize-formula.test.ts`
- Create: `packages/core/src/export/build-csv.ts`
- Create: `packages/core/src/export/build-csv.test.ts`
- Modify: `packages/core/src/in-memory-adapter/export-csv.ts`
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.ts` (lines 242–272)
- Modify: `packages/core/src/in-memory-adapter/in-memory-adapter.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing sanitizer test**

Create `packages/core/src/export/sanitize-formula.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { sanitizeFormula } from "./sanitize-formula";

describe("sanitizeFormula", () => {
  it("prefix-quotes strings starting with =, +, -, or @", () => {
    expect(sanitizeFormula("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(sanitizeFormula("+1")).toBe("'+1");
    expect(sanitizeFormula("-cmd")).toBe("'-cmd");
    expect(sanitizeFormula("@user")).toBe("'@user");
  });

  it("leaves ordinary strings untouched", () => {
    expect(sanitizeFormula("matched")).toBe("matched");
    expect(sanitizeFormula("")).toBe("");
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/export/sanitize-formula.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Implement sanitizer**

Create `packages/core/src/export/sanitize-formula.ts`:

```ts
/**
 * Formula-injection guard for STRING/FORMATTED output only. Native numeric/date values
 * must never be passed here (a raw numeric -5 must not be quoted). Prefixes a single
 * quote before a leading =, +, -, or @ so spreadsheets do not evaluate the cell.
 */
export const sanitizeFormula = (value: string): string =>
  /^[=+\-@]/.test(value) ? `'${value}` : value;
```

- [ ] **Step 4: Write failing CSV builder test**

Create `packages/core/src/export/build-csv.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildCsv } from "./build-csv";

describe("buildCsv", () => {
  const header = ["status", "amount"];

  it("quotes fields containing the delimiter, quotes, CR, or LF (RFC-4180)", () => {
    const csv = buildCsv({
      header,
      rows: [["a,b", 'he said "hi"'], ["line1\nline2", "ok"]],
    });
    expect(csv).toBe(
      'status,amount\r\n"a,b","he said ""hi"""\r\n"line1\nline2",ok',
    );
  });

  it("formula-quotes leading =,+,-,@ on string cells but never on native numbers", () => {
    const csv = buildCsv({ header, rows: [["=cmd", -5]] });
    expect(csv).toBe("status,amount\r\n'=cmd,-5");
  });

  it("renders Date cells as ISO strings, null/undefined as empty", () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const csv = buildCsv({ header: ["when", "x"], rows: [[when, null]] });
    expect(csv).toBe("when,x\r\n2026-01-01T00:00:00.000Z,");
  });

  it("supports a custom delimiter and quotes fields containing it", () => {
    const csv = buildCsv({ header, rows: [["a;b", "c"]], options: { delimiter: ";" } });
    expect(csv).toBe('status;amount\r\n"a;b";c');
  });

  it("prepends a UTF-8 BOM when requested", () => {
    const csv = buildCsv({ header, rows: [["a", 1]], options: { bom: true } });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
  });
});
```

- [ ] **Step 5: Run and verify FAIL**

Run: `bun run test -- packages/core/src/export/build-csv.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 6: Implement CSV builder**

Create `packages/core/src/export/build-csv.ts`:

```ts
import { sanitizeFormula } from "./sanitize-formula";

export interface CsvBuilderOptions {
  /** Field delimiter. Default ",". */
  delimiter?: string;
  /** Prepend a UTF-8 BOM (U+FEFF). Default false. */
  bom?: boolean;
  /** Record separator. Default "\r\n" (RFC-4180). */
  newline?: "\r\n" | "\n";
}

export interface BuildCsvInput {
  header: readonly string[];
  /** Each cell is already RAW (native). The builder owns stringify + sanitize + quote. */
  rows: readonly (readonly unknown[])[];
  options?: CsvBuilderOptions;
}

const stringifyCell = (value: unknown): string => {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return sanitizeFormula(value);
  // Numbers/booleans/bigints are native, non-string output: never formula-quoted.
  return String(value);
};

const quoteField = (field: string, delimiter: string): string => {
  const needsQuote =
    field.includes(delimiter) ||
    field.includes('"') ||
    field.includes("\r") ||
    field.includes("\n");
  return needsQuote ? `"${field.replaceAll('"', '""')}"` : field;
};

export const buildCsv = ({ header, rows, options }: BuildCsvInput): string => {
  const delimiter = options?.delimiter ?? ",";
  const newline = options?.newline ?? "\r\n";
  const encodeRow = (cells: readonly unknown[]): string =>
    cells.map((cell) => quoteField(stringifyCell(cell), delimiter)).join(delimiter);

  const lines = [
    header.map((label) => quoteField(label, delimiter)).join(delimiter),
    ...rows.map(encodeRow),
  ];
  const body = lines.join(newline);
  return options?.bom ? `﻿${body}` : body;
};
```

Note: header labels are caller-provided and may legitimately begin with `=` (e.g. a column literally named `=rate`); the builder quotes the delimiter/CR/LF/`"` on headers but does **not** formula-sanitize header labels (only data cells run through `stringifyCell`). This matches the existing adapter CSV behavior where headers are escaped, not formula-quoted.

- [ ] **Step 7: Re-route the legacy InMemory CSV through the shared modules**

Rewrite `packages/core/src/in-memory-adapter/export-csv.ts` to delegate (preserving its current raw-value, formula-safe, RFC-4180 behavior):

```ts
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
```

- [ ] **Step 8: Write failing InMemory `exportRows(request)` test (stop slicing)**

Add to `packages/core/src/in-memory-adapter/in-memory-adapter.test.ts`:

```ts
it("exportRows(all-filtered) exports every matching row, not just one page", async () => {
  const adapter = new InMemoryAdapter({
    rows: [
      { id: "1", status: "break", amount: 30 },
      { id: "2", status: "matched", amount: 10 },
      { id: "3", status: "break", amount: 20 },
    ],
    columns: [
      { id: "status", field: "status", type: "string" },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: (row) => row.id,
  });

  const result = await adapter.exportRows({
    scope: "all-filtered",
    format: "csv",
    filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
    sort: [{ field: "amount", direction: "asc" }],
  });

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value).toBe("status,amount\r\nbreak,20\r\nbreak,30");
  }
});

it("exportRows aborts when the signal is already aborted", async () => {
  const adapter = new InMemoryAdapter({
    rows: [{ id: "1", status: "break", amount: 30 }],
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (row) => row.id,
  });
  const controller = new AbortController();
  controller.abort();
  const result = await adapter.exportRows(
    { scope: "all-filtered", format: "csv" },
    { signal: controller.signal },
  );
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("aborted");
});
```

Ensure `Operator` is imported at the top of the test file (it already imports from `../filtering/operators` in the existing suite; if not, add `import { Operator } from "../filtering/operators";`).

- [ ] **Step 9: Run and verify FAIL**

Run: `bun run test -- packages/core/src/in-memory-adapter/in-memory-adapter.test.ts`

Expected: FAIL — `exportRows` still expects `(query, format)`.

- [ ] **Step 10: Reimplement InMemory `exportRows(request)`**

In `packages/core/src/in-memory-adapter/in-memory-adapter.ts`:

Replace the import line 9 region to add the export-request type:

```ts
import type { ExportRequest } from "../adapter/export-request";
import type { Query, SortClause } from "../adapter/query";
```

Replace the entire `exportRows` method (lines 242–272) with a request-driven, non-paginating implementation that resolves the export scope, materializes the full matched set, and never slices:

```ts
  async exportRows(
    request: ExportRequest<TRow>,
    ctx: { signal?: AbortSignal } = {},
  ): Promise<AdapterResult<string>> {
    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The export was aborted."));
    }

    if (request.format !== "csv" || !this.capabilities.exportFormats.includes(request.format)) {
      return err(gridError("validation", `Export format "${request.format}" is not supported.`));
    }

    // ExportRequest omits range; reuse the view-shaping query fields with a full-extent range
    // so #materialize validates filter/sort/groupBy but we keep ALL matching rows (no #paginate).
    const query: Query<TRow> = {
      range: { kind: this.capabilities.pagination, ...this.#fullRange() } as Query<TRow>["range"],
      ...(request.filter !== undefined ? { filter: request.filter } : {}),
      ...(request.sort !== undefined ? { sort: request.sort } : {}),
      ...(request.groupBy !== undefined ? { groupBy: request.groupBy } : {}),
      ...(request.aggregations !== undefined ? { aggregations: request.aggregations } : {}),
    };

    const materialized = this.#materialize(query);
    if (!materialized.ok) {
      return materialized;
    }

    let rows = materialized.value.rows;
    if (request.scope === "selection" && request.selection) {
      rows = this.#applySelection(rows, request.selection);
    }

    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The export was aborted."));
    }

    const exportRows = request.includePinned
      ? [...this.#pinnedTop, ...rows, ...this.#pinnedBottom]
      : rows;

    return ok(exportCsv(exportRows, this.columns));
  }

  #fullRange(): { offset: number; limit: number } | { cursor?: string; direction: "next"; limit: number } {
    return this.capabilities.pagination === "offset"
      ? { offset: 0, limit: Number.MAX_SAFE_INTEGER }
      : { direction: "next", limit: Number.MAX_SAFE_INTEGER };
  }

  #applySelection(
    rows: readonly TRow[],
    selection: NonNullable<ExportRequest<TRow>["selection"]>,
  ): readonly TRow[] {
    if (selection.kind === "explicit") {
      const ids = new Set(selection.rowIds);
      return rows.filter((row) => ids.has(this.#getRowId(row)));
    }
    const excluded = new Set(selection.excludedRowIds);
    return rows.filter((row) => !excluded.has(this.#getRowId(row)));
  }
```

The `#validateRange` call is removed from the export path because `ExportRequest` has no consumer-supplied range; the synthesized full-extent range always matches `capabilities.pagination`. Drop the now-unused `ExportFormat` import only if oxlint flags it; `ExportFormat` is still referenced via `supportedExportFormats`, so keep it.

- [ ] **Step 10b: Migrate the pre-existing exportRows tests to the ExportRequest shape**

The current suite has export tests calling the old `exportRows(query, format)` signature (in `in-memory-adapter.test.ts`, the `it` blocks at lines ~567–730: "exports filtered and sorted CSV without actions columns", "exports only the requested range to CSV", "prefixes formula-like CSV values", "exports dates, nullish values, id headers, computed custom columns, and blank custom cells", "validates export format and aborts export through GridError", "rejects xlsx export even if capabilities are overridden to include it", "returns validation and adapter errors from export before CSV generation"). Migrate them:

- Replace `exportRows({ range, filter, sort }, "csv")` → `exportRows({ scope: "all-filtered", format: "csv", filter, sort })`. Drop the `range` field entirely.
- **Delete** "exports only the requested range to CSV" — range slicing is intentionally gone; the all-filtered export returns every matching row. The replacement is the new "all-filtered exports every matching row" test added in Step 8.
- Keep "prefixes formula-like CSV values" and "exports dates, nullish values…": rewrite to the request shape; the expected CSV strings are unchanged (the shared builder/sanitizer preserve behavior).
- Keep the format-validation/abort assertions (`xlsx` → validation error; pre-aborted signal → aborted error) but in the request shape (`{ scope: "all-filtered", format: "xlsx" }`).
- **Delete** the range-validation export cases ("returns validation and adapter errors from export before CSV generation" parts that assert a consumer `range` is rejected, including the cursor-range and offset/cursor mismatch sub-assertions): `ExportRequest` carries no consumer range, so those error paths no longer exist on the export seam. The query-validation case (a `Contains` filter on a number column) should be kept and rewritten to `{ scope: "all-filtered", format: "csv", filter }`, asserting the same validation error — `#materialize` still validates the filter.

- [ ] **Step 11: Run and verify PASS**

Run: `bun run test -- packages/core/src/in-memory-adapter/in-memory-adapter.test.ts packages/core/src/export/sanitize-formula.test.ts packages/core/src/export/build-csv.test.ts`

Expected: PASS.

- [ ] **Step 12: Export new modules from core index**

In `packages/core/src/index.ts` add:

```ts
export { buildCsv } from "./export/build-csv";
export type { BuildCsvInput, CsvBuilderOptions } from "./export/build-csv";
export { sanitizeFormula } from "./export/sanitize-formula";
```

- [ ] **Step 13: Run typecheck**

Run: `bun run typecheck`

Expected: PASS (InMemory now matches the new seam).

- [ ] **Step 14: Commit**

Commit: `feat(core): add RFC-4180 CSV builder, formula sanitizer, and request-driven InMemory export`

### Task 4: `getLoadedRows` / `getLoadedRowIds` on `GridApi`

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (lines 73–77)
- Modify: `packages/core/src/grid/create-grid.ts` (after `getRenderRow`, ~line 1713)
- Create: `packages/core/src/grid/create-grid.export.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/core/src/grid/create-grid.export.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const rows: Row[] = [
  { id: "1", status: "break", amount: 30 },
  { id: "2", status: "matched", amount: 10 },
  { id: "3", status: "break", amount: 20 },
];

const columns = [
  { id: "status", field: "status", type: "string" as const },
  { id: "amount", field: "amount", type: "number" as const },
];

// Mirrors the drain idiom in create-grid.commands.test.ts (ManualScheduler has tick()/advance(),
// not flush()): tick frames then yield two microtasks so adapter promises settle.
const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const makeGrid = async () => {
  const scheduler = createManualScheduler();
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
  const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler });
  grid.start();
  await drain(scheduler);
  return { grid, scheduler };
};

describe("getLoadedRows / getLoadedRowIds", () => {
  it("returns the loaded data rows in projection order", async () => {
    const { grid } = await makeGrid();
    expect(grid.getLoadedRowIds()).toEqual(["1", "2", "3"]);
    expect(grid.getLoadedRows().map((row) => row.id)).toEqual(["1", "2", "3"]);
  });

  it("excludes synthetic rows from loaded data rows", async () => {
    const { grid } = await makeGrid();
    expect(grid.getLoadedRows().every((row) => typeof row.id === "string")).toBe(true);
  });
});
```

Confirm `createManualScheduler` is exported from `../testing/manual-scheduler` (it is — see `packages/core/src/testing/index.ts`). Use the same flush idiom already present in `create-grid.commands.test.ts`.

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/grid/create-grid.export.test.ts`

Expected: FAIL — methods do not exist.

- [ ] **Step 3: Add API surface**

In `packages/core/src/grid/grid-api.ts`, in the `GridApi<TRow>` interface after `getFormattedCellValue` (line 77), add:

```ts
  getLoadedRows(): readonly TRow[];
  getLoadedRowIds(): readonly string[];
```

- [ ] **Step 4: Implement in create-grid**

In `packages/core/src/grid/create-grid.ts`, the closure already maintains `rowById` (a `Map<string, TRow>`, line 525) populated in **projection order** by `refreshRowByIdFromCache` iterating `getEntryRenderRows` and setting only `kind === "data"` rows (lines 567–576). `Map` preserves insertion order, so iterate it directly. Add, immediately after the `getRenderRow` method (~line 1713):

```ts
    getLoadedRows() {
      return [...rowById.values()];
    },
    getLoadedRowIds() {
      return [...rowById.keys()];
    },
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/core/src/grid/create-grid.export.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

Commit: `feat(core): add getLoadedRows and getLoadedRowIds for the client-side loaded export scope`

### Task 5: `exportData` orchestrator types + scope resolver (loaded scope)

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `ExportDataOptions`, `ExportResult`, `exportData`)
- Modify: `packages/core/src/grid/create-grid.ts` (implement `exportData`)
- Modify: `packages/core/src/grid/create-grid.export.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing test for the `loaded` scope (client-side, no adapter)**

Add to `packages/core/src/grid/create-grid.export.test.ts`:

```ts
describe("exportData", () => {
  it("loaded scope builds CSV from getLoadedRows without calling the adapter", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "loaded" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.format).toBe("csv");
      expect(result.value.rowCount).toBe(3);
      expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nmatched,10\r\nbreak,20");
    }
  });

  it("loaded scope with values=formatted runs cells through getFormattedCellValue", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "loaded", values: "formatted" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      // amount is a number column formatted via Intl; default locale renders plain integers here.
      expect(result.value.content).toContain("break,30");
    }
  });

  it("reports a validation error for an unsupported non-csv format on the loaded scope", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "xlsx", scope: "loaded" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("aborts when the provided signal is already aborted", async () => {
    const { grid } = await makeGrid();
    const controller = new AbortController();
    controller.abort();
    const result = await grid.exportData({ format: "csv", scope: "loaded", signal: controller.signal });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
  });

  it("all-filtered scope delegates to adapter.exportRows", async () => {
    const { grid } = await makeGrid();
    const result = await grid.exportData({ format: "csv", scope: "all-filtered" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.content).toBe("status,amount\r\nbreak,30\r\nmatched,10\r\nbreak,20");
      // Adapter returns serialized content; client cannot know the server row count, so it is -1.
      expect(result.value.rowCount).toBe(-1);
    }
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/grid/create-grid.export.test.ts`

Expected: FAIL — `exportData` missing.

- [ ] **Step 3: Add API types**

In `packages/core/src/grid/grid-api.ts`, add imports at top:

```ts
import type { ExportFormat } from "../adapter/capabilities";
import type { CsvBuilderOptions } from "../export/build-csv";
```

Add the option/result interfaces above the `GridApi` interface (after `CreateGridOptions`):

```ts
export interface ExportDataOptions<TRow> {
  format: ExportFormat;
  /** "all-filtered"/"selection" go through the adapter; "loaded" is client-side. Default "all-filtered". */
  scope?: "all-filtered" | "selection" | "loaded";
  /** "raw" (default) emits native values; "formatted" emits display strings. */
  values?: "raw" | "formatted";
  includePinned?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { exported: number; total?: number }) => void;
  csv?: CsvBuilderOptions;
  /** Reserved for non-CSV writers (e.g. an injected workbook builder from @hbfs-grid/export-excel). */
  buildContent?: ExportContentBuilder<TRow>;
}

export interface ExportResult {
  format: ExportFormat;
  content: string | Blob | Uint8Array;
  rowCount: number;
}

export interface ExportContentInput<TRow> {
  columns: readonly import("../columns/column-def").ColumnDef<TRow>[];
  header: readonly string[];
  rows: readonly TRow[];
  rawValues: readonly (readonly unknown[])[];
  formattedValues: readonly (readonly string[])[];
}

export type ExportContentBuilder<TRow> = (
  input: ExportContentInput<TRow>,
) => Promise<string | Blob | Uint8Array> | string | Blob | Uint8Array;
```

In the `GridApi<TRow>` interface, after `getLoadedRowIds()` (added in Task 4), add:

```ts
  exportData(opts: ExportDataOptions<TRow>): Promise<AdapterResult<ExportResult>>;
```

- [ ] **Step 4: Implement `exportData` in create-grid**

In `packages/core/src/grid/create-grid.ts`, add to the top-of-file imports:

```ts
import type { ExportRequest } from "../adapter/export-request";
import { buildCsv } from "../export/build-csv";
import {
  extractColumnHeader,
  extractExportColumns,
  extractRowValuesRaw,
} from "../export/extract-row-values";
```

`adapter`, `getRowId`, `currentViewQuery`, `normalized`, `formatContext`, and `subscriptionsStore` are already in closure scope. Add the method immediately after `getLoadedRowIds` (Task 4):

```ts
    async exportData(opts) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (opts.signal?.aborted) {
        return err(gridError("aborted", "The export was aborted."));
      }

      const scope = opts.scope ?? "all-filtered";
      const exportColumns = extractExportColumns(adapter.columns);
      const header = exportColumns.map(extractColumnHeader);
      const values = opts.values ?? "raw";

      const finishWithRows = async (rows: readonly TRow[]): Promise<AdapterResult<ExportResult>> => {
        if (opts.signal?.aborted) {
          return err(gridError("aborted", "The export was aborted."));
        }
        const rawValues = rows.map((row) => extractRowValuesRaw(row, exportColumns));
        opts.onProgress?.({ exported: rows.length, total: rows.length });

        if (opts.buildContent) {
          const formattedValues =
            values === "formatted" ? rows.map(formatRowForExport) : ([] as string[][]);
          const content = await opts.buildContent({
            columns: exportColumns,
            header,
            rows,
            rawValues,
            formattedValues,
          });
          return ok({ format: opts.format, content, rowCount: rows.length });
        }

        if (opts.format !== "csv") {
          return err(
            gridError("validation", `Export format "${opts.format}" requires a content builder.`),
          );
        }

        const csvRows =
          values === "formatted" ? rows.map((row) => formatRowForExport(row)) : rawValues;
        const content = buildCsv({
          header,
          rows: csvRows,
          ...(opts.csv !== undefined ? { options: opts.csv } : {}),
        });
        return ok({ format: opts.format, content, rowCount: rows.length });
      };

      if (scope === "loaded") {
        return finishWithRows(api.getLoadedRows());
      }

      if (!adapter.exportRows) {
        return err(gridError("validation", "Adapter does not support server-side export."));
      }

      const request: ExportRequest<TRow> = {
        scope: scope === "selection" ? "selection" : "all-filtered",
        format: opts.format,
        ...(currentViewQuery.filter !== undefined ? { filter: currentViewQuery.filter } : {}),
        ...(currentViewQuery.sort !== undefined ? { sort: currentViewQuery.sort } : {}),
        ...(currentViewQuery.groupBy !== undefined ? { groupBy: currentViewQuery.groupBy } : {}),
        ...(currentViewQuery.aggregations !== undefined
          ? { aggregations: currentViewQuery.aggregations }
          : {}),
        ...(opts.includePinned !== undefined ? { includePinned: opts.includePinned } : {}),
      };

      if (scope === "selection") {
        const selectionPayload = buildExportSelectionPayload(currentViewQuery.filter);
        if (!selectionPayload.ok) return selectionPayload;
        request.selection = selectionPayload.value;
      }

      const exportResult = await adapter.exportRows(
        request,
        opts.signal !== undefined ? { signal: opts.signal } : {},
      );
      if (!exportResult.ok) return exportResult;
      // Adapter returns serialized content directly; rowCount is unknown server-side, so
      // report the loaded count as a best-effort progress signal only when client-cached.
      return ok({ format: opts.format, content: exportResult.value, rowCount: -1 });
    },
```

Add two private helpers inside the closure (near `getEntryRenderRows`):

```ts
  const formatRowForExport = (row: TRow): readonly string[] => {
    const rowId = getRowId(row);
    return extractExportColumns(adapter.columns).map((column) =>
      api.getFormattedCellValue(rowId, column.id),
    );
  };

  const buildExportSelectionPayload = (
    effectiveFilter: FilterExpr<TRow> | undefined,
  ): AdapterResult<ExportSelectionPayload> => {
    const selection = subscriptionsStore.getSnapshot().selection;
    if (selection.kind === "explicit") {
      return ok({ kind: "explicit", rowIds: [...selection.rowIds] });
    }
    // All-matching: the matched set is defined by request.filter; assert the originating
    // selection scope filter canonically equals the effective filter (T0.8 invariant).
    const selectionFilter = getSelectionScopeFilter(selection);
    const left = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(selectionFilter !== undefined ? { filter: selectionFilter } : {}),
    });
    const right = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(effectiveFilter !== undefined ? { filter: effectiveFilter } : {}),
    });
    if (!left.ok) return left;
    if (!right.ok) return right;
    if (left.value !== right.value) {
      return err(
        gridError(
          "validation",
          "Export selection scope filter does not match the active view filter.",
        ),
      );
    }
    return ok({ kind: "all-matching", excludedRowIds: [...selection.excludedRowIds] });
  };
```

where `getSelectionScopeFilter` reads `selection.scope?.filter` if the live `Selection` carries an `AllMatchingScope` (T0.2), otherwise falls back to the legacy `selection.query.filter`:

```ts
  const getSelectionScopeFilter = (
    selection: Extract<Selection<TRow>, { kind: "all-matching" }>,
  ): FilterExpr<TRow> | undefined => {
    const withScope = selection as { scope?: { filter?: FilterExpr<TRow> } };
    if (withScope.scope) return withScope.scope.filter;
    const withQuery = selection as { query?: { filter?: FilterExpr<TRow> } };
    return withQuery.query?.filter;
  };
```

> GAP (recorded in return): The `getSelectionScopeFilter` shim straddles the pre/post-T0.2 selection shape. Once T0.2 lands and the all-matching variant stores `scope: AllMatchingScope`, simplify to `selection.scope?.filter` and delete the legacy `query` branch. This plan keeps the shim so Phase 15 compiles on either side of the T0.2 merge.

Add the needed imports to `create-grid.ts`:

```ts
import type { ExportSelectionPayload } from "../adapter/export-request";
import type { FilterExpr } from "../adapter/query"; // (already imported — confirm)
import { canonicalizeViewQuery } from "./query-key"; // (confirm not already imported)
import type { ExportResult } from "./grid-api"; // type-only for the return annotation
```

(`canonicalizeViewQuery` is already imported in `create-grid.ts`'s neighborhood via `computeViewKey`; verify and avoid a duplicate import. `FilterExpr` is already imported. `Selection` type is imported. Only add what is missing.)

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/core/src/grid/create-grid.export.test.ts`

Expected: PASS.

- [ ] **Step 6: Export option types from core index**

In `packages/core/src/index.ts`, extend the `grid-api` type export block:

```ts
export type {
  CreateGridOptions,
  ExportContentBuilder,
  ExportContentInput,
  ExportDataOptions,
  ExportResult,
  GridApi,
} from "./grid/grid-api";
```

- [ ] **Step 7: Run typecheck**

Run: `bun run typecheck`

Expected: PASS.

- [ ] **Step 8: Commit**

Commit: `feat(core): add abortable exportData orchestrator with loaded/all-filtered/selection scopes`

### Task 6: Capability-gated export-request assertions in the contract suite

**Files:**

- Modify: `packages/core/src/testing/adapter-contract.ts`

- [ ] **Step 1: Write failing contract assertions**

Add a new `it` block inside `adapterContract(...)` in `packages/core/src/testing/adapter-contract.ts`, gated on declared export support:

```ts
    it("exportRows honors all-filtered scope without slicing when export is supported", async () => {
      const adapter = createAdapter();
      if (!adapter.exportRows || adapter.capabilities.exportFormats.length === 0) return;

      const result = await adapter.exportRows({
        scope: "all-filtered",
        format: "csv",
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        },
        sort: [{ field: "amount", direction: "asc" }],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        // Both "break" rows must be present (no pagination slice to 1).
        const text = typeof result.value === "string" ? result.value : "";
        expect(text).toContain("20");
        expect(text).toContain("30");
      }
    });

    it("exportRows returns an aborted error for a pre-aborted signal", async () => {
      const adapter = createAdapter();
      if (!adapter.exportRows) return;
      const controller = new AbortController();
      controller.abort();
      const result = await adapter.exportRows(
        { scope: "all-filtered", format: "csv" },
        { signal: controller.signal },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("aborted");
    });
```

- [ ] **Step 2: Run and verify PASS (InMemory already satisfies it)**

Run: `bun run test -- packages/core/src/testing/adapter-contract.test.ts`

Expected: PASS — the InMemory adapter wired in `adapter-contract.test.ts` satisfies these. (If FAIL, fix the InMemory implementation from Task 3, not the test.)

- [ ] **Step 3: Commit**

Commit: `test(core): add capability-gated export-request assertions to the adapter contract`

### Task 7: React `downloadBlob`

**Files:**

- Create: `packages/react/src/exports/download-blob.ts`
- Create: `packages/react/src/exports/download-blob.test.ts`
- Modify: `packages/react/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/react/src/exports/download-blob.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadBlob } from "./download-blob";

describe("downloadBlob", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates an object URL, clicks an anchor, and revokes the URL", () => {
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadBlob("status,amount\r\nbreak,30", "export.csv", "text/csv");

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
    vi.unstubAllGlobals();
  });

  it("passes a Blob/Uint8Array through to createObjectURL unchanged", () => {
    const createObjectURL = vi.fn(() => "blob:mock");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const bytes = new Uint8Array([1, 2, 3]);
    downloadBlob(bytes, "export.xlsx");

    const arg = createObjectURL.mock.calls[0]?.[0] as Blob;
    expect(arg).toBeInstanceOf(Blob);
    vi.unstubAllGlobals();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/react/src/exports/download-blob.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

Create `packages/react/src/exports/download-blob.ts`:

```ts
const DEFAULT_MIME = "application/octet-stream";

/**
 * Triggers a browser download. Strings/Uint8Arrays are wrapped in a Blob.
 * No-op outside the browser (no document).
 */
export const downloadBlob = (
  content: Blob | string | Uint8Array,
  fileName: string,
  mimeType: string = DEFAULT_MIME,
): void => {
  if (typeof document === "undefined") return;

  const blob =
    content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
};
```

- [ ] **Step 4: Export from react index**

In `packages/react/src/index.ts`, add:

```ts
export { downloadBlob } from "./exports/download-blob";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/react/src/exports/download-blob.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

Commit: `feat(react): add downloadBlob helper for export downloads`

### Task 8: Idempotent `printGrid` (devirtualize → print → restore)

**Files:**

- Create: `packages/react/src/exports/print-grid.ts`
- Create: `packages/react/src/exports/print-grid.test.ts`
- Modify: `packages/react/src/styles.css`
- Modify: `packages/react/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/react/src/exports/print-grid.test.ts`. The test uses a fake `GridApi` partial that records `setViewport` calls and the snapshot, and a stubbed `window.print`. It asserts: print-mode class added; viewport widened to cover full extent; restore returns class/scroll/viewport/focus exactly once even if both `finally` and `afterprint` fire.

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot } from "@hbfs-grid/core";
import { printGrid } from "./print-grid";

const makeSnapshot = (overrides?: Partial<GridSnapshot<unknown>>): GridSnapshot<unknown> =>
  ({
    rows: [],
    rowsStartIndex: 0,
    rowIdByIndex: [],
    pinnedTop: [],
    pinnedBottom: [],
    viewport: {
      scrollTop: 120,
      scrollLeft: 0,
      containerHeight: 400,
      containerWidth: 800,
      rowHeight: 32,
    },
    columnLayout: { visibleStart: [], visibleMain: [], visibleEnd: [], totalWidth: 0 },
    highlights: new Map(),
    queryState: { kind: "idle" },
    selection: { kind: "explicit", rowIds: new Set() },
    scrollHeight: 6400,
    ...overrides,
  }) as unknown as GridSnapshot<unknown>;

const makeApi = (snapshot: GridSnapshot<unknown>) => {
  const setViewport = vi.fn();
  const focusCell = vi.fn();
  return {
    api: {
      getSnapshot: () => snapshot,
      setViewport,
      focusCell,
    } as unknown as GridApi<unknown>,
    setViewport,
    focusCell,
  };
};

describe("printGrid", () => {
  afterEach(() => vi.restoreAllMocks());

  it("adds the print-mode class, widens the viewport, prints, then restores once", () => {
    const root = document.createElement("div");
    root.className = "hbfs-grid";
    document.body.appendChild(root);
    const snapshot = makeSnapshot();
    const { api, setViewport } = makeApi(snapshot);
    const print = vi.spyOn(window, "print").mockImplementation(() => {});

    const restore = printGrid(api, { root });

    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(true);
    // Widened to cover the full scroll extent so the row pool mounts everything.
    expect(setViewport).toHaveBeenCalledWith(
      expect.objectContaining({ containerHeight: expect.any(Number), scrollTop: 0 }),
    );
    expect(print).toHaveBeenCalledTimes(1);

    // afterprint fires AND the returned restore() is called: restore must be idempotent.
    window.dispatchEvent(new Event("afterprint"));
    restore();

    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(false);
    // Original viewport restored exactly once after the two restore triggers.
    const restoreCalls = setViewport.mock.calls.filter(
      ([arg]) => (arg as { scrollTop?: number }).scrollTop === 120,
    );
    expect(restoreCalls).toHaveLength(1);
    root.remove();
  });

  it("still restores when window.print throws", () => {
    const root = document.createElement("div");
    root.className = "hbfs-grid";
    document.body.appendChild(root);
    const { api } = makeApi(makeSnapshot());
    vi.spyOn(window, "print").mockImplementation(() => {
      throw new Error("print failed");
    });

    expect(() => printGrid(api, { root })).toThrow("print failed");
    expect(root.classList.contains("hbfs-grid-print-mode")).toBe(false);
    root.remove();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/react/src/exports/print-grid.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Implement `printGrid`**

Create `packages/react/src/exports/print-grid.ts`:

```ts
import type { GridApi } from "@hbfs-grid/core";

export interface PrintGridOptions {
  /** The element carrying the `hbfs-grid` class to flag for print. Defaults to the closest .hbfs-grid. */
  root?: HTMLElement | null;
  /** Class toggled on the root during print. */
  printClassName?: string;
}

const DEFAULT_PRINT_CLASS = "hbfs-grid-print-mode";

const resolveRoot = (root: HTMLElement | null | undefined): HTMLElement | undefined => {
  if (root) return root;
  if (typeof document === "undefined") return undefined;
  const found = document.querySelector<HTMLElement>(".hbfs-grid");
  return found ?? undefined;
};

/**
 * Devirtualize → print → restore. Restoration is made idempotent with a guard so the
 * try/finally path and the one-shot `afterprint` listener cannot restore twice. Returns
 * a manual restore() (also idempotent) for callers that want to restore explicitly.
 */
export const printGrid = <TRow>(api: GridApi<TRow>, opts: PrintGridOptions = {}): (() => void) => {
  const printClassName = opts.printClassName ?? DEFAULT_PRINT_CLASS;
  const root = resolveRoot(opts.root);
  const snapshot = api.getSnapshot();
  const { viewport } = snapshot;
  const previousFocus = snapshot.focusedCell;

  // Full extent so the virtual row pool mounts every loaded/known row for printing.
  const fullExtent =
    snapshot.scrollHeight ??
    (snapshot.totalCount !== undefined
      ? snapshot.totalCount * viewport.rowHeight
      : viewport.containerHeight);

  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("afterprint", restore);
    }
    root?.classList.remove(printClassName);
    api.setViewport({
      scrollTop: viewport.scrollTop,
      scrollLeft: viewport.scrollLeft,
      containerHeight: viewport.containerHeight,
      containerWidth: viewport.containerWidth,
    });
    if (previousFocus) {
      api.focusCell(previousFocus.rowId, previousFocus.columnId);
    }
  };

  root?.classList.add(printClassName);
  api.setViewport({ scrollTop: 0, containerHeight: Math.ceil(fullExtent) });

  if (typeof window !== "undefined") {
    window.addEventListener("afterprint", restore, { once: true });
  }

  try {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  } finally {
    restore();
  }

  return restore;
};
```

> Note: on a browser, `afterprint` fires asynchronously after the print dialog closes; the `finally` path runs synchronously first and performs the restore, so the `{ once: true }` listener is a defensive belt-and-suspenders that the `restored` guard neutralizes. In headless test environments (`window.print` mocked, no real dialog) the guard guarantees a single restore even when both fire — exactly what the test asserts.

- [ ] **Step 4: Add print-mode CSS**

Append to `packages/react/src/styles.css`:

```css
.hbfs-grid-print-mode .hbfs-grid-viewport {
  overflow: visible;
  height: auto;
}

@media print {
  .hbfs-grid-print-mode .hbfs-grid-viewport {
    overflow: visible;
    height: auto;
  }
}
```

(The structural CSS only changes `overflow`/`height` of the private host to let the printer paginate; it adds no consumer-facing colors. Confirm `styles.css.audit.test.ts` still passes after this edit — see Step 6.)

- [ ] **Step 5: Export from react index**

In `packages/react/src/index.ts`, add:

```ts
export { printGrid } from "./exports/print-grid";
export type { PrintGridOptions } from "./exports/print-grid";
```

- [ ] **Step 6: Run and verify PASS (incl. styles audit)**

Run: `bun run test -- packages/react/src/exports/print-grid.test.ts packages/react/src/styles.css.audit.test.ts`

Expected: PASS. If the styles audit test enumerates an allowlist, add `hbfs-grid-print-mode` to the audit's known-class set per that test's mechanism (read the test first; do not guess the allowlist shape).

- [ ] **Step 7: Commit**

Commit: `feat(react): add idempotent printGrid devirtualize/print/restore orchestration`

### Task 9: Route copy-TSV string cells through the shared formula sanitizer

**Files:**

- Modify: `packages/react/src/interactions/copy-tsv.ts` (line 29 + cell push at 91–93)
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`

- [ ] **Step 1: Write failing test**

Add to `packages/react/src/interactions/copy-tsv.test.ts` a case asserting a formatted cell beginning with `=` is prefix-quoted in the TSV output (use the existing harness pattern in that file to build a snapshot/api where `getFormattedCellValue` returns `"=2+2"`):

```ts
it("formula-quotes formatted cells that begin with = + - or @", () => {
  const { api, snapshot } = makeCopyHarness({
    formatted: { "1": { value: "=2+2" } },
  });
  const result = buildTsvForRange({
    api,
    snapshot,
    range: { anchor: { rowId: "1", columnId: "value" }, focus: { rowId: "1", columnId: "value" } },
  });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.tsv).toBe("'=2+2");
});
```

Read `copy-tsv.test.ts` first to reuse its actual harness helper name and shape (`makeCopyHarness` is illustrative — match the existing test's construction of `api`/`snapshot`).

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/react/src/interactions/copy-tsv.test.ts`

Expected: FAIL — copy-TSV does not formula-quote.

- [ ] **Step 3: Apply the sanitizer to copy-TSV string cells**

In `packages/react/src/interactions/copy-tsv.ts`, import the shared sanitizer and compose it with the existing TSV whitespace sanitizer (TSV keeps its own newline/tab substitution; the formula prefix is applied once on the already-formatted string):

```ts
import { sanitizeFormula } from "@hbfs-grid/core";
```

Update the value push (lines 91–93) so copyable cells run through both: `sanitizeFormula` first (prefix-quote), then `sanitizeTsvValue` (tab/newline → space):

```ts
      fields.push(
        column.copyable
          ? sanitizeTsvValue(sanitizeFormula(api.getFormattedCellValue(rowId, column.id)))
          : "",
      );
```

`sanitizeTsvValue` (line 29) remains unchanged — TSV's own newline handling is preserved per §5 ("TSV keeps its own newline handling").

- [ ] **Step 4: Run and verify PASS**

Run: `bun run test -- packages/react/src/interactions/copy-tsv.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Commit: `fix(react): formula-quote copy-TSV string cells via the shared sanitizer`

### Task 10: `@hbfs-grid/export-excel` — `styleCell` + tone→fill mapper

**Files:**

- Modify: `packages/export-excel/package.json`
- Create: `packages/export-excel/src/style-cell.ts`
- Create: `packages/export-excel/src/style-cell.test.ts`
- Modify: `vitest.config.ts`

- [ ] **Step 1: Wire the package (deps + vitest alias)**

In `packages/export-excel/package.json`, add a workspace dependency on core and a dev dependency on ExcelJS (peer already declared), so the package can import core types and the test can import ExcelJS:

```json
  "dependencies": {
    "@hbfs-grid/core": "workspace:*"
  },
  "devDependencies": {
    "exceljs": "^4.4.0"
  },
  "peerDependencies": {
    "exceljs": "^4.4.0"
  },
```

In `vitest.config.ts`, add to `workspaceAlias`:

```ts
  "@hbfs-grid/export-excel": resolve("packages/export-excel/src/index.ts"),
```

Run `bun install` so the workspace dep resolves.

- [ ] **Step 2: Write failing test for styleCell + toneToFill**

Create `packages/export-excel/src/style-cell.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { styleCell, toneToFill } from "./style-cell";

describe("toneToFill", () => {
  it("maps the closed tone set to ARGB fills", () => {
    expect(toneToFill("success")).toBe("FFE6F4EA");
    expect(toneToFill("danger")).toBe("FFFCE8E6");
    expect(toneToFill("warning")).toBe("FFFEF7E0");
    expect(toneToFill("info")).toBe("FFE8F0FE");
    expect(toneToFill("neutral")).toBe("FFF1F3F4");
  });

  it("returns undefined for an unknown tone", () => {
    expect(toneToFill("plaid")).toBeUndefined();
  });
});

describe("styleCell", () => {
  it("produces an ExcelJS-compatible solid fill for a known tone", () => {
    expect(styleCell({ tone: "success" })).toEqual({
      fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F4EA" } },
    });
  });

  it("returns an empty style when no tone is provided or tone is unknown", () => {
    expect(styleCell({})).toEqual({});
    expect(styleCell({ tone: "plaid" })).toEqual({});
  });
});
```

- [ ] **Step 3: Run and verify FAIL**

Run: `bun run test -- packages/export-excel/src/style-cell.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 4: Implement styleCell + mapper**

Create `packages/export-excel/src/style-cell.ts`:

```ts
/** ExcelJS-compatible cell style subset (kept structural; no exceljs type import needed). */
export interface ExcelCellStyle {
  fill?: {
    type: "pattern";
    pattern: "solid";
    fgColor: { argb: string };
  };
}

const TONE_FILL: Readonly<Record<string, string>> = {
  success: "FFE6F4EA",
  danger: "FFFCE8E6",
  warning: "FFFEF7E0",
  info: "FFE8F0FE",
  neutral: "FFF1F3F4",
};

/** Default tone-token → ARGB fill. Returns undefined for tones outside the closed set. */
export const toneToFill = (tone: string): string | undefined => TONE_FILL[tone];

/**
 * Pure derivation of an ExcelJS cell style from class-name tokens. Phase-10-independent:
 * callers pass a resolved `tone` token; we never import the conditional-formatting deriver.
 */
export const styleCell = (classNames: { tone?: string }): ExcelCellStyle => {
  const argb = classNames.tone ? toneToFill(classNames.tone) : undefined;
  if (!argb) return {};
  return { fill: { type: "pattern", pattern: "solid", fgColor: { argb } } };
};
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/export-excel/src/style-cell.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

Commit: `feat(export-excel): add pure styleCell and tone-token to ARGB fill mapper`

### Task 11: `@hbfs-grid/export-excel` — workbook builder

**Files:**

- Create: `packages/export-excel/src/build-excel-workbook.ts`
- Create: `packages/export-excel/src/build-excel-workbook.test.ts`
- Modify: `packages/export-excel/src/index.ts`
- Modify: `packages/export-excel/README.md`

- [ ] **Step 1: Write failing test**

Create `packages/export-excel/src/build-excel-workbook.test.ts`:

```ts
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildExcelWorkbook } from "./build-excel-workbook";

describe("buildExcelWorkbook", () => {
  it("writes a header row and native-typed cells (numbers and Dates stay typed)", async () => {
    const when = new Date("2026-01-01T00:00:00.000Z");
    const bytes = await buildExcelWorkbook({
      sheetName: "Export",
      header: ["amount", "when", "label"],
      rows: [[-5, when, "=cmd"]],
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes));
    const sheet = workbook.getWorksheet("Export");
    expect(sheet?.getRow(1).values).toEqual([undefined, "amount", "when", "label"]);

    const dataRow = sheet?.getRow(2);
    expect(dataRow?.getCell(1).value).toBe(-5); // number stays numeric, NOT formula-quoted
    expect(dataRow?.getCell(2).value).toBeInstanceOf(Date);
    expect(dataRow?.getCell(3).value).toBe("'=cmd"); // string cell IS formula-sanitized
  });

  it("applies a tone fill when toneByCell is provided", async () => {
    const bytes = await buildExcelWorkbook({
      sheetName: "Export",
      header: ["amount"],
      rows: [[10]],
      toneByCell: (rowIndex, colIndex) => (rowIndex === 0 && colIndex === 0 ? "success" : undefined),
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes));
    const fill = workbook.getWorksheet("Export")?.getRow(2).getCell(1).fill;
    expect(fill).toMatchObject({ type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F4EA" } });
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/export-excel/src/build-excel-workbook.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Implement workbook builder**

Create `packages/export-excel/src/build-excel-workbook.ts`:

```ts
import ExcelJS from "exceljs";
import { sanitizeFormula } from "@hbfs-grid/core";
import { styleCell } from "./style-cell";

export interface ExcelExportInput {
  sheetName?: string;
  header: readonly string[];
  /** Native cell values: numbers/Dates stay typed; strings are formula-sanitized. */
  rows: readonly (readonly unknown[])[];
  /** Optional tone token per cell (data-row index, column index) → tone. */
  toneByCell?: (rowIndex: number, colIndex: number) => string | undefined;
}

const toCellValue = (value: unknown): ExcelJS.CellValue => {
  if (value == null) return null;
  if (value instanceof Date) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  return sanitizeFormula(String(value));
};

/** Builds an .xlsx as bytes. ExcelJS is a peer dependency of @hbfs-grid/export-excel. */
export const buildExcelWorkbook = async (input: ExcelExportInput): Promise<Uint8Array> => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(input.sheetName ?? "Sheet1");

  sheet.addRow([...input.header]);

  input.rows.forEach((row, rowIndex) => {
    const excelRow = sheet.addRow(row.map(toCellValue));
    if (input.toneByCell) {
      row.forEach((_cell, colIndex) => {
        const tone = input.toneByCell?.(rowIndex, colIndex);
        if (!tone) return;
        const style = styleCell({ tone });
        if (style.fill) excelRow.getCell(colIndex + 1).fill = style.fill;
      });
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
};
```

- [ ] **Step 4: Real package exports**

Replace `packages/export-excel/src/index.ts`:

```ts
export { buildExcelWorkbook } from "./build-excel-workbook";
export type { ExcelExportInput } from "./build-excel-workbook";
export { styleCell, toneToFill } from "./style-cell";
export type { ExcelCellStyle } from "./style-cell";
```

- [ ] **Step 5: Update README**

Replace `packages/export-excel/README.md` body with a tier note + usage:

```md
# @hbfs-grid/export-excel

Optional Excel export for hbfs-grid. ExcelJS is a **peer dependency** — install it alongside this package.

```ts
import { createGrid } from "@hbfs-grid/core";
import { buildExcelWorkbook } from "@hbfs-grid/export-excel";
import { downloadBlob } from "@hbfs-grid/react";

const result = await api.exportData({
  format: "xlsx",
  scope: "all-filtered",
  buildContent: ({ header, rawValues }) =>
    buildExcelWorkbook({ sheetName: "Export", header, rows: rawValues }),
});
if (result.ok) downloadBlob(result.value.content, "export.xlsx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
```

Numbers and Dates are written as native typed cells; only string cells are formula-sanitized.
```

- [ ] **Step 6: Run and verify PASS**

Run: `bun run test -- packages/export-excel/src/build-excel-workbook.test.ts`

Expected: PASS.

- [ ] **Step 7: Add tsconfig reference if needed**

The export-excel package already has a `composite` tsconfig and is referenced from the root `tsconfig.json`. Add `{ "path": "../core" }` to `packages/export-excel/tsconfig.json` references so type-only `@hbfs-grid/core` imports resolve under project references:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "references": [{ "path": "../core" }],
  "include": ["src"]
}
```

- [ ] **Step 8: Run typecheck**

Run: `bun run typecheck`

Expected: PASS.

- [ ] **Step 9: Commit**

Commit: `feat(export-excel): add ExcelJS workbook builder with native typed cells and tone fills`

### Task 12: base-ui Export menu / Print button

**Files:**

- Create: `packages/base-ui/src/exports/export-menu.tsx`
- Create: `packages/base-ui/src/exports/export-menu.test.tsx`
- Modify: `packages/base-ui/src/index.ts`

- [ ] **Step 1: Read base-ui conventions**

Read `packages/base-ui/src/index.ts` and one existing component (e.g. the column menu) to match the BaseUI mounting pattern, prop naming, and test harness. The Export menu must depend only on `@hbfs-grid/react` (`downloadBlob`, `printGrid`) and `@hbfs-grid/core` (`GridApi`, `ExportFormat`), plus BaseUI for the menu chrome — never import `@hbfs-grid/export-excel` (xlsx is wired by the consumer via `buildContent`).

- [ ] **Step 2: Write failing test**

Create `packages/base-ui/src/exports/export-menu.test.tsx`:

```tsx
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GridApi } from "@hbfs-grid/core";
import { HBFSGridExportMenu } from "./export-menu";

const makeApi = (content = "status\r\nbreak") =>
  ({
    exportData: vi.fn(async () => ({ ok: true, value: { format: "csv", content, rowCount: 1 } })),
    getSnapshot: () => ({ focusedCell: undefined }),
    setViewport: vi.fn(),
    focusCell: vi.fn(),
  }) as unknown as GridApi<unknown>;

describe("HBFSGridExportMenu", () => {
  it("invokes exportData(csv) and downloads when Export CSV is chosen", async () => {
    const api = makeApi();
    render(<HBFSGridExportMenu api={api} fileName="rows" />);
    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /csv/i }));
    expect(api.exportData).toHaveBeenCalledWith(
      expect.objectContaining({ format: "csv", scope: "all-filtered" }),
    );
  });
});
```

Match `@testing-library/react` import and render conventions to the existing base-ui tests (read one first; the import path may differ).

- [ ] **Step 3: Run and verify FAIL**

Run: `bun run test -- packages/base-ui/src/exports/export-menu.test.tsx`

Expected: FAIL — component missing.

- [ ] **Step 4: Implement the Export menu**

Create `packages/base-ui/src/exports/export-menu.tsx` providing a BaseUI `Menu` with "Export CSV" and "Print" items, plus an optional `xlsxBuilder` prop the consumer supplies to enable an "Export Excel" item. The CSV item calls `api.exportData({ format: "csv", scope })` then `downloadBlob`; the Print item calls `printGrid(api)`. (Mirror the actual BaseUI `Menu` import and prop API used by the existing column menu — do not invent BaseUI component names; copy them from the existing base-ui component read in Step 1.) The component's data flow:

```tsx
import { useCallback } from "react";
import type { ExportContentBuilder, ExportFormat, GridApi } from "@hbfs-grid/core";
import { downloadBlob, printGrid } from "@hbfs-grid/react";

export interface HBFSGridExportMenuProps<TRow> {
  api: GridApi<TRow>;
  fileName?: string;
  scope?: "all-filtered" | "selection" | "loaded";
  /** Supply to enable an Excel item; e.g. buildExcelWorkbook from @hbfs-grid/export-excel. */
  xlsxBuilder?: ExportContentBuilder<TRow>;
}

const MIME: Record<ExportFormat, string> = {
  csv: "text/csv;charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

const EXT: Record<ExportFormat, string> = { csv: "csv", xlsx: "xlsx", pdf: "pdf" };
```

The handlers (used by the BaseUI menu items rendered in the actual JSX):

```tsx
  const runExport = useCallback(
    async (format: ExportFormat) => {
      const result = await api.exportData({
        format,
        scope: scope ?? "all-filtered",
        ...(format === "xlsx" && xlsxBuilder ? { buildContent: xlsxBuilder } : {}),
      });
      if (result.ok) {
        downloadBlob(result.value.content, `${fileName ?? "export"}.${EXT[format]}`, MIME[format]);
      }
    },
    [api, scope, xlsxBuilder, fileName],
  );

  const runPrint = useCallback(() => printGrid(api), [api]);
```

Render a BaseUI menu trigger labelled "Export" (`aria-haspopup="menu"`), a "CSV" menuitem calling `runExport("csv")`, an "Excel" menuitem (only when `xlsxBuilder` is provided) calling `runExport("xlsx")`, and a "Print" menuitem calling `runPrint()`. Use the exact BaseUI `Menu`/`MenuItem` components from the existing base-ui column menu.

- [ ] **Step 5: Export from base-ui index**

In `packages/base-ui/src/index.ts`, add:

```ts
export { HBFSGridExportMenu } from "./exports/export-menu";
export type { HBFSGridExportMenuProps } from "./exports/export-menu";
```

- [ ] **Step 6: Run and verify PASS**

Run: `bun run test -- packages/base-ui/src/exports/export-menu.test.tsx`

Expected: PASS.

- [ ] **Step 7: Commit**

Commit: `feat(base-ui): add Export menu and Print button bound to exportData/printGrid`

### Task 13: Register export/print message keys in the core catalog

**Files:**

- Modify: the core message catalog (the `HBFSGridMessageKey` union + `defaultMessages` from T0.6/ADR-0012)
- Modify: the catalog's checked-in `en.json` resource template + its no-orphan-keys completeness test

- [ ] **Step 1: Locate the catalog**

Run: `bun run test` is not needed yet. First locate the catalog with:

Run: `grep -rn "HBFSGridMessageKey\|defaultMessages" packages/core/src | grep -v ".test."`

If the catalog exists (T0.6/ADR-0012 owned by the i18n phase), open it; if it does not yet exist in the tree, **record this as a gap** and skip Steps 2–4 (the phase still ships; message registration lands when the catalog lands). Do not invent a catalog file.

- [ ] **Step 2: Write failing completeness test expectation**

If the catalog exists, add the new keys to the catalog's existing completeness test fixture (the test that asserts `en.json` and `defaultMessages` have identical key sets). Add expectations for:

```ts
expect(defaultMessages["export.csv"]).toBeDefined();
expect(defaultMessages["export.excel"]).toBeDefined();
expect(defaultMessages["export.print"]).toBeDefined();
expect(defaultMessages["export.menuLabel"]).toBeDefined();
```

- [ ] **Step 3: Run and verify FAIL**

Run: `bun run test` (the catalog completeness test)

Expected: FAIL — keys missing.

- [ ] **Step 4: Add the keys**

Add `export.menuLabel` ("Export"), `export.csv` ("Export CSV"), `export.excel` ("Export Excel"), and `export.print` ("Print") to both `defaultMessages` and the checked-in `en.json`, and add the four keys to the `HBFSGridMessageKey` union. Then update `HBFSGridExportMenu` (Task 12) to read its item labels via the grid's message reader rather than hard-coded strings.

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test`

Expected: PASS.

- [ ] **Step 6: Commit**

Commit: `feat(core): register export and print message keys in the catalog`

### Task 14: Example app + Playwright coverage (DoD)

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-export-print.spec.ts`

- [ ] **Step 1: Add export/print controls to the example**

In `apps/examples/src/basic.tsx`, render the `HBFSGridExportMenu` (or, if base-ui chrome is heavy for the harness, two bare buttons) wired to the example grid `api`: one triggering `api.exportData({ format: "csv", scope: "all-filtered" })` → `downloadBlob`, one triggering `printGrid(api)`. Add stable test hooks: `data-testid="export-csv"` and `data-testid="print-grid"`. For the CSV button, also write the resulting CSV string into a hidden `<pre data-testid="export-output">` so Playwright can assert content without intercepting a download.

- [ ] **Step 2: Write Playwright coverage**

Create `apps/examples/tests/hbfs-grid-export-print.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("exports filtered rows to CSV with RFC-4180 quoting", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("export-csv").click();
  const output = page.getByTestId("export-output");
  await expect(output).toContainText("\r\n");
  // Header row present and at least one data row exported (full set, not one page).
  const text = (await output.textContent()) ?? "";
  expect(text.split("\r\n").length).toBeGreaterThan(2);
});

test("print mode devirtualizes then restores", async ({ page }) => {
  await page.goto("/");
  // Stub window.print so the dialog never blocks the test run.
  await page.addInitScript(() => {
    window.print = () => window.dispatchEvent(new Event("afterprint"));
  });
  await page.reload();
  await page.getByTestId("print-grid").click();
  // After restore, the print-mode class must be gone.
  await expect(page.locator(".hbfs-grid.hbfs-grid-print-mode")).toHaveCount(0);
  // Grid still renders rows after restore.
  await expect(page.locator("[data-hbfs-grid-row-id]").first()).toBeVisible();
});
```

- [ ] **Step 3: Run browser tests and verify they fail before wiring**

Run: `bun run test:browser --grep "export|print"`

Expected before the example is wired: FAIL (controls missing).

- [ ] **Step 4: Run browser tests after wiring**

Run: `bun run test:browser --grep "export|print"`

Expected: PASS.

- [ ] **Step 5: Commit**

Commit: `test(examples): add export/print example controls and Playwright coverage`

### Task 15: a11y check for the Export menu (DoD)

**Files:**

- Modify: `apps/examples/tests/hbfs-grid-export-print.spec.ts`

- [ ] **Step 1: Add an axe assertion on the opened menu**

Append an `@axe-core/playwright` scan to the export spec, asserting no violations when the export menu is open (mirror the existing `apps/examples/tests/hbfs-grid-a11y.spec.ts` import and `AxeBuilder` usage — read it first to match the exact import):

```ts
import AxeBuilder from "@axe-core/playwright";

test("export menu has no accessibility violations", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /export/i }).click();
  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});
```

If the example uses bare buttons instead of the base-ui menu (Step 1 of Task 14), scan the buttons region instead and assert the buttons expose accessible names.

- [ ] **Step 2: Run and verify PASS**

Run: `bun run test:browser --grep "accessibility"`

Expected: PASS.

- [ ] **Step 3: Commit**

Commit: `test(examples): add axe coverage for the export menu`

### Task 16: Docs section + roadmap + Changeset (DoD)

**Files:**

- Create: `docs/guides/export-print.md`
- Modify: `docs/plans/INDEX.md`
- Create: `.changeset/phase-15-export-print.md`

- [ ] **Step 1: Write the docs guide**

Create `docs/guides/export-print.md` covering: the `ExportRequest` contract; `api.exportData({ format, scope, values, includePinned, signal, onProgress, csv, buildContent })`; the three scopes (`all-filtered`, `selection`, `loaded`); CSV defaults raw (ADR-0009) and RFC-4180 quoting + BOM/delimiter options; the formula-injection guard applies only to string/formatted output (native numbers never quoted); Excel via the optional `@hbfs-grid/export-excel` `buildContent` seam (native typed cells, tone fills); `downloadBlob`; idempotent `printGrid`; and the deferred items (client PDF → `adapter.exportRows(...,'pdf')`; no round-trip import; group header/summary rows in export deferred to v2).

- [ ] **Step 2: Update the roadmap index**

In `docs/plans/INDEX.md`, mark Phase 15 plan written (and implementation complete only after Final Verification passes).

- [ ] **Step 3: Add a Changeset**

Create `.changeset/phase-15-export-print.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/export-excel": minor
"@hbfs-grid/base-ui": minor
---

Add export and print: viewport-independent `ExportRequest` and `exportRows` adapter seam,
shared native-value extractor, RFC-4180 CSV builder + formula sanitizer, abortable
`api.exportData` (all-filtered/selection/loaded scopes), `getLoadedRows`/`getLoadedRowIds`,
React `downloadBlob` and idempotent `printGrid`, the `@hbfs-grid/export-excel` workbook builder
(`styleCell` + tone→fill), and a base-ui Export menu / Print button.
```

- [ ] **Step 4: Commit**

Commit: `docs: add export/print guide, roadmap update, and changeset`

## Final Verification

Run:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep "export|print|accessibility"
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS (run `bun run format:write` first if needed)
- `bun run typecheck`: PASS
- `bun run test`: PASS
- `bun run test:browser`: PASS

## Phase 15 Self-Review Notes

- **T0.8 fully owned here:** `ExportRequest<TRow>` (Task 1), adapter seam change (Task 1), InMemory stops slicing (Task 3), scope/selection/abort behaviors (Tasks 3 + 5), one shared raw extractor (Task 2), downstream formula sanitizer for string output only (Task 3, reused by copy-TSV in Task 9 and XLSX string cells in Task 11), `values: raw | formatted` (Task 5). `print()` idempotent restore (Task 8), RFC-4180 CSV (Task 3), `getLoadedRows` (Task 4), `downloadBlob` (Task 7), and the `@hbfs-grid/export-excel` skeleton with `styleCell` + tone→fill (Tasks 10–11).
- **Consumes, not re-implements:** the Phase-14 Date/bigint state codec (referenced in Prerequisites; no direct import). The T0.2 all-matching `AllMatchingScope`/selection payload is referenced through a defensive `getSelectionScopeFilter` shim (Task 5) so Phase 15 compiles on either side of the T0.2 merge — recorded as a gap.
- **Scope invariant:** `exportData` asserts the originating all-matching `scope.filter` canonically equals the effective active filter (`currentViewQuery.filter`) before building the request, and adapters treat `request.filter` as authoritative; the `loaded` scope is client-only and absent from the adapter request.
- **Formula safety boundary:** native numbers/dates flow untouched through the extractor and into CSV/XLSX as typed values; only string/formatted cells get the `^[=+\-@]` prefix-quote — a raw numeric `-5` is never mis-quoted (asserted in Tasks 3 and 11).
- **Deferred discipline:** no client PDF, no round-trip import, no group header/summary rows in export — leaf rows in group order only (v1).
