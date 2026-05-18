# Phase 7 — Filtering UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add typed, capability-aware per-column filtering UI while preserving programmatic filter expressions as an independent advanced surface.

**Architecture:** Core owns the typed `ColumnFilterModel`, validation, state migration to `GridState.version: 2`, and processing from column filters to a single adapter `FilterExpr`. `@bgrid/react` exposes neutral hooks and toolbar/filter slots without depending on BaseUI. `@bgrid/base-ui` ships default non-modal popover filter controls, active filter chips, and a minimal `DefaultBGridToolbar` composition surface that later phases can extend.

**Tech Stack:** TypeScript strict mode, React 19, BaseUI Popover and form primitives in `@bgrid/base-ui`, Vitest + happy-dom, Playwright browser tests.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md`
- `docs/adr/0008-column-ownership-schema-vs-view.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-16-phase-05-column-ui-base-ui.md`
- `packages/core/src/filtering/operators.ts`
- `packages/core/src/filtering/evaluate-filter.ts`
- `packages/core/src/grid/create-grid.ts`
- `packages/core/src/grid/grid-api.ts`
- `packages/core/src/selection/selection.ts`
- `packages/react/src/types/bgrid-props.ts`
- `packages/base-ui/src/column-menu.tsx`

## Scope Commitments

- Column filter UI is **one predicate per column** in v1.
- Programmatic compound expressions still live in `GridState.filter` and are accepted through `gridApi.setFilter()`.
- The adapter receives exactly one `FilterExpr`.
- The merge formula is:

```ts
effectiveFilter = processColumnFilters({ columnFilters, programmaticFilter, columns, capabilities }).filter;
```

Both sides are optional. If only one side exists, the effective filter is that side. If neither exists, the query has no `filter`.

- `setFilter()` changes only the programmatic filter.
- `setColumnFilter()` changes only `columnFilters`.
- `clearAllColumnFilters()` changes only `columnFilters`.
- Available operators for a column are derived in core from the intersection of column type, schema `filterOperators`, adapter filtering capabilities, and whether the column is schema-backed. `gridApi.getEffectiveFilterOperators(columnId)` exposes this for custom controls.
- Advanced filter builder and multi-predicate-per-column UI are deferred beyond v1.
- Date filters are date-only in v1. Model values are ISO `YYYY-MM-DD` strings; locale display happens in the UI.
- Empty UI-equivalent models normalize to `null` and delete the map entry. The `columnFilters` map never stores an entry equivalent to "no filter."
- Missing columns in restored state are dropped with `gridApi.events.warning`, so saved views survive schema evolution.
- Existing view-only columns in restored state remain validation errors, matching ADR-0008.
- Unsupported operators after grid recreation with a new adapter/capability set are dropped with warning before query processing. Mid-life adapter capability mutation is not supported in v1 because adapter identity is construction-only per ADR-0002.
- `BGridToolbar` is a sibling component, not a child row inside `.bgrid`.
- Filter popovers are non-modal popovers. They are not dialogs and must not set `aria-modal`.
- Filter popovers stay open when focus tabs out and close on outside click or Esc.

## File Structure

Core:

- Create: `packages/core/src/filtering/column-filter-model.ts`
- Create: `packages/core/src/filtering/column-filter-model.test.ts`
- Create: `packages/core/src/filtering/column-filter-process.ts`
- Create: `packages/core/src/filtering/column-filter-process.test.ts`
- Create: `packages/core/src/grid/grid-state.ts`
- Create: `packages/core/src/grid/grid-state.test.ts`
- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/index.ts`

React shell:

