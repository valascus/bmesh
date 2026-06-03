# Phase 9 — Detail Rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add expandable detail rows anchored to data rows, with measured bounded height, persisted expansion state, keyboard support, and scroll anchoring.

**Architecture:** Phase 9 builds on Phase 8's `RenderRow` body model and row-height metrics. Core owns detail expansion state, row projection, transient measured-height storage, and serialized `expandedDetail`. React owns the `renderDetail` slot, detail-row DOM, ResizeObserver measurement, and user interactions.

**Tech Stack:** TypeScript strict mode, Bun, Vitest, React 19, happy-dom, ResizeObserver where available, Playwright examples.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0004-renderer-mode-abstraction.md`
- `docs/plans/2026-05-19-phase-08-grouping-pinned-summary-rows.md`
- `packages/core/src/grid/render-row.ts`
- `packages/core/src/grid/create-grid.ts`
- `packages/core/src/grid/grid-api.ts`
- `packages/core/src/grid/grid-snapshot.ts`
- `packages/core/src/grid/grid-state.ts`
- `packages/react/src/components/row-pool.tsx`
- `packages/react/src/components/viewport.tsx`
- `packages/react/src/interactions/use-grid-interactions.ts`
- `packages/react/src/types/hbfs-grid-props.ts`

## Prerequisites

- Phase 8 must be complete through at least:
  - `RenderRow<TRow>` data/group body union.
  - `flattenRenderRows` or equivalent core row projection.
  - row-height metrics that do not hard-code `index * rowHeight`.
  - group/pinned ARIA row-index accounting.
- Phase 9 must not start while `GridSnapshot.rows` is still `TRow[]`.

## Scope Commitments

- Detail rows are synthetic body rows inserted immediately after their parent data row.
- Only data rows can have detail rows. Group rows, pinned rows, and existing detail rows cannot have detail rows.
- Detail rows do not participate in selection, range selection, copy-as-TSV, sort, filter, grouping, live patches, or pinned panels.
- Parent data rows expose `aria-expanded`; detail rows render as `role="row"` with one full-width `role="gridcell"` container.
- `GridState.version` remains `3`; `expandedDetail` already exists and becomes active.
- Detail expansion is controlled by core APIs and persisted through `getState()` / `applyState()`.
- React exposes a `renderDetail` slot. If no `renderDetail` is supplied, detail APIs return a validation error rather than rendering empty rows.
- Detail row height is bounded and measured:
  - data and group rows continue to use fixed `rowHeight`.
  - detail rows use an estimated height until measured.
  - measured height is clamped to configured min/max.
- Scroll anchoring preserves the parent row's visual position when detail rows expand, collapse, or remeasure.
- Measured detail heights are runtime-only layout data. They are kept in the `createGrid` closure and are never serialized by `getState()`.

## Public API Shape

Add to `GridApi<TRow>`:

```ts
toggleDetail(rowId: string): AdapterResult<void>;
setDetailExpansion(expanded: readonly string[]): AdapterResult<void>;
setRenderRowHeight(rowId: string, height: number): AdapterResult<void>;
```

Add event type:

```ts
export interface DetailExpansionChangeEvent {
  expandedDetail: readonly string[];
  previousExpandedDetail: readonly string[];
  source: "api" | "state";
}
```

Expose it under `gridApi.events.detailExpansionChange`.

Extend `RenderRow<TRow>`:

```ts
export type DetailRenderRow<TRow> = {
  kind: "detail";
  rowId: string;
  parentRowId: string;
  row: TRow;
};

export type RenderRow<TRow> =
  | DataRenderRow<TRow>
  | GroupRenderRow<TRow>
  | DetailRenderRow<TRow>;
```

Detail row ids use:

```ts
export const getDetailRowId = (parentRowId: string): string => `detail:${parentRowId}`;
```

Add to `HBFSGridProps<TRow>`:

```ts
renderDetail?: (context: DetailRendererContext<TRow>) => ReactNode;
detailRowEstimatedHeight?: number;
detailRowMinHeight?: number;
detailRowMaxHeight?: number;
```

Add:

```ts
export interface DetailRendererContext<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  expanded: boolean;
}
```

## File Structure

Core:

- Modify: `packages/core/src/grid/render-row.ts`
- Modify: `packages/core/src/grid/render-row.test.ts`
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/grid-snapshot.ts`
- Modify: `packages/core/src/grid/grid-state.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/grid/create-grid.integration.test.ts`
- Modify: `packages/core/src/index.ts`

