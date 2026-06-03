# Phase 4A — Core Interaction Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the headless interaction model address visible grid cells by `columnId`, preserve row-selection anchors, expose semantic interaction events, and provide reusable sort/column helpers before React interaction UI builds on top.

**Architecture:** `@hbfs-grid/core` stays framework-agnostic. Query semantics continue to use `field`; interaction state uses `columnId` because focus, range selection, copy, actions columns, group toggles, and view-only columns are visible-column concepts. `GridState.version` remains `1` because persisted state has not shipped.

**Tech Stack:** TypeScript strict mode, Vitest node tests, existing `createManualScheduler` from `@hbfs-grid/core/testing`.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md`
- `docs/adr/0008-column-ownership-schema-vs-view.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-15-phase-02-core-grid-runtime.md`
- `docs/plans/2026-05-15-phase-03-react-shell-base-rendering.md`

## File Structure

- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/column-overlay.ts`
- Modify: `packages/core/src/grid/column-normalization.ts`
- Modify: `packages/core/src/grid/column-layout.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Create: `packages/core/src/grid/sort-cycle.ts`
- Modify/Create tests:
  - `packages/core/src/selection/selection.test.ts`
  - `packages/core/src/grid/column-normalization.test.ts`
  - `packages/core/src/grid/create-grid.commands.test.ts`
  - `packages/core/src/grid/events.test.ts`
  - `packages/core/src/grid/sort-cycle.test.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `CONTEXT.md`
- Modify compile dependents:
  - `packages/react/src/components/cell.tsx`
  - `packages/react/src/intent/pending-intents.ts`
  - affected React tests with mocked `GridApi`

## Public API End State

```ts
export interface CellRef {
  rowId: string;
  columnId: string;
}

export interface RangeSelection {
  anchor: CellRef;
  focus: CellRef;
}

export type FocusedCell = CellRef;
```

```ts
export type Selection<TRow> =
  | {
      kind: "explicit";
      rowIds: ReadonlySet<string>;
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      query: Query<TRow>;
      excludedRowIds: ReadonlySet<string>;
    };
```

```ts
export interface PendingFocusRequest {
  id: number;
  rowId: string;
  columnId?: string;
}
```

```ts
export interface SelectionChangeEvent<TRow> {
  selection: Selection<TRow>;
  previousSelection: Selection<TRow>;
  source: "api" | "state";
}

export interface SortChangeEvent<TRow> {
  sort: readonly SortClause<TRow>[] | undefined;
  previousSort: readonly SortClause<TRow>[] | undefined;
  source: "api" | "state";
}
```

```ts
export type NormalizedColumn<TRow> =
  | {
      kind: "schema";
      id: string;
      column: ColumnDef<TRow>;
      overlay?: ColumnOverlay<TRow>;
      copyable: boolean;
    }
  | {
      kind: "view-only";
      id: string;
      overlay: ColumnOverlay<TRow>;
      copyable: boolean;
    };
```

```ts
export interface GridApi<TRow> {
  events: {
    rowClick: Observable<RowClickEvent>;
    rowFocus: Observable<RowFocusEvent<TRow>>;
    scroll: Observable<GridScrollEvent>;
    selectionChange: Observable<SelectionChangeEvent<TRow>>;
    sortChange: Observable<SortChangeEvent<TRow>>;
    diagnostic: Observable<GridDiagnosticEvent>;
  };

  focusCell(rowId: string, columnId?: string): AdapterResult<void>;
}
```

```ts
export interface SortCycleOptions<TRow> {
  sort: readonly SortClause<TRow>[] | undefined;
  field: Field<TRow>;
  multi: boolean;
}

export const cycleSort = <TRow>(options: SortCycleOptions<TRow>):
  | readonly SortClause<TRow>[]
  | undefined;
```

`cycleSort` rules: asc -> desc -> removed. With `multi: false`, the returned sort contains zero or one clause. With `multi: true`, the targeted field is added, advanced, or removed while preserving the order of other clauses.

`selectionChange` events intentionally expose `selection` and `previousSelection` only. Added/removed row-id diffs are deferred until a concrete consumer needs them.

## Implementation Tasks

### Task 1: Rename Interaction Cell References To `columnId`

**Files:**
- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/selection/selection.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Update `CellRef` to remove the `TRow` generic and use `columnId: string`.
- [ ] Update `RangeSelection`, `Selection`, `FocusedCell`, `GridStateSelection`, `serializeSelection`, and `deserializeSelection` types to use the new non-generic cell reference.
- [ ] Add optional `rowAnchorId?: string` to explicit runtime and serializable selection shapes. Do not add it to all-matching selection.
- [ ] Add a serialization test using a range whose `columnId` is `"row-actions"` to prove view-only columns are representable.
- [ ] Add a serialization test proving `rowAnchorId` round-trips for explicit selection.
- [ ] Run `bun run test packages/core/src/selection/selection.test.ts`.
- [ ] Commit with `refactor(core): address interaction cells by column id`.

### Task 2: Rename Pending Focus And Public Focus API