- Create: `packages/react/src/filtering/use-column-filter.ts`
- Create: `packages/react/src/filtering/use-column-filter.test.tsx`
- Create: `packages/react/src/filtering/format-chip-label.ts`
- Create: `packages/react/src/filtering/format-chip-label.test.ts`
- Create: `packages/react/src/components/grid-toolbar.tsx`
- Create: `packages/react/src/components/grid-toolbar.test.tsx`
- Modify: `packages/react/src/types/bgrid-props.ts`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/index.ts`

BaseUI defaults:

- Create: `packages/base-ui/src/filter-messages.ts`
- Create: `packages/base-ui/src/column-filter-control.tsx`
- Create: `packages/base-ui/src/column-filter-control.test.tsx`
- Create: `packages/base-ui/src/filter-chip-bar.tsx`
- Create: `packages/base-ui/src/filter-chip-bar.test.tsx`
- Create: `packages/base-ui/src/grid-toolbar.tsx`
- Create: `packages/base-ui/src/grid-toolbar.test.tsx`
- Modify: `packages/base-ui/src/column-header-controls.tsx`
- Modify: `packages/base-ui/src/index.ts`

Examples:

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/bgrid-filtering.spec.ts`

Docs:

- Modify: `docs/plans/INDEX.md`

## Public Model

Add `packages/core/src/filtering/column-filter-model.ts`:

```ts
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { Operator } from "./operators";

export type ScalarColumnFilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "startsWith"
  | "endsWith";

export type ListColumnFilterOperator = "in" | "notIn";
export type NullColumnFilterOperator = "isNull" | "isNotNull";

export type ColumnFilterScalarValue = string | number | boolean;
export type ColumnFilterDateValue = string;
export type ColumnFilterValue = ColumnFilterScalarValue | ColumnFilterDateValue;

export type ColumnFilterModel =
  | { op: ScalarColumnFilterOperator; value: ColumnFilterValue }
  | { op: "between"; value: readonly [ColumnFilterValue, ColumnFilterValue] }
  | { op: ListColumnFilterOperator; values: readonly ColumnFilterValue[] }
  | { op: NullColumnFilterOperator };

export type ColumnFiltersState = Readonly<Record<string, ColumnFilterModel>>;

export interface GetColumnFilterOperatorsInput<TRow> {
  column: NormalizedColumn<TRow>;
  capabilities: AdapterCapabilities;
}

export const isColumnFilterOperator = (op: Operator): op is ColumnFilterModel["op"] =>
  op === "eq" ||
  op === "neq" ||
  op === "gt" ||
  op === "gte" ||
  op === "lt" ||
  op === "lte" ||
  op === "contains" ||
  op === "startsWith" ||
  op === "endsWith" ||
  op === "between" ||
  op === "in" ||
  op === "notIn" ||
  op === "isNull" ||
  op === "isNotNull";
```

Normalization rules:

- `value: ""` for text scalar operators normalizes to `null`.
- `value: undefined`, `null`, or `Number.NaN` normalizes to `null`.
- `between` normalizes to `null` unless both tuple positions are non-empty.
- `in` and `notIn` normalize to `null` when `values.length === 0`.
- Duplicate `in` / `notIn` values are removed by `Object.is` equality.
- `isNull` and `isNotNull` carry no value and always normalize to themselves.

Grid state before Phase 7:

```ts
export interface GridState<TRow> {
  version: 1;
  columns: {
    order: readonly string[];
    widths: Record<string, number>;
    hidden: readonly string[];
    pinned: Record<string, "start" | "end">;
  };
  sort: Query<TRow>["sort"];
  filter?: Query<TRow>["filter"];
  groupBy?: Query<TRow>["groupBy"];
  expandedGroups: readonly string[];
  expandedDetail: readonly string[];
  selection: GridStateSelection<TRow>;
}
```

Grid state after Phase 7:

```ts
export interface GridState<TRow> {
  version: 2;
  columns: {
    order: readonly string[];
    widths: Record<string, number>;
    hidden: readonly string[];
    pinned: Record<string, "start" | "end">;
  };
  sort: Query<TRow>["sort"];
  /**
   * Programmatic filter expression. This is independent from columnFilters
   * and is AND-merged with them before adapter queries.
   */
  filter?: Query<TRow>["filter"];
  columnFilters?: ColumnFiltersState;
  groupBy?: Query<TRow>["groupBy"];
  expandedGroups: readonly string[];
  expandedDetail: readonly string[];
  selection: GridStateSelection<TRow>;
}
```