React:

- Create: `packages/react/src/components/detail-row.tsx`
- Create: `packages/react/src/components/detail-row.test.tsx`
- Create: `packages/react/src/hooks/use-measured-row-height.ts`
- Create: `packages/react/src/hooks/use-measured-row-height.test.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/interactions/copy-tsv.ts`
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`
- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Modify: `packages/react/src/index.ts`
- Modify: `packages/react/src/styles.css`

Examples:

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-detail-rows.spec.ts`
- Modify: `docs/plans/INDEX.md`

## Implementation Tasks

### Task 1: Add Detail Render Row Projection

**Files:**

- Modify: `packages/core/src/grid/render-row.ts`
- Modify: `packages/core/src/grid/render-row.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing projection tests**

Add tests to `packages/core/src/grid/render-row.test.ts`:

```ts
it("inserts detail rows immediately after expanded data rows", () => {
  const rows = [
    { kind: "data", rowId: "a", row: { id: "a" } },
    { kind: "data", rowId: "b", row: { id: "b" } },
  ] satisfies RenderRow<{ id: string }>[];

  expect(insertDetailRows(rows, new Set(["a"]))).toEqual([
    rows[0],
    { kind: "detail", rowId: "detail:a", parentRowId: "a", row: { id: "a" } },
    rows[1],
  ]);
});