**Files:**
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/react/src/intent/pending-intents.ts`
- Modify: `packages/react/src/intent/pending-intents.test.tsx`

- [ ] Replace `PendingFocusRequest.field` with `columnId`.
- [ ] Replace `GridApi.focusRow(rowId, field?)` with `focusCell(rowId, columnId?)`.
- [ ] In `create-grid.ts`, default `focusCell(rowId)` to the first visible column from `visibleStart`, then `visibleMain`, then `visibleEnd`.
- [ ] Validate that the row is loaded and that the requested `columnId` is visible. Unknown or hidden columns return a `validation` `GridError`.
- [ ] Update tests currently named `focusRow ...` to assert `focusCell` writes `{ rowId, columnId }`.
- [ ] Update React intent fulfilment to focus the row element for now; Phase 4B can use `columnId` for cell-level focus.
- [ ] Run `bun run test packages/core/src/grid/create-grid.commands.test.ts packages/react/src/intent/pending-intents.test.tsx`.
- [ ] Commit with `refactor(core): replace focusRow with focusCell`.

### Task 3: Derive Column Copyability During Normalization

**Files:**
- Modify: `packages/core/src/grid/column-overlay.ts`
- Modify: `packages/core/src/grid/column-normalization.ts`
- Modify: `packages/core/src/grid/column-normalization.test.ts`
- Modify: downstream tests that construct `NormalizedColumn` literals.

- [ ] Add `copyable: boolean` to both `NormalizedColumn` variants.
- [ ] Derive schema columns as copyable when field-backed or when a custom schema column has a field.
- [ ] Derive view-only custom columns as copyable only when `overlay.valueGetter` exists.
- [ ] Derive actions columns as non-copyable.
- [ ] Add tests for field-backed schema, view-only custom with `valueGetter`, view-only custom without `valueGetter`, and actions.
- [ ] Run `bun run test packages/core/src/grid/column-normalization.test.ts packages/react/src/components/cell.test.tsx`.
- [ ] Commit with `feat(core): derive copyable column metadata`.

### Task 4: Add Selection And Sort Event Channels

**Files:**
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/events.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Add `SelectionChangeEvent` and `SortChangeEvent` types.
- [ ] Add channels in `createGrid` and expose them on `gridApi.events`.
- [ ] Emit `selectionChange` from `setSelection` and from full `applyState` when the effective selection changes.
- [ ] Emit `sortChange` from `setSort` and from `applyState` when the effective sort changes.
- [ ] Define "effective sort changes" by value equality, not array identity. Compare sort clauses by field and direction, or via the Phase 2 canonical query serializer.
- [ ] Define "effective selection changes" by value equality for selection kind, selected row ids, excluded row ids, ranges, and `rowAnchorId`.
- [ ] Do not emit events for rejected validation results or no-op state updates.
- [ ] Add tests that subscribe, mutate, assert one event, unsubscribe, mutate again, and assert no second event.
- [ ] Add a test proving `setSort([{ field: "amount", direction: "asc" }])` does not emit twice when called with a fresh but identical array.
- [ ] Run `bun run test packages/core/src/grid/events.test.ts packages/core/src/grid/create-grid.commands.test.ts`.
- [ ] Commit with `feat(core): emit selection and sort change events`.

### Task 5: Add Sort Cycle Helper

**Files:**
- Create: `packages/core/src/grid/sort-cycle.ts`
- Create: `packages/core/src/grid/sort-cycle.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Implement `cycleSort` with the exact rules in this plan.
- [ ] Test single-sort asc/desc/clear, switching fields in single-sort mode, multi-sort add, multi-sort advance, multi-sort remove, and preserving other clause order.
- [ ] Export `cycleSort` and `SortCycleOptions`.
- [ ] Run `bun run test packages/core/src/grid/sort-cycle.test.ts`.
- [ ] Commit with `feat(core): add sort cycle helper`.

### Task 6: Prevent Hiding The Last Visible Column

**Files:**
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] Add a helper inside `create-grid.ts` that computes the visible column count after a proposed visibility change.
- [ ] Make `setColumnVisibility(columnId, false)` return a `validation` `GridError` when it would leave zero visible columns.
- [ ] Make `applyState` return the same validation error when `state.columns.hidden` hides every normalized column.
- [ ] Do not change pinning behavior. Hidden pinned columns keep their existing pinning state today; this task only blocks the zero-visible-column case.
- [ ] Run `bun run test packages/core/src/grid/create-grid.commands.test.ts`.
- [ ] Commit with `fix(core): reject hiding every column`.

### Task 7: Compile And Update React Consumers

**Files:**
- Modify: `packages/react/src/components/cell.tsx`
- Modify: React mocked `GridApi` tests that mention `focusRow` or `focusedCell.field`.

- [ ] Verify the current `cell.tsx` focus comparison site with `rg 'focusedCell|focusRow' packages/react/src packages/core/src`.
- [ ] Change `cell.tsx` focus comparison to `snapshot.focusedCell?.columnId === column.id`.
- [ ] Remove local `field` focus comparison logic from cell rendering; query fields do not identify focus targets.
- [ ] Update mocked `GridApi` objects to expose `focusCell`.
- [ ] Run `bun run typecheck`.
- [ ] Run `bun run test packages/core/src packages/react/src`.
- [ ] Commit with `chore: update consumers for column-id focus`.

### Task 8: Document Copyability Semantics

**Files:**
- Modify: `CONTEXT.md`

- [ ] Update the View-only Column or Column Definition glossary entry to state that normalized columns expose derived copyability for shell copy/export-to-clipboard behavior: field-backed schema columns are copyable, view-only custom columns are copyable only with `valueGetter`, and actions columns are not copyable.
- [ ] Run `bun run format`.
- [ ] Commit with `docs: document column copyability semantics`.

## Exit Criteria

- `bun run lint`
- `bun run typecheck`
- `bun run test packages/core/src packages/react/src`
- `bun run build:packages`
- No remaining references to `focusedCell.field`, `PendingFocusRequest.field`, or `gridApi.focusRow`.