Add a migration helper:

```ts
export type GridStateV1<TRow> = Omit<GridState<TRow>, "version" | "columnFilters"> & {
  version: 1;
};

export type GridStateV2<TRow> = GridState<TRow>;
export type PersistedGridState<TRow> = GridStateV1<TRow> | GridStateV2<TRow>;

export const migrateGridState = <TRow>(state: PersistedGridState<TRow>): GridStateV2<TRow> => {
  if (state.version === 2) return state;
  return { ...state, version: 2 };
};
```

`GridApi.applyState()` should accept `PersistedGridState<TRow>` and call `migrateGridState()` internally. `GridApi.getState()` returns `GridState<TRow>` version 2.

## Message Keys

Filter and toolbar message keys used by Phase 7 are public API. Add this exported map from `@bgrid/base-ui`:

```ts
export const defaultFilterMessages = {
  "toolbar.label": "Grid toolbar",
  "filter.op.eq": "Equals",
  "filter.op.neq": "Does not equal",
  "filter.op.gt": "Greater than",
  "filter.op.gte": "Greater than or equal",
  "filter.op.lt": "Less than",
  "filter.op.lte": "Less than or equal",
  "filter.op.contains": "Contains",
  "filter.op.startsWith": "Starts with",
  "filter.op.endsWith": "Ends with",
  "filter.op.between": "Between",
  "filter.op.in": "In",
  "filter.op.notIn": "Not in",
  "filter.op.isNull": "Is empty",
  "filter.op.isNotNull": "Is not empty",
  "filter.clearAll": "Clear all filters",
  "filter.apply": "Apply",
  "filter.cancel": "Cancel",
  "filter.placeholder.text": "Filter text",
  "filter.placeholder.number": "Filter number",
  "filter.placeholder.date": "YYYY-MM-DD",
  "filter.chip.removeLabel": "Remove filter",
} as const;
```

## Implementation Tasks

### Task 1: Add Typed Column Filter Model

**Files:**

- Create: `packages/core/src/filtering/column-filter-model.ts`
- Create: `packages/core/src/filtering/column-filter-model.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Write failing tests for normalization:
  - scalar empty string returns `undefined`.
  - scalar number keeps `0`.
  - scalar boolean keeps `false`.
  - `between` with either empty side returns `undefined`.
  - empty `in` and `notIn` return `undefined`.
  - `isNull` and `isNotNull` keep no-value models.
- [ ] Run `bun run test packages/core/src/filtering/column-filter-model.test.ts` and confirm it fails because the module does not exist.
- [ ] Implement `ColumnFilterModel`, `ColumnFiltersState`, `normalizeColumnFilterModel(model)`, and `isColumnFilterOperator(op)`.
- [ ] Implement `getColumnFilterOperators({ column, capabilities })`.
- [ ] `getColumnFilterOperators` returns an empty array for view-only columns and when `capabilities.filtering.enabled === false`.
- [ ] `getColumnFilterOperators` returns only operators present in all three sets: model-supported operators, column-type-valid operators, and adapter-supported operators. If the schema column has `filterOperators`, intersect with that set too.
- [ ] Export the new types and helpers from `packages/core/src/index.ts`.
- [ ] Run `bun run test packages/core/src/filtering/column-filter-model.test.ts`.
- [ ] Commit with `feat(core): add typed column filter model`.

### Task 2: Process Column Filters To FilterExpr

**Files:**

- Create: `packages/core/src/filtering/column-filter-process.ts`
- Create: `packages/core/src/filtering/column-filter-process.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Write failing tests for:
  - processing one column filter to one predicate.
  - processing two column filters to `{ kind: "and" }`.
  - preserving programmatic filter when there are no column filters.
  - AND-merging processed column filters with a programmatic filter.
  - rejecting an existing view-only column id with a validation error.
  - dropping a missing column id and returning a warning.
  - dropping an unsupported operator and returning a warning.
- [ ] Define warnings returned by the processor:

```ts
export interface ColumnFilterWarning {
  kind: "missing-column" | "unsupported-operator";
  columnId: string;
  message: string;
}
```

- [ ] Implement:

```ts
export interface ProcessColumnFiltersInput<TRow> {
  columnFilters: ColumnFiltersState | undefined;
  programmaticFilter: FilterExpr<TRow> | undefined;
  columns: readonly NormalizedColumn<TRow>[];
  capabilities: AdapterCapabilities;
}

export interface ProcessColumnFiltersOutput<TRow> {
  filter?: FilterExpr<TRow>;
  columnFilters: ColumnFiltersState | undefined;
  warnings: readonly ColumnFilterWarning[];
}
```

- [ ] Use the matching schema column's `field` in predicates. View-only columns never process to predicates.
- [ ] Check operator support through column type validity, schema `filterOperators`, and adapter capabilities.
- [ ] Export `processColumnFilters` from `packages/core/src/index.ts`.
- [ ] Run `bun run test packages/core/src/filtering/column-filter-process.test.ts`.
- [ ] Commit with `feat(core): process column filters`.

### Task 3: Migrate Grid State To Version 2

**Files:**

- Create: `packages/core/src/grid/grid-state.ts`
- Create: `packages/core/src/grid/grid-state.test.ts`
- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/index.ts`

- [ ] Move `GridState` type ownership from `selection.ts` to `grid-state.ts`; keep selection-only types in `selection.ts`.
- [ ] Add `GridStateV1`, `GridStateV2`, `PersistedGridState`, and `migrateGridState`.
- [ ] Update imports so public exports still include `GridState`.
- [ ] Write migration fixture tests:
  - v1 state with no filter migrates to version 2.
  - v1 state with scalar programmatic filter keeps `filter`.
  - v1 state with complex filter tree keeps the tree.
  - v2 state with `columnFilters` returns unchanged.
  - malformed forward-compat root extra keys are ignored by migration and do not throw.
- [ ] Change `CreateGridOptions.initialState` and `GridApi.applyState` to accept `PersistedGridState<TRow>`.
- [ ] Keep `GridApi.getState()` returning `GridState<TRow>` version 2.
- [ ] Run `bun run test packages/core/src/grid/grid-state.test.ts packages/core/src/selection/selection.test.ts`.
- [ ] Commit with `feat(core): migrate grid state to version two`.

### Task 4: Wire Column Filters Into Grid Runtime

**Files:**

- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Add tests: `packages/core/src/grid/create-grid.column-filters.test.ts`

- [ ] Add warning events:

```ts
export interface GridWarningEvent {
  kind: "column-filter-dropped";
  columnId: string;
  reason: "missing-column" | "unsupported-operator";
  message: string;
}
```

- [ ] Treat `GridWarningEvent.kind` as open-ended public API. Consumers must handle unknown warning kinds gracefully because later phases may add warning events.
- [ ] Add `warning: Observable<GridWarningEvent>` to `gridApi.events`.
- [ ] Add column filter APIs:

```ts
setColumnFilter(columnId: string, model: ColumnFilterModel | null): AdapterResult<void>;
clearAllColumnFilters(): AdapterResult<void>;
getEffectiveFilterOperators(columnId: string): readonly ColumnFilterModel["op"][];
```

- [ ] Add `columnFilters?: ColumnFiltersState` to `GridSnapshot`.
- [ ] Store `currentProgrammaticFilter` separately from `currentColumnFilters`.
- [ ] Make `setFilter(filter)` update only `currentProgrammaticFilter`.
- [ ] Make `setColumnFilter(columnId, model)` normalize the model; `null` or empty-equivalent deletes the entry.
- [ ] Recompute the effective adapter filter with `processColumnFilters` before computing the view query key and before calling `adapter.getRows`.
- [ ] Emit warning events for dropped missing or unsupported column filters.
- [ ] `applyState()` drops missing column filters with warnings but returns validation errors for known view-only columns. This extends the existing ADR-0008 state-reference validation pattern used for sort/filter/group references.
- [ ] Write tests for independent slices:
  - `setFilter()` does not change `columnFilters`.
  - `clearAllColumnFilters()` does not change `filter`.
  - adapter query receives AND-merged filter.
  - empty `in` model deletes the column filter entry.
  - missing restored column filter drops with `events.warning`.
  - unsupported operator drops with `events.warning` and query still succeeds.
- [ ] Add a recreation test: construct a grid with an adapter that supports `contains`, save state with a `contains` column filter, create a new grid with an adapter that supports only `eq`, apply the saved state, and assert the unsupported filter drops with `events.warning`.
- [ ] Do not add a mid-life adapter capability mutation test; capability mutation is unsupported in v1.
- [ ] Run `bun run test packages/core/src/grid/create-grid.column-filters.test.ts packages/core/src/grid/create-grid.commands.test.ts packages/core/src/grid/create-grid.integration.test.ts`.
- [ ] Commit with `feat(core): wire column filters into grid runtime`.

### Task 5: Add React Filter Hook And Header Slot

**Files:**

- Create: `packages/react/src/filtering/use-column-filter.ts`
- Create: `packages/react/src/filtering/use-column-filter.test.tsx`
- Modify: `packages/react/src/types/bgrid-props.ts`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/index.ts`