it("does not add detail rows after group rows", () => {
  const rows = [{ kind: "group", rowId: "group:a", group: groupRow, expanded: true }];

  expect(insertDetailRows(rows, new Set(["group:a"]))).toEqual(rows);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `bun test packages/core/src/grid/render-row.test.ts`

Expected: FAIL because detail row helpers do not exist.

- [ ] **Step 3: Implement detail row helpers**

Add `DetailRenderRow`, `getDetailRowId`, and `insertDetailRows`.

- [ ] **Step 4: Export detail row helpers**

Update `packages/core/src/index.ts`.

- [ ] **Step 5: Run projection tests**

Run: `bun test packages/core/src/grid/render-row.test.ts`

Expected: PASS.

### Task 2: Add Core Detail Expansion API

**Files:**

- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing API tests**

Add to `packages/core/src/grid/create-grid.commands.test.ts`:

```ts
it("toggleDetail toggles expandedDetail for loaded data rows", async () => {
  const grid = createGrid({ adapter, getRowId, scheduler });
  grid.start();
  await flushScheduler();

  expect(grid.toggleDetail("a").ok).toBe(true);
  expect(grid.getState().expandedDetail).toEqual(["a"]);
  expect(grid.toggleDetail("a").ok).toBe(true);
  expect(grid.getState().expandedDetail).toEqual([]);
});

it("setDetailExpansion emits detailExpansionChange", () => {
  const grid = createGrid({ adapter, getRowId, enabled: false });
  const events: DetailExpansionChangeEvent[] = [];
  grid.events.detailExpansionChange.subscribe((event) => events.push(event));

  const result = grid.setDetailExpansion(["a", "b"]);

  expect(result.ok).toBe(true);
  expect(events).toHaveLength(1);
  expect(events[0]?.expandedDetail).toEqual(["a", "b"]);
});
```

- [ ] **Step 2: Run command tests and verify they fail**

Run: `bun test packages/core/src/grid/create-grid.commands.test.ts`

Expected: FAIL because APIs and event do not exist.

- [ ] **Step 3: Implement expansion state**

Track `expandedDetail` as a `Set<string>` in `create-grid.ts`. Initialize from migrated `initialState.expandedDetail`, serialize in `getState()`, and apply in `applyState()`.

- [ ] **Step 4: Implement API methods**

`toggleDetail(rowId)` validates that `getRow(rowId)` exists for direct user/API toggles. `setDetailExpansion(expanded)` stores unique ids in input order and may hold pending ids before data loads, so `initialState` / `applyState()` restore does not fail just because the row is outside the loaded window.

After each successful render-row projection/refetch, prune `expandedDetail` ids whose parent data row no longer exists and emit `detailExpansionChange` when pruning changes state. Phase 13 row-delete patches should perform the same cleanup immediately for deleted parent rows.

- [ ] **Step 5: Run command tests**

Run: `bun test packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

### Task 3: Add Detail Row Height Measurement State

**Files:**

- Modify: `packages/core/src/grid/render-row.ts`
- Modify: `packages/core/src/grid/render-row.test.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write failing height tests**

Add to `packages/core/src/grid/render-row.test.ts`:

```ts
it("uses measured detail height when available", () => {
  const rows = [
    { kind: "data", rowId: "a", row: { id: "a" } },
    { kind: "detail", rowId: "detail:a", parentRowId: "a", row: { id: "a" } },
  ] satisfies RenderRow<{ id: string }>[];

  const metrics = computeRenderRowMetrics(rows, (row) => (row.kind === "detail" ? 96 : 32));

  expect(metrics.totalHeight).toBe(128);
  expect(metrics.offsets).toEqual([0, 32]);
});
```

- [ ] **Step 2: Run tests and verify they fail if metrics are not detail-aware**

Run: `bun test packages/core/src/grid/render-row.test.ts`

Expected: FAIL until detail-aware metrics exist.

- [ ] **Step 3: Implement `setRenderRowHeight`**

`setRenderRowHeight(rowId, height)` stores measured heights for synthetic rows in transient module state, clamps invalid values to a validation error, and updates the snapshot so viewport projection can re-run. Do not persist measured heights in `GridState`; they depend on font rendering, zoom, browser, and container width.

- [ ] **Step 4: Run core tests**

Run: `bun test packages/core/src/grid/render-row.test.ts packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

### Task 4: Add React Detail Row Slot And Component

**Files:**

- Create: `packages/react/src/components/detail-row.tsx`
- Create: `packages/react/src/components/detail-row.test.tsx`
- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/index.ts`
- Modify: `packages/react/src/styles.css`

- [ ] **Step 1: Write failing component tests**

Create `packages/react/src/components/detail-row.test.tsx`:

```tsx
it("renders detail content in a full-width grid row", () => {
  render(
    <DetailRow
      rowId="detail:a"
      parentRowId="a"
      ariaRowIndex={3}
      renderDetail={() => <div>Audit trail</div>}
    />,
  );

  expect(screen.getByRole("row")).toHaveAttribute("data-hbfs-grid-row-id", "detail:a");
  expect(screen.getByRole("gridcell")).toHaveTextContent("Audit trail");
});
```

- [ ] **Step 2: Run component tests and verify they fail**

Run: `bun test packages/react/src/components/detail-row.test.tsx`

Expected: FAIL because `DetailRow` does not exist.

- [ ] **Step 3: Add React props**

Add `renderDetail`, `detailRowEstimatedHeight`, `detailRowMinHeight`, and `detailRowMaxHeight` to controlled and inline `HBFSGridProps`.

- [ ] **Step 4: Render detail rows in `RowPool`**

Switch on `renderRow.kind`. For `"detail"`, render `DetailRow` instead of data cells.

- [ ] **Step 5: Run React component tests**

Run: `bun test packages/react/src/components/detail-row.test.tsx packages/react/src/components/row-pool.test.tsx`

Expected: PASS.

### Task 5: Add Measurement Hook And Scroll Anchoring

**Files:**

- Create: `packages/react/src/hooks/use-measured-row-height.ts`
- Create: `packages/react/src/hooks/use-measured-row-height.test.tsx`
- Modify: `packages/react/src/components/detail-row.tsx`
- Modify: `packages/react/src/components/viewport.tsx`

- [ ] **Step 1: Write failing measurement tests**

Create `packages/react/src/hooks/use-measured-row-height.test.tsx`:

```tsx
it("reports clamped measured height to the grid api", () => {
  const api = makeApi();
  const { result } = renderHook(() =>
    useMeasuredRowHeight({
      api,
      rowId: "detail:a",
      minHeight: 48,
      maxHeight: 240,
    }),
  );

  act(() => result.current.report(500));

  expect(api.setRenderRowHeight).toHaveBeenCalledWith("detail:a", 240);
});
```

- [ ] **Step 2: Run measurement tests and verify they fail**

Run: `bun test packages/react/src/hooks/use-measured-row-height.test.tsx`

Expected: FAIL because the hook does not exist.

- [ ] **Step 3: Implement measurement hook**

Use `ResizeObserver` when available. Expose a `report(height)` helper for tests. Clamp to `minHeight` / `maxHeight`, then call `api.setRenderRowHeight`.

Only call `api.setRenderRowHeight` when the clamped height differs from the last reported height for that detail row. This keeps ResizeObserver settling and React StrictMode double effects idempotent.

- [ ] **Step 4: Implement scroll anchoring**

When toggling detail from React interaction, capture an anchor before the state change and apply it once after commit:

- For direct expand/collapse, anchor on the toggled parent data row.
- For height remeasure without an explicit toggled parent, anchor on the topmost visible data/group row.
- Capture `{ transitionId, rowId, top }` in the event handler before calling the core API.
- Apply the scroll adjustment in `useLayoutEffect` after the render that contains the matching `transitionId`.
- Clear the pending anchor after one successful adjustment so React 19 concurrent rendering and StrictMode dev double effects cannot apply the same delta twice.
- If the anchor row is no longer mounted, drop the anchor without adjustment.

- [ ] **Step 5: Run measurement and viewport tests**

Run: `bun test packages/react/src/hooks/use-measured-row-height.test.tsx packages/react/src/components/viewport.test.tsx`

Expected: PASS.

### Task 6: Add Detail Interactions And Copy Rules

**Files:**

- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/interactions/copy-tsv.ts`
- Modify: `packages/react/src/interactions/copy-tsv.test.ts`

- [ ] **Step 1: Write failing interaction tests**

Add to `packages/react/src/interactions/use-grid-interactions.test.tsx`:

```tsx
it("expands and collapses detail with ArrowRight and ArrowLeft on data rows", async () => {
  const user = userEvent.setup();
  render(<GridWithDetail />);

  await user.keyboard("{ArrowRight}");
  expect(screen.getByText("Audit trail")).toBeInTheDocument();

  await user.keyboard("{ArrowLeft}");
  expect(screen.queryByText("Audit trail")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run interaction tests and verify they fail**

Run: `bun test packages/react/src/interactions/use-grid-interactions.test.tsx`

Expected: FAIL until detail keyboard support exists.

- [ ] **Step 3: Implement keyboard and pointer behavior**

`ArrowRight` expands a focused data row when `renderDetail` exists. `ArrowLeft` collapses it. Pointer/click detail toggles may be exposed through a small button rendered by the default data row affordance.

Clicks inside the detail row container must not trigger parent row selection, range selection, or focus movement. Interactive controls inside `renderDetail` keep their normal behavior inside the detail container.

- [ ] **Step 4: Update copy rules**

If a copied range includes detail rows, copy only data rows and announce the skipped count through the existing live-announcement path. Do not hard-block a mixed range.

- [ ] **Step 5: Run interaction and copy tests**

Run: `bun test packages/react/src/interactions/use-grid-interactions.test.tsx packages/react/src/interactions/copy-tsv.test.ts`

Expected: PASS.

### Task 7: Add Example And Browser Coverage

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-detail-rows.spec.ts`
- Modify: `docs/plans/INDEX.md`

- [ ] **Step 1: Add detail content to the example**

`apps/examples/src/basic.tsx` should render a compact audit/match-reason detail panel for each row using `renderDetail`.

- [ ] **Step 2: Write Playwright coverage**

Create `apps/examples/tests/hbfs-grid-detail-rows.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("expands, measures, and collapses detail rows", async ({ page }) => {
  await page.goto("/");

  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.focus();
  await page.keyboard.press("ArrowRight");

  await expect(page.locator('[data-hbfs-grid-row-id^="detail:"]').first()).toBeVisible();
  await expect(firstRow).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[data-hbfs-grid-row-id^="detail:"]')).toHaveCount(0);
});
```

- [ ] **Step 3: Run browser test and verify it fails before implementation**

Run: `bun run test:browser --grep detail`

Expected before implementation: FAIL because detail rows are missing.

- [ ] **Step 4: Update roadmap index**

Set Phase 9 to plan written when this plan lands. Set implementation complete only after all verification passes.

- [ ] **Step 5: Run browser test after implementation**

Run: `bun run test:browser --grep detail`

Expected after implementation: PASS.

## Final Verification

Run:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep detail
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS
- `bun run typecheck`: PASS
- `bun run test`: PASS
- `bun run test:browser --grep detail`: PASS

## Phase 9 Self-Review Notes

- The plan does not create a new grid-state version because `expandedDetail` already exists in `GridState.version: 3`.
- Detail rows reuse Phase 8's synthetic row model rather than introducing a separate rendering path.
- Scroll anchoring and measured height are included here, not deferred, because they are the core difference between detail rows and fixed-height data/group rows.
- Detail rows are intentionally excluded from copy, selection, live patches, and pinned panels.
- Detail-row height measurements are transient layout cache, not persisted state.