- [ ] Add `ColumnFilterSlotContext<TRow>`:

```ts
export interface ColumnFilterSlotContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  column: NormalizedColumn<TRow>;
  label: string;
  model: ColumnFilterModel | undefined;
  operators: readonly ColumnFilterModel["op"][];
  messages: MessageReader;
  setModel: (model: ColumnFilterModel | null) => AdapterResult<void>;
}
```

- [ ] Add `renderColumnFilterControl?: (context: ColumnFilterSlotContext<TRow>) => ReactNode` to `BGridSlots`.
- [ ] Implement `useColumnFilter(api, column)` returning the full `ColumnFilterSlotContext<TRow>` shape for custom controls.
- [ ] The hook exposes immediate `setModel(model | null)` only. It does not expose debounce APIs.
- [ ] Add an optional filter-control region to `HeaderCell` next to existing header controls, flagged with `data-bgrid-header-control`.
- [ ] Build slot context in `Header` using core operator helper output.
- [ ] Do not duplicate operator gating logic in React; use `getColumnFilterOperators`.
- [ ] Export `useColumnFilter`, `ColumnFilterSlotContext`, and related types.
- [ ] Test that `setModel` calls `api.setColumnFilter`.
- [ ] Test that the header renders a filter control slot for a filterable schema column and does not render it for view-only columns.
- [ ] Run `bun run test packages/react/src/filtering/use-column-filter.test.tsx packages/react/src/components/header.test.tsx packages/react/src/components/header-cell.test.tsx`.
- [ ] Commit with `feat(react): expose column filter slot and hook`.

### Task 6: Add Chip Label Formatting

**Files:**

- Create: `packages/react/src/filtering/format-chip-label.ts`
- Create: `packages/react/src/filtering/format-chip-label.test.ts`
- Modify: `packages/react/src/index.ts`

- [ ] Implement:

```ts
export interface FormatChipLabelInput<TRow> {
  column: NormalizedColumn<TRow>;
  model: ColumnFilterModel;
  formatContext: FormatContext;
  messages: MessageReader;
}
```

- [ ] Format scalar values through the column display pipeline:
  - Use `defaultFormatValue` for schema column types.
  - Use overlay display config such as `numberFormat`, `dateFormat`, `enumLabels`, and `booleanLabels`.
  - Do not call arbitrary overlay `formatValue` for chip labels because it requires a row. Custom chip labels for row-dependent formatting belong to a future explicit hook.
  - For date strings, display using the column's date format and locale.
- [ ] Format operators using the public `filter.op.*` message keys.
- [ ] Write tests for:
  - currency `between` in `de-DE` locale.
  - enum `in` with `enumLabels`.
  - boolean `eq`.
  - date-only `YYYY-MM-DD` display.
- [ ] Run `bun run test packages/react/src/filtering/format-chip-label.test.ts`.
- [ ] Commit with `feat(react): format filter chip labels`.

### Task 7: Add Public Toolbar Shell

**Files:**

- Create: `packages/react/src/components/grid-toolbar.tsx`
- Create: `packages/react/src/components/grid-toolbar.test.tsx`
- Modify: `packages/react/src/types/bgrid-props.ts`
- Modify: `packages/react/src/index.ts`

- [ ] Implement `BGridToolbar` as a sibling component:

```tsx
export interface BGridToolbarProps<TRow> {
  api: GridApi<TRow>;
  renderStart?: (context: GridToolbarContext<TRow>) => ReactNode;
  renderEnd?: (context: GridToolbarContext<TRow>) => ReactNode;
}
```

- [ ] Add `GridToolbarContext` with `api`, `snapshot`, `messages`, `columnFilters`, and `clearAllColumnFilters`.
- [ ] Render:

```tsx
<div className="bgrid-toolbar" role="toolbar" aria-label={messages("toolbar.label", "Grid toolbar")}>
  <div className="bgrid-toolbar-start">{renderStart?.(context)}</div>
  <div className="bgrid-toolbar-end">{renderEnd?.(context)}</div>
</div>
```

- [ ] Do not mount this toolbar inside `.bgrid`.
- [ ] Keep the API intentionally minimal; Phase 11 can add bulk-action zones without changing the sibling composition model.
- [ ] Test that toolbar subscribes through `useGridSnapshot` and clear-all calls `api.clearAllColumnFilters`.
- [ ] Run `bun run test packages/react/src/components/grid-toolbar.test.tsx`.
- [ ] Commit with `feat(react): add grid toolbar shell`.

### Task 8: Add BaseUI Filter Messages And Column Controls

**Files:**

- Create: `packages/base-ui/src/filter-messages.ts`
- Create: `packages/base-ui/src/column-filter-control.tsx`
- Create: `packages/base-ui/src/column-filter-control.test.tsx`
- Modify: `packages/base-ui/src/column-header-controls.tsx`
- Modify: `packages/base-ui/src/index.ts`

- [ ] Export `defaultFilterMessages` exactly as listed in Message Keys.
- [ ] Build `BGridColumnFilterControl` using BaseUI Popover primitives.
- [ ] The trigger button has accessible name `Filter: ${context.label}`.
- [ ] Popover behavior:
  - Moves focus into the popover on open.
  - Esc closes and returns focus to trigger.
  - Does not trap focus.
  - Does not use `role="dialog"` or `aria-modal`.
  - Stays open when focus tabs out.
  - Closes on outside click.
- [ ] Control behavior:
  - Text scalar controls debounce internally by 250ms.
  - Number scalar/range controls debounce internally by 300ms.
  - Enum and boolean controls apply immediately.
  - Date controls apply on commit with `YYYY-MM-DD` string values.
  - Timers clear on unmount.
- [ ] Enum scale rule: v1 supports inline enum checkbox controls for up to 50 values. For more than 50 enum values, render a message telling consumers to supply a custom `renderColumnFilterControl`.
- [ ] Add unit tests for debounce cleanup on unmount.
- [ ] Add unit tests asserting the popover is non-modal.
- [ ] Export `BGridColumnFilterControl` and `defaultFilterMessages`.
- [ ] Update `BGridColumnHeaderControls` to render both the existing column menu and the filter control when `filterContext` is provided.
- [ ] Run `bun run test packages/base-ui/src/column-filter-control.test.tsx`.
- [ ] Commit with `feat(base-ui): add default column filter control`.

### Task 9: Add BaseUI Filter Chip Bar And Toolbar

**Files:**

- Create: `packages/base-ui/src/filter-chip-bar.tsx`
- Create: `packages/base-ui/src/filter-chip-bar.test.tsx`
- Create: `packages/base-ui/src/grid-toolbar.tsx`
- Create: `packages/base-ui/src/grid-toolbar.test.tsx`
- Modify: `packages/base-ui/src/index.ts`

- [ ] Build `DefaultFilterChipBar` that accepts a React `GridToolbarContext`.
- [ ] Render one chip per active column filter.
- [ ] Chip labels come from `formatChipLabel`.
- [ ] Each chip has a remove button with label from `filter.chip.removeLabel`.
- [ ] Render a clear-all button using `filter.clearAll`.
- [ ] Build `DefaultBGridToolbar` wrapper from `@bgrid/base-ui` that composes `@bgrid/react`'s `BGridToolbar` and places `DefaultFilterChipBar` in the start zone.
- [ ] Test chip labels for currency/date/enum.
- [ ] Test removing a chip calls `api.setColumnFilter(columnId, null)`.
- [ ] Test clear all calls `api.clearAllColumnFilters()`.
- [ ] Run `bun run test packages/base-ui/src/filter-chip-bar.test.tsx packages/base-ui/src/grid-toolbar.test.tsx`.
- [ ] Commit with `feat(base-ui): add default filter chip toolbar`.

### Task 10: Wire Filtering Into Examples

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/bgrid-filtering.spec.ts`

- [ ] Import BaseUI toolbar and filter controls:

```ts
import { BGridColumnHeaderControls, DefaultBGridToolbar } from "@bgrid/base-ui";
```

- [ ] Render `<DefaultBGridToolbar api={api} />` above `<BGrid api={api} />` inside the examples shell.
- [ ] Pass filter controls through the existing column header controls composition.
- [ ] Add examples tests for:
  - text contains filter on Account changes `gridApi.getState().columnFilters`.
  - numeric between filter on Amount sends an adapter query with AND-merged filter.
  - enum filter on Status applies immediately.
  - clear-all removes chips and leaves programmatic `filter` unchanged.
  - non-modal popover passes axe.
- [ ] In the popover browser test, assert:
  - the popover element has no `role="dialog"`.
  - the popover element has no `aria-modal`.
  - the page outside the popover does not receive `aria-hidden`.
  - keyboard focus order remains linear when tabbing out of the popover.
- [ ] Run `bun run test:browser`.
- [ ] Commit with `test(examples): cover filtering ui`.

### Task 11: Verify Full Phase

**Files:**

- Modify as needed based on verification output.

- [ ] Run `bun run lint`.
- [ ] Run `bun run typecheck`.
- [ ] Run `bun run test packages/core/src packages/react/src packages/base-ui/src`.
- [ ] Run `bun run test:browser`.
- [ ] Run `bun run build`.
- [ ] Commit with `chore: verify filtering ui`.

## Exit Criteria

- `GridState.version` is `2`; v1 persisted states migrate safely.
- `GridState.filter` and `GridState.columnFilters` are independent state slices.
- Adapter queries receive exactly one effective `FilterExpr`.
- Column filters process through an AND-only root merge with the programmatic filter.
- `gridApi.getEffectiveFilterOperators(columnId)` exposes the same capability-gated operator list used by built-in controls.
- Column filter models are typed as a discriminated union.
- Empty UI-equivalent filters delete the column filter entry.
- Missing restored column filters drop with `gridApi.events.warning`.
- Known view-only column filters fail validation.
- Unsupported operators drop with warning and do not crash queries.
- `@bgrid/react` exposes `useColumnFilter`, `renderColumnFilterControl`, `BGridToolbar`, and chip label formatting helpers.
- `@bgrid/base-ui` provides default non-modal popover filter controls and `DefaultBGridToolbar`.
- Filter debounce is internal to BaseUI controls and clears on unmount.
- Enum defaults support up to 50 inline values; larger enums require custom controls.
- Filter message keys are exported as stable public API.
- Date filters are date-only with `YYYY-MM-DD` model values.
- Verification passes:
  - `bun run lint`
  - `bun run typecheck`
  - `bun run test packages/core/src packages/react/src packages/base-ui/src`
  - `bun run test:browser`
  - `bun run build`
