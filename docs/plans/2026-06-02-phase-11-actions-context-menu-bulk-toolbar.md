# Phase 11 — Actions + Context Menu + Bulk Toolbar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task ends with a Conventional Commit.

**Goal:** Ship row actions, cell/row/header context-menu events, and a selection-aware bulk toolbar on top of the filter-only `AllMatchingScope` selection model (Task-0 T0.2), with an `ActionContext`, default-N inline-vs-kebab layout, async pending/disabled affordances, `requiresConfirm`, keyboard parity, and live-region feedback.

**Architecture:** Core owns the action model (`ActionContext`, `(row|selection, ctx)` `onClick`), the filter-only `AllMatchingScope<TRow>` selection variant, pure precision-aware membership/count helpers (`isRowSelected` / `getSelectedRowCount` / `buildAllMatchingScope`), and three context-menu event channels. `@hbfs-grid/react` renders a neutral actions column (bare buttons + data hooks), threads the context-menu events with anchor rects + `preventDefault`, exposes `useContextMenuState` / `useConfirmDialogState` and a selection-aware `HBFSGridToolbar` context — and never imports BaseUI. `@hbfs-grid/base-ui` mounts BaseUI `Menu` / `AlertDialog` into those neutral slots plus a styled toolbar/kebab.

**Tech Stack:** TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspaces, Vitest + happy-dom for React DOM tests, React 19, `@base-ui/react` (peer of `@hbfs-grid/base-ui` only), Playwright + `@axe-core/playwright` in `apps/examples`.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` (§3 T0.2, §5 Phase 11, §6 sequencing, §8 glossary, §9 deferred)
- `docs/adr/0011-state-and-selection-contract.md` (all-matching scope + helpers)
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md` (no aggregates-over-selection; `requiresConfirm` is the only confirmation layer)
- `packages/core/src/columns/column-def.ts` (existing `ActionBase` / `RowAction` / `BulkAction` / `ActionsColumnDef`)
- `packages/core/src/selection/selection.ts` + `selection.test.ts` (the `query`-bearing all-matching variant being replaced)
- `packages/core/src/grid/create-grid.ts` (`setSelection` ~`:2178`, `selectionsEqual` ~`:273`, effective filter at `currentViewQuery.filter`, `selectAllAcrossPages` gates ~`:336`/`:1480`)
- `packages/core/src/grid/events.ts`, `grid-api.ts`, `grid-snapshot.ts`, `query-key.ts`
- `packages/react/src/components/cell.tsx` (membership check `:67`), `row-pool.tsx` (membership check `:84`)
- `packages/react/src/components/grid-toolbar.tsx`, `packages/react/src/types/hbfs-grid-props.ts`, `packages/react/src/components/grid-view.tsx`
- `packages/react/src/interactions/use-grid-interactions.ts`, `live-announcements.ts`
- `packages/base-ui/src/column-menu.tsx` (BaseUI `Menu` pattern), `packages/base-ui/src/grid-toolbar.tsx`

## Task-0 Ownership

This phase **OWNS T0.2** and implements it first (Tasks 1–4):

- `AllMatchingScope<TRow> = { filter?: FilterExpr<TRow> }` replacing the all-matching variant's `query: Query<TRow>`.
- Pure core helpers `isRowSelected(selection, rowId)`, `getSelectedRowCount(selection, totalCount, precision)`, `buildAllMatchingScope(grid)`.
- Data-row-only membership enforced at the `cell.tsx` / `row-pool.tsx` call sites using the render-row kind.

This phase **CONSUMES** (already shipped, do not re-implement): Phase 4B selection model, Phase 5 column system + `NormalizedColumn` + slot pattern, Phase 6 themes. It does **not** implement T0.3 (filter-equality-at-every-ingress, view-change auto-clear) — that is Phase 12. It keeps the existing `selectAllAcrossPages` gate untouched.

---

## File Structure

### Core (`packages/core/src`)

- Modify `selection/selection.ts` — `AllMatchingScope<TRow>`; replace `query` with `scope` in `Selection` + `GridStateSelection`; update (de)serializers; add `isRowSelected` / `getSelectedRowCount`.
- Modify `selection/selection.test.ts` — port `query` tests to `scope`; add helper tests.
- Create `selection/all-matching-scope.ts` — `buildAllMatchingScope` (needs a `GridApi` filter accessor) + `AllMatchingScopeInput`.
- Create `selection/all-matching-scope.test.ts`.
- Modify `columns/column-def.ts` — add `ActionContext<TRow>`; widen `RowAction.onClick`/`visible`/`disabled` to receive `ctx`; same for `BulkAction`.
- Create `columns/action-resolution.ts` — pure `resolveRowActionState` / `resolveBulkActionState` (visible/enabled).
- Create `columns/action-resolution.test.ts`.
- Modify `grid/events.ts` — three context-menu event payload types; `GridWarningEvent` action-failed/confirm-dismissed variants. (The `SelectionChangeEvent.source` union extension to `'patch' | 'view-change'` is owned by Phase 12 / T0.3; this phase emits only the existing `'api'`.)
- Modify `grid/grid-api.ts` — expose `getEffectiveFilter()`; nothing else new this phase.
- Modify `grid/create-grid.ts` — `selectionsEqual` reads `scope`; `getEffectiveFilter()`; keep `query`→`scope` rename through all selection sites.
- Modify `grid/create-grid.commands.test.ts` — `getEffectiveFilter` test.
- Modify `index.ts` — export `AllMatchingScope`, `ActionContext`, helpers, resolution, context-menu event types.

### React (`packages/react/src`)

- Create `components/actions-cell.tsx` + `actions-cell.test.tsx` — neutral inline-vs-kebab actions column renderer.
- Create `interactions/action-runner.ts` + `action-runner.test.ts` — async pending FSM, ctx construction, warning emission.
- Create `hooks/use-context-menu-state.ts` + `use-context-menu-state.test.tsx`.
- Create `hooks/use-confirm-dialog-state.ts` + `use-confirm-dialog-state.test.tsx`.
- Create `interactions/context-menu-events.ts` + `context-menu-events.test.ts` — pure anchor-rect + target-id payload builders.
- Modify `components/cell.tsx` — `isRowSelected` core helper at call site; emit cell/row context-menu events; right-click-selects-unselected.
- Modify `components/row-pool.tsx` — `isRowSelected` core helper; route `actions`-type columns to `ActionsCell`.
- Modify `components/grid-toolbar.tsx` — selection-aware `GridToolbarContext` (count/precision/bulk actions/clear).
- Modify `components/grid-view.tsx` — context-menu events; `selectionChange.source` aware announcer; bulk-action live-region.
- Modify `interactions/use-grid-interactions.ts` — `Shift+F10` / ContextMenu key parity.
- Modify `interactions/live-announcements.ts` — bulk-action announcement key; reuse core `getSelectedRowCount`.
- Modify `types/hbfs-grid-props.ts` — `GridToolbarContext` selection fields; `actionsDisplayMax`; context-menu slot props.
- Modify `index.ts` — export new hooks/types/components.
- Modify `styles.css` — `.hbfs-grid-actions-cell`, `.hbfs-grid-actions-kebab`, `.hbfs-grid-toolbar-selection`, tone class names.

### base-ui (`packages/base-ui/src`)

- Create `context-menu.tsx` + `context-menu.test.tsx` — BaseUI `Menu` mounted at an anchor rect.
- Create `confirm-dialog.tsx` + `confirm-dialog.test.tsx` — BaseUI `AlertDialog`.
- Create `bulk-toolbar.tsx` + `bulk-toolbar.test.tsx` — styled selection toolbar + kebab.
- Modify `index.ts` — export the three.

### Examples + docs

- Modify `apps/examples/src/basic.tsx` — real row actions + bulk toolbar + context menu.
- Create `apps/examples/tests/hbfs-grid-actions.spec.ts` — Playwright + axe.
- Create `docs/guides/actions-context-menu-bulk-toolbar.md`.
- Modify `docs/plans/INDEX.md` — Phase 11 status.
- Create `.changeset/phase-eleven-actions.md`.

---

## Tasks

### Task 1: Introduce `AllMatchingScope` and rename the all-matching `query` to `scope` (T0.2)

**Files:**
- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/selection/selection.test.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/selection/selection.test.ts`

- [ ] **Step 1: Write failing serializer tests for the `scope` shape.** Replace the three `query`-bearing tests (`serializes all-matching selections with their query`, `passes an all-matching selection query to a bulk action`, `does not include rowAnchorId in all-matching selections`) and the top-level `query` fixture in `packages/core/src/selection/selection.test.ts`. New fixture + tests:

```ts
const scope: AllMatchingScope<Row> = {
  filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
};

it("serializes all-matching selections with their scope", () => {
  const selection: Selection<Row> = {
    kind: "all-matching",
    scope,
    excludedRowIds: new Set(["c"]),
  };

  expect(serializeSelection(selection)).toEqual({
    kind: "all-matching",
    scope,
    excludedRowIds: ["c"],
  });
  const restored = deserializeSelection(serializeSelection(selection));
  expect(restored.kind).toBe("all-matching");
  if (restored.kind === "all-matching") {
    expect(restored.scope).toEqual(scope);
    expect([...restored.excludedRowIds]).toEqual(["c"]);
  }
});

it("serializes an all-matching selection with no filter (select-all, no active filter)", () => {
  const selection: Selection<Row> = {
    kind: "all-matching",
    scope: {},
    excludedRowIds: new Set(),
  };
  expect(serializeSelection(selection)).toEqual({
    kind: "all-matching",
    scope: {},
    excludedRowIds: [],
  });
});

it("does not include rowAnchorId in all-matching selections", () => {
  const selection: Selection<Row> = {
    kind: "all-matching",
    scope,
    excludedRowIds: new Set(["c"]),
  };
  expect(serializeSelection(selection)).not.toHaveProperty("rowAnchorId");
});
```

Update the imports at top of the test to `import type { AllMatchingScope, GridState, ... } from "../index";` and drop the now-unused `Query` import. Update the `composes grid state` test's `serializeSelection({ kind: "all-matching", query, ... })` call to `{ kind: "all-matching", scope, excludedRowIds: new Set() }`, and remove the `state.filter = query.filter` line's dependency on the deleted `query` by setting `filter: scope.filter`.

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/selection/selection.test.ts`. Expected FAIL: `AllMatchingScope` not exported; `scope` not a property of the all-matching variant.

- [ ] **Step 3: Implement `AllMatchingScope` + rename `query` → `scope`.** Edit `packages/core/src/selection/selection.ts`. Replace the `import type { Query }` line:

```ts
import type { FilterExpr } from "../adapter/query";

export interface AllMatchingScope<TRow> {
  filter?: FilterExpr<TRow>;
}
```

In the `Selection<TRow>` union, replace `query: Query<TRow>;` with `scope: AllMatchingScope<TRow>;`. In `GridStateSelection<TRow>`, replace `query: Query<TRow>;` with `scope: AllMatchingScope<TRow>;`. In `serializeSelection`'s all-matching branch:

```ts
  return {
    kind: "all-matching",
    scope: selection.scope,
    excludedRowIds: [...selection.excludedRowIds],
  };
```

In `deserializeSelection`'s all-matching branch:

```ts
  return {
    kind: "all-matching",
    scope: selection.scope,
    excludedRowIds: new Set(selection.excludedRowIds),
  };
```

- [ ] **Step 4: Export `AllMatchingScope`.** In `packages/core/src/index.ts`, add `AllMatchingScope` to the `export type { CellRef, FocusedCell, ... } from "./selection/selection";` block (alphabetical: before `CellRef`).

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/core/src/selection/selection.test.ts`. Expected PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(core): replace all-matching selection query with filter-only AllMatchingScope"`

---

### Task 2: Update `create-grid` selection equality + grid-state to the `scope` shape

**Files:**
- Modify: `packages/core/src/grid/create-grid.ts` (selection equality ~`:267`–`:288`; all-matching ingress sites `:336`, `:1480`)
- Modify: `packages/core/src/grid/grid-state.ts` (if it references the all-matching `query`)
- Modify: `packages/core/src/grid/grid-state.test.ts`
- Test: `bun run typecheck` + existing grid-state/selection tests

- [ ] **Step 1: Locate every `query` reference on the all-matching variant.** Run: `bun run test packages/core/src/grid/grid-state.test.ts` and `grep -rn "\.query" packages/core/src/grid/create-grid.ts packages/core/src/grid/grid-state.ts` to confirm the sites. The only selection-related one is `selectionQueriesEqual(a.query, b.query)` at `create-grid.ts:284`.

- [ ] **Step 2: Write a failing equality test.** Add to `packages/core/src/grid/create-grid.commands.test.ts`:

```ts
it("treats all-matching selections with equal scope filters as equal", () => {
  const scheduler = createManualScheduler();
  const adapter = makeAdapter();
  adapter.capabilities.selectAllAcrossPages = true;
  const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
  const filter = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
  };
  expect(grid.setSelection({ kind: "all-matching", scope: { filter }, excludedRowIds: new Set() }).ok).toBe(true);
  let emissions = 0;
  grid.events.selectionChange.subscribe(() => {
    emissions += 1;
  });
  // Same scope filter, structurally re-created: no change emitted.
  grid.setSelection({
    kind: "all-matching",
    scope: { filter: { ...filter } },
    excludedRowIds: new Set(),
  });
  expect(emissions).toBe(0);
});
```

- [ ] **Step 3: Run and verify FAIL.** Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts`. Expected FAIL: `Property 'query' does not exist` (type error) / `scope` not handled by `selectionsEqual`, so the equal selection re-emits.

- [ ] **Step 4: Rewrite the all-matching equality on `scope`.** In `packages/core/src/grid/create-grid.ts` replace `selectionQueriesEqual`:

```ts
const allMatchingScopesEqual = <TRow>(
  a: AllMatchingScope<TRow>,
  b: AllMatchingScope<TRow>,
): boolean => {
  const left = canonicalizeViewQuery({ filter: a.filter });
  const right = canonicalizeViewQuery({ filter: b.filter });
  return left.ok && right.ok && left.value === right.value;
};
```

Update the all-matching branch of `selectionsEqual`:

```ts
  if (a.kind === "all-matching" && b.kind === "all-matching") {
    return (
      stringSetsEqual(a.excludedRowIds, b.excludedRowIds) && allMatchingScopesEqual(a.scope, b.scope)
    );
  }
```

Add `AllMatchingScope` to the `import type { ... } from "../selection/selection"` line, and ensure `canonicalizeViewQuery` is imported (it is, at `:53`). Remove the now-unused `canonicalizeQuery` import if it is no longer referenced (run `grep -n "canonicalizeQuery" packages/core/src/grid/create-grid.ts` — if only the removed helper used it, drop it from the import on `:53`).

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts` and `bun run typecheck`. Expected PASS. If `grid-state.ts` references the old `query`, fix it to `scope` (it stores `GridStateSelection`, so the serializer change in Task 1 already covers it — typecheck confirms).

- [ ] **Step 6: Commit.** `git commit -am "refactor(core): compare all-matching selections by canonical scope filter"`

---

### Task 3: Pure precision-aware `isRowSelected` and `getSelectedRowCount` helpers (T0.2)

**Files:**
- Modify: `packages/core/src/selection/selection.ts`
- Modify: `packages/core/src/selection/selection.test.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/selection/selection.test.ts`

- [ ] **Step 1: Write failing helper tests.** Add to `packages/core/src/selection/selection.test.ts`:

```ts
import { isRowSelected, getSelectedRowCount } from "../index";

describe("isRowSelected", () => {
  it("reports membership for explicit selections by rowId", () => {
    const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a", "b"]) };
    expect(isRowSelected(selection, "a")).toBe(true);
    expect(isRowSelected(selection, "z")).toBe(false);
  });

  it("treats every data row as selected for all-matching except excluded ids", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c"]),
    };
    expect(isRowSelected(selection, "a")).toBe(true);
    expect(isRowSelected(selection, "c")).toBe(false);
  });
});

describe("getSelectedRowCount", () => {
  it("counts explicit selections regardless of precision", () => {
    const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a", "b"]) };
    expect(getSelectedRowCount(selection, 100, "exact")).toEqual({ count: 2, precision: "exact" });
  });

  it("computes exact all-matching count as totalCount minus excluded", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c", "d"]),
    };
    expect(getSelectedRowCount(selection, 50, "exact")).toEqual({ count: 48, precision: "exact" });
  });

  it("reports approximate all-matching count with approximate precision", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c"]),
    };
    expect(getSelectedRowCount(selection, 1000, "approximate")).toEqual({
      count: 999,
      precision: "approximate",
    });
  });

  it("returns undefined count when precision is none", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(),
    };
    expect(getSelectedRowCount(selection, undefined, "none")).toEqual({
      count: undefined,
      precision: "none",
    });
  });

  it("clamps all-matching count at zero when more are excluded than total", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["a", "b", "c"]),
    };
    expect(getSelectedRowCount(selection, 2, "exact")).toEqual({ count: 0, precision: "exact" });
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/selection/selection.test.ts`. Expected FAIL: helpers not exported.

- [ ] **Step 3: Implement the pure helpers.** Append to `packages/core/src/selection/selection.ts` (add `TotalCountPrecision` to its imports):

```ts
import type { TotalCountPrecision } from "../adapter/capabilities";

export interface SelectedRowCount {
  count: number | undefined;
  precision: TotalCountPrecision;
}

/**
 * Pure membership test over **data-row ids only**. Synthetic group/detail/pinned ids must
 * be filtered out by the caller (using the render-row kind) before calling — this helper
 * never receives a row-kind parameter.
 */
export const isRowSelected = <TRow>(selection: Selection<TRow>, rowId: string): boolean => {
  if (selection.kind === "explicit") return selection.rowIds.has(rowId);
  return !selection.excludedRowIds.has(rowId);
};

/**
 * Precision-aware selected count. Explicit selections always return an exact size. All-matching
 * counts are `totalCount − excluded` for `exact`/`approximate`, mirroring the supplied precision,
 * and `undefined` for `none`.
 */
export const getSelectedRowCount = <TRow>(
  selection: Selection<TRow>,
  totalCount: number | undefined,
  precision: TotalCountPrecision,
): SelectedRowCount => {
  if (selection.kind === "explicit") {
    return { count: selection.rowIds.size, precision: "exact" };
  }
  if (precision === "none" || totalCount === undefined) {
    return { count: undefined, precision: "none" };
  }
  const count = Math.max(0, totalCount - selection.excludedRowIds.size);
  return { count, precision };
};
```

- [ ] **Step 4: Export the helpers.** In `packages/core/src/index.ts`, add `isRowSelected`, `getSelectedRowCount` to the `export { deserializeSelection, serializeSelection } from "./selection/selection";` line (alphabetical), and add `SelectedRowCount` to the type export block.

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/core/src/selection/selection.test.ts`. Expected PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(core): add precision-aware isRowSelected and getSelectedRowCount helpers"`

---

### Task 4: `buildAllMatchingScope` + `getEffectiveFilter()` API (T0.2)

**Files:**
- Create: `packages/core/src/selection/all-matching-scope.ts`
- Create: `packages/core/src/selection/all-matching-scope.test.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/selection/all-matching-scope.test.ts`, `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write a failing `buildAllMatchingScope` test.** Create `packages/core/src/selection/all-matching-scope.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildAllMatchingScope } from "./all-matching-scope";
import { Operator } from "../filtering/operators";

interface Row {
  id: string;
  amount: number;
}

describe("buildAllMatchingScope", () => {
  it("builds a filter-only scope from the effective filter", () => {
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
    };
    expect(buildAllMatchingScope<Row>({ getEffectiveFilter: () => filter })).toEqual({ filter });
  });

  it("omits filter when there is no effective filter", () => {
    expect(buildAllMatchingScope<Row>({ getEffectiveFilter: () => undefined })).toEqual({});
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/selection/all-matching-scope.test.ts`. Expected FAIL: module missing.

- [ ] **Step 3: Implement `buildAllMatchingScope`.** Create `packages/core/src/selection/all-matching-scope.ts`:

```ts
import type { FilterExpr } from "../adapter/query";
import type { AllMatchingScope } from "./selection";

export interface AllMatchingScopeInput<TRow> {
  /** Programmatic AND column filters already merged — the effective active view filter. */
  getEffectiveFilter: () => FilterExpr<TRow> | undefined;
}

/**
 * Produces the filter-only matched-set descriptor for an all-matching selection. No range,
 * sort, groupBy, or aggregations participate — only the effective filter.
 */
export const buildAllMatchingScope = <TRow>(
  input: AllMatchingScopeInput<TRow>,
): AllMatchingScope<TRow> => {
  const filter = input.getEffectiveFilter();
  return filter === undefined ? {} : { filter };
};
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/core/src/selection/all-matching-scope.test.ts`. Expected PASS.

- [ ] **Step 5: Write a failing `getEffectiveFilter()` API test.** Add to `packages/core/src/grid/create-grid.commands.test.ts`:

```ts
it("getEffectiveFilter returns the merged programmatic and column filter", () => {
  const scheduler = createManualScheduler();
  const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
  expect(grid.getEffectiveFilter()).toBeUndefined();
  const filter = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
  };
  grid.setFilter(filter);
  expect(grid.getEffectiveFilter()).toEqual(filter);
});
```

- [ ] **Step 6: Run and verify FAIL.** Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts`. Expected FAIL: `getEffectiveFilter` is not a function.

- [ ] **Step 7: Implement `getEffectiveFilter()`.** In `packages/core/src/grid/grid-api.ts`, add to the `GridApi<TRow>` interface after `getEffectiveFilterOperators` (`:96`):

```ts
  getEffectiveFilter(): FilterExpr<TRow> | undefined;
```

`FilterExpr` is already imported at `:5`. In `packages/core/src/grid/create-grid.ts`, add the method to the returned api object (place it next to `getEffectiveFilterOperators` in the object literal). The effective filter is the pre-merged `currentViewQuery.filter`:

```ts
    getEffectiveFilter() {
      return currentViewQuery.filter;
    },
```

- [ ] **Step 8: Run and verify PASS.** Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts` and `bun run typecheck`. Expected PASS.

- [ ] **Step 9: Export `buildAllMatchingScope`.** In `packages/core/src/index.ts`, add `buildAllMatchingScope` to the selection `export { ... } from "./selection/selection"` is the wrong module — add a new line:

```ts
export { buildAllMatchingScope } from "./selection/all-matching-scope";
export type { AllMatchingScopeInput } from "./selection/all-matching-scope";
```

- [ ] **Step 10: Commit.** `git commit -am "feat(core): add buildAllMatchingScope helper and getEffectiveFilter api"`

---

### Task 5: Enforce data-row-only membership at `cell.tsx` and `row-pool.tsx` call sites (T0.2)

**Files:**
- Modify: `packages/react/src/components/cell.tsx` (membership at `:66`–`:67`)
- Modify: `packages/react/src/components/row-pool.tsx` (membership at `:84`)
- Modify: `packages/react/src/components/cell.test.tsx`
- Test: `packages/react/src/components/cell.test.tsx`, `packages/react/src/components/row-pool.test.tsx`

- [ ] **Step 1: Write a failing all-matching membership test.** Add to `packages/react/src/components/cell.test.tsx` (it imports `Cell`, `NormalizedColumn`, `GridSnapshot`). Add a snapshot with an all-matching selection and assert the cell is marked selected:

```ts
it("marks a cell selected when an all-matching selection includes its data row", () => {
  const snapshot = makeSnapshot();
  snapshot.selection = { kind: "all-matching", scope: {}, excludedRowIds: new Set(["other"]) };
  render(
    <Cell
      api={makeApi(snapshot)}
      rowId="a"
      row={{ id: "a" }}
      column={column}
      snapshot={snapshot}
      ariaColIndex={1}
      interactions={noopInteractions}
      rangeMembershipPredicates={[]}
    />,
  );
  expect(screen.getByRole("gridcell")).toHaveClass("hbfs-grid-cell-selected");
});
```

(Reuse the existing `makeSnapshot` / `makeApi` / `column` / `noopInteractions` helpers in that file; if a helper name differs, match the existing test's helpers.)

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/components/cell.test.tsx`. Expected FAIL: cell uses `snapshot.selection.kind === "explicit" && rowIds.has` and ignores all-matching, so no `hbfs-grid-cell-selected`.

- [ ] **Step 3: Use the core helper at the cell call site.** In `packages/react/src/components/cell.tsx`, import the helper: `import { isRowSelected as isDataRowSelected } from "@hbfs-grid/core";`. Replace lines `:66`–`:67`:

```tsx
  const renderRow = api.getRenderRow(rowId);
  const isRowSelected = renderRow?.kind === "data" && isDataRowSelected(snapshot.selection, rowId);
```

This satisfies the T0.2 precondition: membership is only evaluated when the render-row kind is `data`. The range-selection block (`:68`–`:70`) stays explicit-only.

- [ ] **Step 4: Use the core helper at the row-pool call site.** In `packages/react/src/components/row-pool.tsx`, import `isRowSelected` from `@hbfs-grid/core` (add to the existing `@hbfs-grid/core` import block). `VirtualRow` only renders for `row.kind === "data"` (see the `RowPool` switch — group/detail are handled before `VirtualRow`), so the precondition holds. Replace `:84`:

```tsx
  const isSelected = isRowSelected(snapshot.selection, rowId);
```

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/react/src/components/cell.test.tsx packages/react/src/components/row-pool.test.tsx`. Expected PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(react): render all-matching selection via core isRowSelected at data-row call sites"`

---

### Task 6: `ActionContext` and ctx-aware action `onClick` / visible / disabled (core)

**Files:**
- Modify: `packages/core/src/columns/column-def.ts`
- Modify: `packages/core/src/selection/selection.test.ts` (action composition tests)
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/selection/selection.test.ts`, `bun run typecheck`

- [ ] **Step 1: Write a failing `ActionContext` composition test.** In `packages/core/src/selection/selection.test.ts`, replace the `composes grid state and row/bulk action types` action fixtures and the deleted `passes an all-matching selection query to a bulk action` test with ctx-aware versions:

```ts
it("invokes a row action with a row and an ActionContext", () => {
  let received: { hasApi: boolean; refreshed: boolean } | undefined;
  const action: RowAction<Row> = {
    id: "open",
    label: "Open",
    scope: "row",
    onClick: (row, ctx) => {
      ctx.refresh();
      received = { hasApi: ctx.gridApi !== undefined, refreshed: true };
      expect(row.id).toBeDefined();
    },
  };
  const ctx: ActionContext<Row> = {
    gridApi: {} as never,
    refresh: () => {},
    closeMenu: () => {},
  };
  void action.onClick({ id: "a", status: "break", amount: 1 }, ctx);
  expect(received).toEqual({ hasApi: true, refreshed: true });
});

it("invokes a bulk action with a selection and an ActionContext", () => {
  const action: BulkAction<Row> = {
    id: "write-off",
    label: "Write off",
    scope: "bulk",
    visible: (selection, ctx) => selection.kind === "explicit" && ctx.gridApi !== undefined,
    onClick: (selection, ctx) => {
      expect(selection.kind).toBeDefined();
      ctx.closeMenu();
    },
  };
  const ctx: ActionContext<Row> = { gridApi: {} as never, refresh: () => {}, closeMenu: () => {} };
  expect(action.visible?.({ kind: "explicit", rowIds: new Set() }, ctx)).toBe(true);
  void action.onClick({ kind: "explicit", rowIds: new Set(["a"]) }, ctx);
});
```

Add `ActionContext` to the `import type { ... } from "../index"` line.

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/selection/selection.test.ts`. Expected FAIL: `ActionContext` not exported; `onClick`/`visible` are arity-1.

- [ ] **Step 3: Add `ActionContext` and widen the action signatures.** In `packages/core/src/columns/column-def.ts`, add an import `import type { GridApi } from "../grid/grid-api";` at the top, then define `ActionContext` above `ActionBase`:

```ts
export interface ActionContext<TRow> {
  gridApi: GridApi<TRow>;
  /** Re-fetch the currently loaded ranges after a mutation completes. */
  refresh: () => void;
  /** Close the menu/dialog the action was invoked from (no-op for inline buttons). */
  closeMenu: () => void;
}
```

Widen `RowAction<TRow>`:

```ts
export interface RowAction<TRow> extends ActionBase {
  scope: "row";
  visible?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  disabled?: (row: TRow, ctx: ActionContext<TRow>) => boolean;
  onClick: (row: TRow, ctx: ActionContext<TRow>) => void | Promise<void>;
}
```

Widen `BulkAction<TRow>`:

```ts
export interface BulkAction<TRow> extends ActionBase {
  scope: "bulk";
  visible?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean;
  disabled?: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => boolean;
  onClick: (selection: Selection<TRow>, ctx: ActionContext<TRow>) => void | Promise<void>;
}
```

(Importing `GridApi` into `column-def.ts` is safe: `column-def.ts` is type-only re-exported and `grid-api.ts` imports column types only via `ColumnOverlay`, so there is no value cycle. If `bun run typecheck` reports a type-only cycle warning, change the import to `import type { GridApi } from "../grid/grid-api";` — already type-only — which tsgo resolves without emit.)

- [ ] **Step 4: Export `ActionContext`.** In `packages/core/src/index.ts`, add `ActionContext` to the `export type { Action, ActionBase, ... } from "./columns/column-def";` block (alphabetical: after `Action`).

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/core/src/selection/selection.test.ts` and `bun run typecheck`. Expected PASS. The example's `actions: [{ ... onClick: () => {} }]` in `apps/examples/src/basic.tsx` still typechecks because a 0-arg function is assignable to a 2-arg signature.

- [ ] **Step 6: Commit.** `git commit -am "feat(core): thread ActionContext through row and bulk action callbacks"`

---

### Task 7: Pure action visible/enabled resolution (core)

**Files:**
- Create: `packages/core/src/columns/action-resolution.ts`
- Create: `packages/core/src/columns/action-resolution.test.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/columns/action-resolution.test.ts`

- [ ] **Step 1: Write failing resolution tests.** Create `packages/core/src/columns/action-resolution.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveRowActionState, resolveBulkActionState } from "./action-resolution";
import type { ActionContext, BulkAction, RowAction, Selection } from "../index";

interface Row {
  id: string;
  status: "break" | "matched";
}

const ctx: ActionContext<Row> = { gridApi: {} as never, refresh: () => {}, closeMenu: () => {} };

describe("resolveRowActionState", () => {
  const base: RowAction<Row> = { id: "open", label: "Open", scope: "row", onClick: () => {} };

  it("defaults to visible and enabled", () => {
    expect(resolveRowActionState(base, { id: "a", status: "break" }, ctx)).toEqual({
      visible: true,
      disabled: false,
    });
  });

  it("honors visible and disabled predicates with the row and ctx", () => {
    const action: RowAction<Row> = {
      ...base,
      visible: (row) => row.status === "break",
      disabled: (row) => row.status === "matched",
    };
    expect(resolveRowActionState(action, { id: "a", status: "matched" }, ctx)).toEqual({
      visible: false,
      disabled: true,
    });
  });
});

describe("resolveBulkActionState", () => {
  const base: BulkAction<Row> = { id: "x", label: "X", scope: "bulk", onClick: () => {} };
  const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a"]) };

  it("defaults to visible and enabled", () => {
    expect(resolveBulkActionState(base, selection, ctx)).toEqual({ visible: true, disabled: false });
  });

  it("disables when the selection is empty by an explicit predicate", () => {
    const action: BulkAction<Row> = {
      ...base,
      disabled: (sel) => sel.kind === "explicit" && sel.rowIds.size === 0,
    };
    const empty: Selection<Row> = { kind: "explicit", rowIds: new Set() };
    expect(resolveBulkActionState(action, empty, ctx)).toEqual({ visible: true, disabled: true });
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/columns/action-resolution.test.ts`. Expected FAIL: module missing.

- [ ] **Step 3: Implement the resolver.** Create `packages/core/src/columns/action-resolution.ts`:

```ts
import type { Selection } from "../selection/selection";
import type { ActionContext, BulkAction, RowAction } from "./column-def";

export interface ResolvedActionState {
  visible: boolean;
  disabled: boolean;
}

export const resolveRowActionState = <TRow>(
  action: RowAction<TRow>,
  row: TRow,
  ctx: ActionContext<TRow>,
): ResolvedActionState => ({
  visible: action.visible ? action.visible(row, ctx) : true,
  disabled: action.disabled ? action.disabled(row, ctx) : false,
});

export const resolveBulkActionState = <TRow>(
  action: BulkAction<TRow>,
  selection: Selection<TRow>,
  ctx: ActionContext<TRow>,
): ResolvedActionState => ({
  visible: action.visible ? action.visible(selection, ctx) : true,
  disabled: action.disabled ? action.disabled(selection, ctx) : false,
});
```

- [ ] **Step 4: Export the resolver.** In `packages/core/src/index.ts`, add `resolveRowActionState`, `resolveBulkActionState` to the `export { getColumnValue, isFieldBackedColumn } from "./columns/column-def";` — wrong module; add a new export line:

```ts
export { resolveBulkActionState, resolveRowActionState } from "./columns/action-resolution";
export type { ResolvedActionState } from "./columns/action-resolution";
```

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/core/src/columns/action-resolution.test.ts`. Expected PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(core): add pure action visible/enabled resolution helpers"`

---

### Task 8: Context-menu event payloads + action-warning variants (core)

**Files:**
- Modify: `packages/core/src/grid/events.ts`
- Modify: `packages/core/src/grid/grid-api.ts`
- Modify: `packages/core/src/grid/create-grid.ts`
- Modify: `packages/core/src/grid/events.test.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/src/grid/events.test.ts`, `bun run typecheck`

- [ ] **Step 1: Write a failing context-menu channel test.** Add to `packages/core/src/grid/events.test.ts` (it already exercises `createChannel`). Add:

```ts
it("carries an anchor rect, target ids, and a preventDefault flag on a row context-menu event", () => {
  const channel = createChannel<RowContextMenuEvent>();
  const received: RowContextMenuEvent[] = [];
  channel.observable.subscribe((event) => received.push(event));
  channel.emit({
    rowId: "a",
    anchor: { x: 10, y: 20, width: 0, height: 0 },
    preventDefault: false,
  });
  expect(received[0]?.rowId).toBe("a");
  expect(received[0]?.anchor.x).toBe(10);
});
```

Add `RowContextMenuEvent` to the imports of `events.test.ts`.

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/core/src/grid/events.test.ts`. Expected FAIL: `RowContextMenuEvent` not exported.

- [ ] **Step 3: Add the event payloads + warning variants.** In `packages/core/src/grid/events.ts`:

Add the anchor + three context-menu event types after `GroupExpansionChangeEvent` (do **not** touch `SelectionChangeEvent.source` — its extension to `'patch' | 'view-change'` is owned by Phase 12 / T0.3; this phase emits only the existing `'api'`):

```ts
export interface ContextMenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CellContextMenuEvent {
  rowId: string;
  columnId: string;
  anchor: ContextMenuAnchor;
  /** Set by a listener to suppress the default browser context menu. */
  preventDefault: boolean;
}

export interface RowContextMenuEvent {
  rowId: string;
  anchor: ContextMenuAnchor;
  preventDefault: boolean;
}

export interface HeaderContextMenuEvent {
  columnId: string;
  anchor: ContextMenuAnchor;
  preventDefault: boolean;
}
```

Extend `GridWarningEvent` with action variants:

```ts
  | {
      kind: "action-failed";
      actionId: string;
      scope: "row" | "bulk";
      reason: "rejected";
      message: string;
    }
  | {
      kind: "action-confirm-dismissed";
      actionId: string;
      reason: "target-removed";
      message: string;
    };
```

- [ ] **Step 4: Expose the three channels on the api.** In `packages/core/src/grid/grid-api.ts`, add to the `import type { ... } from "./events"` block: `CellContextMenuEvent`, `HeaderContextMenuEvent`, `RowContextMenuEvent`. Add to the `events: { ... }` object (after `diagnostic`):

```ts
    cellContextMenu: Observable<CellContextMenuEvent>;
    rowContextMenu: Observable<RowContextMenuEvent>;
    headerContextMenu: Observable<HeaderContextMenuEvent>;
```

Add internal emit hooks at the bottom of the interface, next to `_notifyRowClick`:

```ts
  /** @internal */ _notifyContextMenu(
    event:
      | { target: "cell"; rowId: string; columnId: string; anchor: ContextMenuAnchor }
      | { target: "row"; rowId: string; anchor: ContextMenuAnchor }
      | { target: "header"; columnId: string; anchor: ContextMenuAnchor },
  ): boolean;
```

Import `ContextMenuAnchor` too.

- [ ] **Step 5: Implement the channels in `create-grid.ts`.** Near the other `createChannel<...>()` declarations (e.g. `selectionChangeChannel` at `:488`), add:

```ts
  const cellContextMenuChannel = createChannel<CellContextMenuEvent>();
  const rowContextMenuChannel = createChannel<RowContextMenuEvent>();
  const headerContextMenuChannel = createChannel<HeaderContextMenuEvent>();
```

In the `events: { ... }` literal (`:1726` area) add `cellContextMenu: cellContextMenuChannel.observable,` and the row/header equivalents. Implement `_notifyContextMenu` in the returned api object (next to `_notifyRowClick`):

```ts
    _notifyContextMenu(event) {
      const payloadBase = { anchor: event.anchor, preventDefault: false };
      if (event.target === "cell") {
        const payload: CellContextMenuEvent = {
          ...payloadBase,
          rowId: event.rowId,
          columnId: event.columnId,
        };
        cellContextMenuChannel.emit(payload);
        return payload.preventDefault;
      }
      if (event.target === "row") {
        const payload: RowContextMenuEvent = { ...payloadBase, rowId: event.rowId };
        rowContextMenuChannel.emit(payload);
        return payload.preventDefault;
      }
      const payload: HeaderContextMenuEvent = { ...payloadBase, columnId: event.columnId };
      headerContextMenuChannel.emit(payload);
      return payload.preventDefault;
    },
```

Listeners mutate `payload.preventDefault = true` synchronously inside `emit` (the channel iterates a snapshot and invokes each listener before `_notifyContextMenu` reads `payload.preventDefault`). Import `CellContextMenuEvent`, `RowContextMenuEvent`, `HeaderContextMenuEvent` into `create-grid.ts`.

- [ ] **Step 6: Export the event types.** In `packages/core/src/index.ts`, add `CellContextMenuEvent`, `ContextMenuAnchor`, `HeaderContextMenuEvent`, `RowContextMenuEvent` to the `export type { ... } from "./grid/events"` block.

- [ ] **Step 7: Run and verify PASS.** Run: `bun run test packages/core/src/grid/events.test.ts` and `bun run typecheck`. Expected PASS.

- [ ] **Step 8: Commit.** `git commit -am "feat(core): add context-menu event channels and action-warning variants"`

---

### Task 9: React async action runner with pending FSM + warning emission

**Files:**
- Create: `packages/react/src/interactions/action-runner.ts`
- Create: `packages/react/src/interactions/action-runner.test.ts`
- Modify: `packages/react/src/index.ts`
- Test: `packages/react/src/interactions/action-runner.test.ts`

- [ ] **Step 1: Write failing runner tests.** Create `packages/react/src/interactions/action-runner.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import type { GridApi, GridWarningEvent, RowAction } from "@hbfs-grid/core";
import { createActionRunner } from "./action-runner";

interface Row {
  id: string;
}

const makeApi = (warn: (e: GridWarningEvent) => void) =>
  ({
    refetch: vi.fn(),
    events: { warning: { subscribe: () => () => {} } },
    _emitWarning: warn,
  }) as unknown as GridApi<Row>;

describe("createActionRunner", () => {
  it("marks an action pending while a promise is in flight and clears it on resolve", async () => {
    let resolve!: () => void;
    const action: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: () => new Promise<void>((r) => (resolve = r)),
    };
    const changes: boolean[] = [];
    const runner = createActionRunner<Row>({
      api: makeApi(() => {}),
      onPendingChange: (id, pending) => {
        if (id === "open") changes.push(pending);
      },
    });
    const done = runner.runRow(action, { id: "a" }, () => {});
    expect(runner.isPending("open")).toBe(true);
    resolve();
    await done;
    expect(runner.isPending("open")).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("is a no-op when the same action is clicked while pending", async () => {
    const onClick = vi.fn(() => new Promise<void>(() => {}));
    const action: RowAction<Row> = { id: "open", label: "Open", scope: "row", onClick };
    const runner = createActionRunner<Row>({ api: makeApi(() => {}), onPendingChange: () => {} });
    void runner.runRow(action, { id: "a" }, () => {});
    void runner.runRow(action, { id: "a" }, () => {});
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("clears pending and emits a warning when onClick rejects", async () => {
    const warnings: GridWarningEvent[] = [];
    const action: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: () => Promise.reject(new Error("boom")),
    };
    const runner = createActionRunner<Row>({
      api: makeApi((e) => warnings.push(e)),
      onPendingChange: () => {},
    });
    await runner.runRow(action, { id: "a" }, () => {});
    expect(runner.isPending("open")).toBe(false);
    expect(warnings[0]).toMatchObject({ kind: "action-failed", actionId: "open", scope: "row" });
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/interactions/action-runner.test.ts`. Expected FAIL: module missing. (Note: this test relies on an internal `_emitWarning` hook — Step 3 documents the real warning path; the test stubs it.)

- [ ] **Step 3: Implement the runner.** Create `packages/react/src/interactions/action-runner.ts`:

```ts
import type {
  ActionContext,
  BulkAction,
  GridApi,
  GridWarningEvent,
  RowAction,
  Selection,
} from "@hbfs-grid/core";

interface WarningEmitter {
  _emitWarning?: (event: GridWarningEvent) => void;
}

export interface ActionRunner<TRow> {
  runRow(action: RowAction<TRow>, row: TRow, closeMenu: () => void): Promise<void>;
  runBulk(action: BulkAction<TRow>, selection: Selection<TRow>, closeMenu: () => void): Promise<void>;
  isPending(actionId: string): boolean;
}

export interface ActionRunnerOptions<TRow> {
  api: GridApi<TRow>;
  onPendingChange: (actionId: string, pending: boolean) => void;
}

export const createActionRunner = <TRow>(
  options: ActionRunnerOptions<TRow>,
): ActionRunner<TRow> => {
  const pending = new Set<string>();
  const emitWarning = (event: GridWarningEvent): void => {
    (options.api as unknown as WarningEmitter)._emitWarning?.(event);
  };

  const buildContext = (closeMenu: () => void): ActionContext<TRow> => ({
    gridApi: options.api,
    refresh: () => options.api.refetch(),
    closeMenu,
  });

  const run = async (
    action: { id: string; scope: "row" | "bulk" },
    invoke: (ctx: ActionContext<TRow>) => void | Promise<void>,
    closeMenu: () => void,
  ): Promise<void> => {
    if (pending.has(action.id)) return;
    pending.add(action.id);
    options.onPendingChange(action.id, true);
    try {
      await invoke(buildContext(closeMenu));
    } catch {
      emitWarning({
        kind: "action-failed",
        actionId: action.id,
        scope: action.scope,
        reason: "rejected",
        message: `Action "${action.id}" failed.`,
      });
    } finally {
      pending.delete(action.id);
      options.onPendingChange(action.id, false);
    }
  };

  return {
    runRow(action, row, closeMenu) {
      return run(action, (ctx) => action.onClick(row, ctx), closeMenu);
    },
    runBulk(action, selection, closeMenu) {
      return run(action, (ctx) => action.onClick(selection, ctx), closeMenu);
    },
    isPending(actionId) {
      return pending.has(actionId);
    },
  };
};
```

- [ ] **Step 4: Add the internal `_emitWarning` hook to core.** The runner needs a way to push a React-side warning onto `events.warning`. Add to `GridApi<TRow>` in `packages/core/src/grid/grid-api.ts` (internal section): `/** @internal */ _emitWarning(event: GridWarningEvent): void;` and implement in `create-grid.ts` next to `_notifyRowClick`:

```ts
    _emitWarning(event) {
      warningChannel.emit(event);
    },
```

(`warningChannel` already exists — confirm with `grep -n "warningChannel" packages/core/src/grid/create-grid.ts`; if the variable is named differently, use that name.)

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/react/src/interactions/action-runner.test.ts` and `bun run typecheck`. Expected PASS.

- [ ] **Step 6: Export the runner.** In `packages/react/src/index.ts`, add `export { createActionRunner } from "./interactions/action-runner";` and `export type { ActionRunner, ActionRunnerOptions } from "./interactions/action-runner";`.

- [ ] **Step 7: Commit.** `git commit -am "feat(react): add async action runner with pending FSM and warning emission"`

---

### Task 10: Neutral actions column renderer (inline-vs-kebab) in `@hbfs-grid/react`

**Files:**
- Create: `packages/react/src/components/actions-cell.tsx`
- Create: `packages/react/src/components/actions-cell.test.tsx`
- Modify: `packages/react/src/components/row-pool.tsx` (route `actions` columns)
- Modify: `packages/react/src/components/cell.tsx` (route `actions` columns)
- Modify: `packages/react/src/types/hbfs-grid-props.ts` (`actionsDisplayMax`)
- Modify: `packages/react/src/index.ts`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/actions-cell.test.tsx`

- [ ] **Step 1: Write failing actions-cell tests.** Create `packages/react/src/components/actions-cell.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, RowAction } from "@hbfs-grid/core";
import { ActionsCell } from "./actions-cell";

interface Row {
  id: string;
}

const api = { refetch: vi.fn() } as unknown as GridApi<Row>;
const action = (id: string, over: Partial<RowAction<Row>> = {}): RowAction<Row> => ({
  id,
  label: id,
  scope: "row",
  onClick: vi.fn(),
  ...over,
});

afterEach(() => cleanup());

describe("ActionsCell", () => {
  it("renders inline buttons up to the display max", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one"), action("two")]}
        displayMax={3}
      />,
    );
    expect(screen.getByRole("button", { name: "one" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "two" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more actions/i })).toBeNull();
  });

  it("collapses to a kebab trigger when actions exceed the display max", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one"), action("two"), action("three")]}
        displayMax={2}
      />,
    );
    expect(screen.getByRole("button", { name: /more actions/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "one" })).toBeNull();
  });

  it("hides actions whose visible predicate returns false", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one", { visible: () => false }), action("two")]}
        displayMax={3}
      />,
    );
    expect(screen.queryByRole("button", { name: "one" })).toBeNull();
    expect(screen.getByRole("button", { name: "two" })).toBeTruthy();
  });

  it("disables an action while its onClick promise is pending and ignores a second click", () => {
    const onClick = vi.fn(() => new Promise<void>(() => {}));
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one", { onClick })]}
        displayMax={3}
      />,
    );
    const button = screen.getByRole("button", { name: "one" });
    button.click();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toBeDisabled();
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/components/actions-cell.test.tsx`. Expected FAIL: module missing.

- [ ] **Step 3: Implement `ActionsCell`.** Create `packages/react/src/components/actions-cell.tsx`:

```tsx
import { useMemo, useReducer, useState } from "react";
import type { ActionContext, GridApi, RowAction } from "@hbfs-grid/core";
import { resolveRowActionState } from "@hbfs-grid/core";
import { createActionRunner } from "../interactions/action-runner";

export interface ActionsCellProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  actions: readonly RowAction<TRow>[];
  displayMax: number;
  /**
   * Optional neutral kebab slot. When omitted, a bare disclosure button is rendered so the
   * headless shell works with zero optional packages.
   */
  renderKebab?: (props: {
    actions: readonly RowAction<TRow>[];
    run: (action: RowAction<TRow>) => void;
    isPending: (actionId: string) => boolean;
  }) => React.ReactNode;
}

export const ActionsCell = <TRow,>({
  api,
  row,
  rowId,
  actions,
  displayMax,
  renderKebab,
}: ActionsCellProps<TRow>) => {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [open, setOpen] = useState(false);
  const runner = useMemo(
    () => createActionRunner<TRow>({ api, onPendingChange: () => bump() }),
    [api],
  );
  const ctx: ActionContext<TRow> = useMemo(
    () => ({ gridApi: api, refresh: () => api.refetch(), closeMenu: () => setOpen(false) }),
    [api],
  );
  const visible = actions.filter((action) => resolveRowActionState(action, row, ctx).visible);
  const run = (action: RowAction<TRow>) => {
    void runner.runRow(action, row, () => setOpen(false));
  };

  const renderButton = (action: RowAction<TRow>) => {
    const { disabled } = resolveRowActionState(action, row, ctx);
    const pending = runner.isPending(action.id);
    return (
      <button
        key={action.id}
        type="button"
        className={`hbfs-grid-action-button${action.tone ? ` hbfs-grid-cell-tone-${action.tone}` : ""}`}
        data-hbfs-grid-action-id={action.id}
        disabled={disabled || pending}
        aria-busy={pending ? "true" : undefined}
        onClick={() => run(action)}
      >
        {action.label}
      </button>
    );
  };

  if (visible.length <= displayMax) {
    return (
      <div className="hbfs-grid-actions-cell" data-hbfs-grid-row-id={rowId}>
        {visible.map(renderButton)}
      </div>
    );
  }

  if (renderKebab) {
    return (
      <div className="hbfs-grid-actions-cell" data-hbfs-grid-row-id={rowId}>
        {renderKebab({ actions: visible, run, isPending: (id) => runner.isPending(id) })}
      </div>
    );
  }

  return (
    <div className="hbfs-grid-actions-cell" data-hbfs-grid-row-id={rowId}>
      <button
        type="button"
        className="hbfs-grid-actions-kebab"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        &#8942;
      </button>
      {open ? (
        <div role="menu" className="hbfs-grid-actions-kebab-menu">
          {visible.map((action) => {
            const { disabled } = resolveRowActionState(action, row, ctx);
            return (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                data-hbfs-grid-action-id={action.id}
                disabled={disabled || runner.isPending(action.id)}
                aria-busy={runner.isPending(action.id) ? "true" : undefined}
                onClick={() => run(action)}
              >
                {action.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/react/src/components/actions-cell.test.tsx`. Expected PASS.

- [ ] **Step 5: Add `actionsDisplayMax` to props.** In `packages/react/src/types/hbfs-grid-props.ts`, add to `HBFSGridSlots<_TRow>`:

```ts
  actionsDisplayMax?: number;
```

- [ ] **Step 6: Route `actions` columns to `ActionsCell` in `cell.tsx`.** In `packages/react/src/components/cell.tsx`, after computing `subtype`/`Registered` and before the `DefaultTextCell` fallback, special-case the schema actions column. Add near the top of `Cell` a helper to read the actions array:

```tsx
import type { ActionsColumnDef, RowAction } from "@hbfs-grid/core";

const actionsOf = <TRow,>(column: NormalizedColumn<TRow>): readonly RowAction<TRow>[] | undefined => {
  if (column.kind === "schema" && column.column.type === "actions") {
    return (column.column as ActionsColumnDef<TRow>).actions;
  }
  return undefined;
};
```

Add the `CellProps` two new optional fields `actionsDisplayMax?: number;` (default applied by the caller). Before the `DefaultTextCell` return, insert:

```tsx
  const rowActions = actionsOf(column);
  if (rowActions) {
    const currentRow = api.getRow(rowId) ?? row;
    return (
      <div
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={className}
        data-hbfs-grid-column-id={column.id}
        data-hbfs-grid-column-type={columnTypeOf(column)}
        {...interactionAttrs}
      >
        <ActionsCell
          api={api}
          row={currentRow}
          rowId={rowId}
          actions={rowActions}
          displayMax={actionsDisplayMax ?? DEFAULT_ACTIONS_DISPLAY_MAX}
        />
      </div>
    );
  }
```

Add `import { ActionsCell } from "./actions-cell";` and `const DEFAULT_ACTIONS_DISPLAY_MAX = 2;` at module scope. Thread `actionsDisplayMax` through `CellProps` and into the `Cell` destructure.

- [ ] **Step 7: Pass `actionsDisplayMax` from `row-pool.tsx`.** In `packages/react/src/components/row-pool.tsx`, add `actionsDisplayMax?: number | undefined;` to `RowPoolProps` and `VirtualRowProps`, thread it from `GridView`'s `slots.actionsDisplayMax` through `Viewport` → `RowPool` → `VirtualRow` → each `<Cell ... actionsDisplayMax={actionsDisplayMax} />`. (`Viewport` already forwards `detailRow*` props the same way — mirror that wiring; see `viewport.tsx`.)

- [ ] **Step 8: Add styles.** Append to `packages/react/src/styles.css`:

```css
.hbfs-grid-actions-cell {
  display: flex;
  align-items: center;
  gap: var(--hbfs-grid-actions-gap, 4px);
  inline-size: 100%;
  block-size: 100%;
}
.hbfs-grid-actions-kebab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hbfs-grid-actions-kebab-menu {
  position: absolute;
  z-index: 1;
}
```

- [ ] **Step 9: Export and run.** In `packages/react/src/index.ts`, add `export { ActionsCell } from "./components/actions-cell";` and `export type { ActionsCellProps } from "./components/actions-cell";`. Run: `bun run test packages/react/src/components/actions-cell.test.tsx packages/react/src/components/cell.test.tsx packages/react/src/components/row-pool.test.tsx` and `bun run typecheck`. Expected PASS.

- [ ] **Step 10: Commit.** `git commit -am "feat(react): render actions column with inline-vs-kebab layout and async affordances"`

---

### Task 11: Context-menu event payload builders + right-click selects unselected row

**Files:**
- Create: `packages/react/src/interactions/context-menu-events.ts`
- Create: `packages/react/src/interactions/context-menu-events.test.ts`
- Modify: `packages/react/src/components/cell.tsx` (cell + row onContextMenu)
- Modify: `packages/react/src/components/header-cell.tsx` (header onContextMenu)
- Modify: `packages/react/src/index.ts`
- Test: `packages/react/src/interactions/context-menu-events.test.ts`

- [ ] **Step 1: Write failing payload-builder tests.** Create `packages/react/src/interactions/context-menu-events.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import type { GridApi, Selection } from "@hbfs-grid/core";
import { handleRowContextMenu } from "./context-menu-events";

interface Row {
  id: string;
}

const makeApi = (selection: Selection<Row>, notify: ReturnType<typeof vi.fn>) =>
  ({
    getSnapshot: () => ({ selection }),
    setSelection: vi.fn(),
    _notifyContextMenu: notify,
  }) as unknown as GridApi<Row>;

const rect = { x: 5, y: 7, width: 10, height: 12 };
const event = (preventDefault: () => void) =>
  ({
    clientX: 5,
    clientY: 7,
    currentTarget: { getBoundingClientRect: () => rect },
    preventDefault,
  }) as unknown as React.MouseEvent<HTMLElement>;

describe("handleRowContextMenu", () => {
  it("selects an unselected row before emitting and calls preventDefault when a listener handled it", () => {
    const notify = vi.fn(() => true);
    const api = makeApi({ kind: "explicit", rowIds: new Set() }, notify);
    const preventDefault = vi.fn();
    handleRowContextMenu(api, "a", event(preventDefault));
    expect(api.setSelection).toHaveBeenCalledWith({
      kind: "explicit",
      rowIds: new Set(["a"]),
      rowAnchorId: "a",
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ target: "row", rowId: "a", anchor: expect.objectContaining({ x: 5 }) }),
    );
    expect(preventDefault).toHaveBeenCalled();
  });

  it("does not re-select a row already in an explicit selection", () => {
    const notify = vi.fn(() => false);
    const api = makeApi({ kind: "explicit", rowIds: new Set(["a"]) }, notify);
    handleRowContextMenu(api, "a", event(() => {}));
    expect(api.setSelection).not.toHaveBeenCalled();
  });

  it("does not demote an all-matching selection that already includes the row", () => {
    const notify = vi.fn(() => false);
    const api = makeApi({ kind: "all-matching", scope: {}, excludedRowIds: new Set() }, notify);
    handleRowContextMenu(api, "a", event(() => {}));
    expect(api.setSelection).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/interactions/context-menu-events.test.ts`. Expected FAIL: module missing.

- [ ] **Step 3: Implement the handlers.** Create `packages/react/src/interactions/context-menu-events.ts`:

```ts
import type { GridApi } from "@hbfs-grid/core";
import { isRowSelected } from "@hbfs-grid/core";
import type { MouseEvent } from "react";

const anchorOf = (event: MouseEvent<HTMLElement>) => {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX, y: event.clientY, width: rect.width, height: rect.height };
};

export const handleRowContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const selection = api.getSnapshot().selection;
  // Right-click on a genuinely unselected row selects it; an all-matching row that already
  // includes this id is left untouched so the bulk scope is not demoted.
  if (!isRowSelected(selection, rowId)) {
    api.setSelection({ kind: "explicit", rowIds: new Set([rowId]), rowAnchorId: rowId });
  }
  const handled = api._notifyContextMenu({ target: "row", rowId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};

export const handleCellContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const selection = api.getSnapshot().selection;
  if (!isRowSelected(selection, rowId)) {
    api.setSelection({ kind: "explicit", rowIds: new Set([rowId]), rowAnchorId: rowId });
  }
  const handled = api._notifyContextMenu({ target: "cell", rowId, columnId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};

export const handleHeaderContextMenu = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const handled = api._notifyContextMenu({ target: "header", columnId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/react/src/interactions/context-menu-events.test.ts`. Expected PASS.

- [ ] **Step 5: Wire the cell/row context-menu handlers.** In `packages/react/src/components/cell.tsx`, import `{ handleCellContextMenu }` and add to `interactionAttrs`: `onContextMenu: (event: MouseEvent<HTMLDivElement>) => handleCellContextMenu(api, rowId, column.id, event),`. In `packages/react/src/components/row-pool.tsx`, on the `VirtualRow` outer `<div role="row">` add `onContextMenu={(event) => handleRowContextMenu(api, rowId, event)}` (import the handler). The cell handler runs on the inner target; since the cell stops at its own box, attach the row handler only when the event target is the row itself — guard inside `handleRowContextMenu` is unnecessary because the cell's `onContextMenu` does not call `preventDefault` unless a listener handled it, and the row handler will still fire on bubbling; to avoid double emission, attach the row handler on the row and the cell handler on the cell, and the cell handler calls `event.stopPropagation()` after emitting so only the cell event fires for a cell target. Add `event.stopPropagation();` at the end of `handleCellContextMenu`'s body (after the `preventDefault` block) — but only when a cell column is present. Keep this simple: the cell handler always stops propagation.

  Update `handleCellContextMenu` to `event.stopPropagation();` as its last statement.

- [ ] **Step 6: Wire the header context-menu handler.** In `packages/react/src/components/header-cell.tsx`, add `onContextMenu` on the header cell root that calls `handleHeaderContextMenu(api, column.id, event)`. (Read `header-cell.tsx` first to find the api + column in scope; if `api` is not directly available, thread it from `header.tsx` which already owns `api`.)

- [ ] **Step 7: Export the handlers.** In `packages/react/src/index.ts`, add `export { handleCellContextMenu, handleHeaderContextMenu, handleRowContextMenu } from "./interactions/context-menu-events";`.

- [ ] **Step 8: Run and verify PASS.** Run: `bun run test packages/react/src/components/cell.test.tsx packages/react/src/components/header-cell.test.tsx packages/react/src/components/row-pool.test.tsx` and `bun run typecheck`. Expected PASS.

- [ ] **Step 9: Commit.** `git commit -am "feat(react): emit cell/row/header context-menu events with right-click selection"`

---

### Task 12: `useContextMenuState` and `useConfirmDialogState` hooks

**Files:**
- Create: `packages/react/src/hooks/use-context-menu-state.ts`
- Create: `packages/react/src/hooks/use-context-menu-state.test.tsx`
- Create: `packages/react/src/hooks/use-confirm-dialog-state.ts`
- Create: `packages/react/src/hooks/use-confirm-dialog-state.test.tsx`
- Modify: `packages/react/src/index.ts`
- Test: both `.test.tsx`

- [ ] **Step 1: Write failing `useContextMenuState` tests.** Create `packages/react/src/hooks/use-context-menu-state.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GridApi, RowContextMenuEvent } from "@hbfs-grid/core";
import { useContextMenuState } from "./use-context-menu-state";

interface Row {
  id: string;
}

const makeApi = () => {
  let cellListener: ((e: never) => void) | undefined;
  let rowListener: ((e: RowContextMenuEvent) => void) | undefined;
  let headerListener: ((e: never) => void) | undefined;
  const api = {
    events: {
      cellContextMenu: { subscribe: (l: (e: never) => void) => ((cellListener = l), () => {}) },
      rowContextMenu: {
        subscribe: (l: (e: RowContextMenuEvent) => void) => ((rowListener = l), () => {}),
      },
      headerContextMenu: { subscribe: (l: (e: never) => void) => ((headerListener = l), () => {}) },
    },
  } as unknown as GridApi<Row>;
  return { api, emitRow: (e: RowContextMenuEvent) => rowListener?.(e) };
};

describe("useContextMenuState", () => {
  it("opens with the row payload when a row context-menu event fires and closes on demand", () => {
    const { api, emitRow } = makeApi();
    const { result } = renderHook(() => useContextMenuState(api));
    expect(result.current.menu).toBeUndefined();
    act(() => emitRow({ rowId: "a", anchor: { x: 1, y: 2, width: 3, height: 4 }, preventDefault: false }));
    expect(result.current.menu).toMatchObject({ target: "row", rowId: "a" });
    act(() => result.current.close());
    expect(result.current.menu).toBeUndefined();
  });

  it("sets preventDefault on the event so the browser menu is suppressed", () => {
    const { api, emitRow } = makeApi();
    renderHook(() => useContextMenuState(api));
    const event: RowContextMenuEvent = {
      rowId: "a",
      anchor: { x: 1, y: 2, width: 3, height: 4 },
      preventDefault: false,
    };
    act(() => emitRow(event));
    expect(event.preventDefault).toBe(true);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/hooks/use-context-menu-state.test.tsx`. Expected FAIL: module missing.

- [ ] **Step 3: Implement `useContextMenuState`.** Create `packages/react/src/hooks/use-context-menu-state.ts`:

```ts
import { useEffect, useState } from "react";
import type {
  CellContextMenuEvent,
  ContextMenuAnchor,
  GridApi,
  HeaderContextMenuEvent,
  RowContextMenuEvent,
} from "@hbfs-grid/core";

export type OpenContextMenu =
  | { target: "cell"; rowId: string; columnId: string; anchor: ContextMenuAnchor }
  | { target: "row"; rowId: string; anchor: ContextMenuAnchor }
  | { target: "header"; columnId: string; anchor: ContextMenuAnchor };

export interface ContextMenuState {
  menu: OpenContextMenu | undefined;
  close: () => void;
}

export const useContextMenuState = <TRow>(api: GridApi<TRow>): ContextMenuState => {
  const [menu, setMenu] = useState<OpenContextMenu | undefined>(undefined);

  useEffect(() => {
    const onCell = (event: CellContextMenuEvent) => {
      event.preventDefault = true;
      setMenu({ target: "cell", rowId: event.rowId, columnId: event.columnId, anchor: event.anchor });
    };
    const onRow = (event: RowContextMenuEvent) => {
      event.preventDefault = true;
      setMenu({ target: "row", rowId: event.rowId, anchor: event.anchor });
    };
    const onHeader = (event: HeaderContextMenuEvent) => {
      event.preventDefault = true;
      setMenu({ target: "header", columnId: event.columnId, anchor: event.anchor });
    };
    const unsubs = [
      api.events.cellContextMenu.subscribe(onCell),
      api.events.rowContextMenu.subscribe(onRow),
      api.events.headerContextMenu.subscribe(onHeader),
    ];
    return () => unsubs.forEach((u) => u());
  }, [api]);

  return { menu, close: () => setMenu(undefined) };
};
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/react/src/hooks/use-context-menu-state.test.tsx`. Expected PASS.

- [ ] **Step 5: Write failing `useConfirmDialogState` tests.** Create `packages/react/src/hooks/use-confirm-dialog-state.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useConfirmDialogState } from "./use-confirm-dialog-state";

describe("useConfirmDialogState", () => {
  it("resolves true when confirmed and exposes the request payload", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    expect(result.current.pending?.actionId).toBe("delete");
    act(() => result.current.resolve(true));
    await expect(promise).resolves.toBe(true);
    expect(result.current.pending).toBeUndefined();
  });

  it("resolves false when cancelled", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    act(() => result.current.resolve(false));
    await expect(promise).resolves.toBe(false);
  });

  it("auto-dismisses with false when dismiss is called (target removed)", async () => {
    const { result } = renderHook(() => useConfirmDialogState());
    let promise!: Promise<boolean>;
    act(() => {
      promise = result.current.request({ actionId: "delete", label: "Delete" });
    });
    act(() => result.current.dismiss());
    await expect(promise).resolves.toBe(false);
    expect(result.current.pending).toBeUndefined();
  });
});
```

- [ ] **Step 6: Run and verify FAIL.** Run: `bun run test packages/react/src/hooks/use-confirm-dialog-state.test.tsx`. Expected FAIL: module missing.

- [ ] **Step 7: Implement `useConfirmDialogState`.** Create `packages/react/src/hooks/use-confirm-dialog-state.ts`:

```ts
import { useCallback, useRef, useState } from "react";

export interface ConfirmRequest {
  actionId: string;
  label: string;
  tone?: "danger" | "success" | "warning" | "info" | "neutral";
}

export interface ConfirmDialogState {
  pending: ConfirmRequest | undefined;
  request: (req: ConfirmRequest) => Promise<boolean>;
  resolve: (confirmed: boolean) => void;
  /** Force-close (e.g. the target row was deleted) — resolves the open request as `false`. */
  dismiss: () => void;
}

export const useConfirmDialogState = (): ConfirmDialogState => {
  const [pending, setPending] = useState<ConfirmRequest | undefined>(undefined);
  const resolverRef = useRef<((confirmed: boolean) => void) | undefined>(undefined);

  const settle = useCallback((confirmed: boolean) => {
    const resolver = resolverRef.current;
    resolverRef.current = undefined;
    setPending(undefined);
    resolver?.(confirmed);
  }, []);

  const request = useCallback((req: ConfirmRequest) => {
    // Dismiss any prior open request as cancelled before opening a new one.
    resolverRef.current?.(false);
    setPending(req);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  return {
    pending,
    request,
    resolve: settle,
    dismiss: () => settle(false),
  };
};
```

- [ ] **Step 8: Run and verify PASS.** Run: `bun run test packages/react/src/hooks/use-confirm-dialog-state.test.tsx`. Expected PASS.

- [ ] **Step 9: Export the hooks.** In `packages/react/src/index.ts` add:

```ts
export { useContextMenuState } from "./hooks/use-context-menu-state";
export { useConfirmDialogState } from "./hooks/use-confirm-dialog-state";
export type { ContextMenuState, OpenContextMenu } from "./hooks/use-context-menu-state";
export type { ConfirmDialogState, ConfirmRequest } from "./hooks/use-confirm-dialog-state";
```

- [ ] **Step 10: Commit.** `git commit -am "feat(react): add useContextMenuState and useConfirmDialogState hooks"`

---

### Task 13: Selection-aware `GridToolbarContext` + `HBFSGridToolbar` bulk actions

**Files:**
- Modify: `packages/react/src/types/hbfs-grid-props.ts` (`GridToolbarContext`)
- Modify: `packages/react/src/components/grid-toolbar.tsx`
- Modify: `packages/react/src/components/grid-toolbar.test.tsx`
- Test: `packages/react/src/components/grid-toolbar.test.tsx`

- [ ] **Step 1: Write failing selection-context tests.** Add to `packages/react/src/components/grid-toolbar.test.tsx`. Extend `makeSnapshot` to take a selection + total/precision, then:

```tsx
it("exposes a precision-aware selection count and a clear handler in the toolbar context", () => {
  const setSelection = vi.fn(() => ({ ok: true, value: undefined }));
  const snapshot = makeSnapshot(false);
  snapshot.selection = { kind: "explicit", rowIds: new Set(["a", "b"]) };
  snapshot.totalCount = 100;
  const api = {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    getCapabilities: () => ({ totalCount: "exact" }),
    setSelection,
    refetch: vi.fn(),
    clearAllColumnFilters: () => ({ ok: true, value: undefined }),
  } as unknown as GridApi<Row>;

  render(
    <HBFSGridToolbar
      api={api}
      renderEnd={(context) => (
        <>
          <span>Count {context.selection.count}</span>
          <button type="button" onClick={() => context.selection.clear()}>
            Clear selection
          </button>
        </>
      )}
    />,
  );

  expect(screen.getByText("Count 2")).toBeTruthy();
  screen.getByRole("button", { name: "Clear selection" }).click();
  expect(setSelection).toHaveBeenCalledWith({ kind: "explicit", rowIds: new Set() });
});

it("runs a bulk action with the current selection and an ActionContext", () => {
  const onClick = vi.fn();
  const snapshot = makeSnapshot(false);
  snapshot.selection = { kind: "explicit", rowIds: new Set(["a"]) };
  const api = {
    subscribe: () => () => undefined,
    getSnapshot: () => snapshot,
    getCapabilities: () => ({ totalCount: "exact" }),
    setSelection: vi.fn(),
    refetch: vi.fn(),
    clearAllColumnFilters: () => ({ ok: true, value: undefined }),
  } as unknown as GridApi<Row>;

  render(
    <HBFSGridToolbar
      api={api}
      bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick }]}
      renderEnd={(context) => (
        <button type="button" onClick={() => context.runBulkAction(context.bulkActions[0]!)}>
          {context.bulkActions[0]!.label}
        </button>
      )}
    />,
  );

  screen.getByRole("button", { name: "Write off" }).click();
  expect(onClick).toHaveBeenCalledWith(
    snapshot.selection,
    expect.objectContaining({ gridApi: api, closeMenu: expect.any(Function) }),
  );
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/components/grid-toolbar.test.tsx`. Expected FAIL: `selection` / `bulkActions` / `runBulkAction` not on context; `bulkActions` prop unknown.

- [ ] **Step 3: Extend `GridToolbarContext`.** In `packages/react/src/types/hbfs-grid-props.ts`, import `ActionContext`, `BulkAction`, `Selection`, `TotalCountPrecision` from `@hbfs-grid/core`, then extend:

```ts
export interface GridToolbarSelectionContext<TRow> {
  selection: Selection<TRow>;
  count: number | undefined;
  precision: TotalCountPrecision;
  isAllMatching: boolean;
  /** Reserved for the deferred aggregates-over-selection feature (ADR-0007). Always undefined in v1. */
  selectedAggregates?: undefined;
  clear: () => void;
}

export interface GridToolbarContext<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  messages: MessageReader;
  columnFilters: GridSnapshot<TRow>["columnFilters"];
  clearAllColumnFilters: () => AdapterResult<void>;
  selection: GridToolbarSelectionContext<TRow>;
  bulkActions: readonly BulkAction<TRow>[];
  runBulkAction: (action: BulkAction<TRow>, closeMenu?: () => void) => void;
  resolveBulkAction: (action: BulkAction<TRow>) => { visible: boolean; disabled: boolean };
}
```

- [ ] **Step 4: Implement in `HBFSGridToolbar`.** Rewrite `packages/react/src/components/grid-toolbar.tsx`:

```tsx
import type { ReactNode } from "react";
import { useMemo, useReducer } from "react";
import type { BulkAction, GridApi } from "@hbfs-grid/core";
import { getSelectedRowCount, resolveBulkActionState } from "@hbfs-grid/core";
import { createActionRunner } from "../interactions/action-runner";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import type {
  GridToolbarContext,
  GridToolbarSelectionContext,
  MessageReader,
} from "../types/hbfs-grid-props";

export interface HBFSGridToolbarProps<TRow> {
  api: GridApi<TRow>;
  bulkActions?: readonly BulkAction<TRow>[];
  renderStart?: (context: GridToolbarContext<TRow>) => ReactNode;
  renderEnd?: (context: GridToolbarContext<TRow>) => ReactNode;
}

export const HBFSGridToolbar = <TRow,>({
  api,
  bulkActions = [],
  renderStart,
  renderEnd,
}: HBFSGridToolbarProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const runner = useMemo(
    () => createActionRunner<TRow>({ api, onPendingChange: () => bump() }),
    [api],
  );
  const messages: MessageReader = (key, fallback) => snapshot.messages?.[key] ?? fallback;
  const precision = api.getCapabilities().totalCount;
  const { count } = getSelectedRowCount(snapshot.selection, snapshot.totalCount, precision);
  const ctxRow = { gridApi: api, refresh: () => api.refetch(), closeMenu: () => {} };

  const selection: GridToolbarSelectionContext<TRow> = {
    selection: snapshot.selection,
    count,
    precision: snapshot.selection.kind === "explicit" ? "exact" : precision,
    isAllMatching: snapshot.selection.kind === "all-matching",
    clear: () => api.setSelection({ kind: "explicit", rowIds: new Set() }),
  };

  const context: GridToolbarContext<TRow> = {
    api,
    snapshot,
    messages,
    columnFilters: snapshot.columnFilters,
    clearAllColumnFilters: () => api.clearAllColumnFilters(),
    selection,
    bulkActions,
    runBulkAction: (action, closeMenu) => {
      void runner.runBulk(action, api.getSnapshot().selection, closeMenu ?? (() => {}));
    },
    resolveBulkAction: (action) =>
      resolveBulkActionState(action, snapshot.selection, ctxRow),
  };

  return (
    <div
      className="hbfs-grid-toolbar"
      role="toolbar"
      aria-label={messages("toolbar.label", "Grid toolbar")}
    >
      <div className="hbfs-grid-toolbar-start">{renderStart?.(context)}</div>
      <div className="hbfs-grid-toolbar-end">{renderEnd?.(context)}</div>
    </div>
  );
};
```

- [ ] **Step 5: Run and verify PASS.** Run: `bun run test packages/react/src/components/grid-toolbar.test.tsx` and `bun run typecheck`. Expected PASS. (The existing first toolbar test passes a minimal api without `getCapabilities`/`getSnapshot`-with-`selection` — update its `makeSnapshot` so `selection` is present (it already sets `selection`), and add a `getCapabilities: () => ({ totalCount: "exact" })` stub to that test's `api` mock so the count derivation does not throw.)

- [ ] **Step 6: Export the new type.** In `packages/react/src/index.ts`, add `GridToolbarSelectionContext` to the `export type { ... } from "./types/hbfs-grid-props"` block.

- [ ] **Step 7: Commit.** `git commit -am "feat(react): make HBFSGridToolbar selection-aware with bulk actions and precision count"`

---

### Task 14: Keyboard context-menu parity (`Shift+F10` / ContextMenu key) + bulk announcement

**Files:**
- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/interactions/live-announcements.ts`
- Modify: `packages/react/src/interactions/live-announcements.test.ts`
- Modify: `packages/react/src/components/grid-view.tsx`
- Test: `use-grid-interactions.test.tsx`, `live-announcements.test.ts`

- [ ] **Step 1: Write a failing keyboard context-menu test.** Add to `packages/react/src/interactions/use-grid-interactions.test.tsx`:

```tsx
it("emits a cell context-menu event on Shift+F10 at the focused cell", async () => {
  const user = userEvent.setup();
  const events: { rowId: string; columnId: string }[] = [];
  render(<GridForKeyboard onCellContextMenu={(e) => events.push(e)} />);
  // focus the first cell then trigger the keyboard context menu
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(events).toHaveLength(1);
});
```

(Use the existing test harness in this file — match its `render` setup and how it subscribes to api events; if a harness component does not exist, add a small one that mounts `HBFSGrid` with an api whose `events.cellContextMenu` is subscribed in the test.)

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/interactions/use-grid-interactions.test.tsx`. Expected FAIL: no context-menu keyboard handler.

- [ ] **Step 3: Implement the keyboard handler.** In `packages/react/src/interactions/use-grid-interactions.ts`, inside `onViewportKeyDown`, after the modifier checks and before the arrow-key block, add:

```ts
      if (key === "ContextMenu" || (event.shiftKey && key === "F10")) {
        event.preventDefault();
        const focused = focusedOrFirstLoadedCell(api);
        if (!focused) return;
        const target = event.currentTarget;
        const cellElement = target.querySelector<HTMLElement>(
          `[data-hbfs-grid-column-id="${focused.columnId}"]`,
        );
        const rect = (cellElement ?? target).getBoundingClientRect();
        api._notifyContextMenu({
          target: "cell",
          rowId: focused.rowId,
          columnId: focused.columnId,
          anchor: { x: rect.left, y: rect.bottom, width: rect.width, height: rect.height },
        });
        return;
      }
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/react/src/interactions/use-grid-interactions.test.tsx`. Expected PASS.

- [ ] **Step 5: Add a bulk-action announcement.** Add to `packages/react/src/interactions/live-announcements.test.ts`:

```ts
it("formats a bulk-action announcement with the action label and row count", () => {
  expect(
    formatLiveAnnouncement(
      { kind: "bulkActionRun", label: "Write off", rowCount: 3 },
      { messages: { "grid.bulkActionRun": "{label} applied to {rowCount} rows" } },
    ),
  ).toBe("Write off applied to 3 rows");
});
```

In `live-announcements.ts`: add `"grid.bulkActionRun"` to `AnnouncementKey`; add `| { kind: "bulkActionRun"; label: string; rowCount: number }` to `LiveAnnouncement`; add a case in `formatLiveAnnouncement`:

```ts
    case "bulkActionRun":
      return interpolate(
        message(input.messages, "grid.bulkActionRun", "{label} applied to {rowCount} rows"),
        { label: announcement.label, rowCount: announcement.rowCount },
      );
```

(The React-local `getSelectedRowCount` in this file stays; it is the non-precision variant the existing announcer uses. Leave it — replacing it is Phase 12's concern.)

- [ ] **Step 6: Wire bulk announcement into the toolbar runner.** In `packages/react/src/components/grid-toolbar.tsx`, accept an optional `onAnnounce?: (message: string) => void` prop and, after `runner.runBulk` settles, call `onAnnounce` with `formatLiveAnnouncement({ kind: "bulkActionRun", label: action.label, rowCount: count ?? 0 }, { messages: snapshot.messages })`. Thread `onAnnounce` from `GridView` (it owns `setLiveMessage`). In `grid-view.tsx`, where the toolbar is mounted by consumers, this is consumer-wired; for the default path, pass `onAnnounce={setLiveMessage}` when `HBFSGridToolbar` is rendered. (Since `HBFSGridToolbar` is consumer-mounted, expose `onAnnounce` as a prop and document it; the example wires it.)

- [ ] **Step 7: Run and verify PASS.** Run: `bun run test packages/react/src/interactions/live-announcements.test.ts packages/react/src/interactions/use-grid-interactions.test.tsx` and `bun run typecheck`. Expected PASS.

- [ ] **Step 8: Commit.** `git commit -am "feat(react): add keyboard context-menu parity and bulk-action live announcement"`

---

### Task 15: BaseUI context menu + confirm dialog + bulk toolbar

**Files:**
- Create: `packages/base-ui/src/context-menu.tsx`
- Create: `packages/base-ui/src/context-menu.test.tsx`
- Create: `packages/base-ui/src/confirm-dialog.tsx`
- Create: `packages/base-ui/src/confirm-dialog.test.tsx`
- Create: `packages/base-ui/src/bulk-toolbar.tsx`
- Create: `packages/base-ui/src/bulk-toolbar.test.tsx`
- Modify: `packages/base-ui/src/index.ts`
- Test: the three `.test.tsx`

- [ ] **Step 1: Write a failing confirm-dialog test.** Create `packages/base-ui/src/confirm-dialog.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HBFSGridConfirmDialog } from "./confirm-dialog";

afterEach(() => cleanup());

describe("HBFSGridConfirmDialog", () => {
  it("renders the request label and routes confirm/cancel through state", () => {
    const resolve = vi.fn();
    render(
      <HBFSGridConfirmDialog
        state={{
          pending: { actionId: "delete", label: "Delete row" },
          request: vi.fn(),
          resolve,
          dismiss: vi.fn(),
        }}
      />,
    );
    expect(screen.getByText("Delete row")).toBeTruthy();
    screen.getByRole("button", { name: /confirm/i }).click();
    expect(resolve).toHaveBeenCalledWith(true);
    screen.getByRole("button", { name: /cancel/i }).click();
    expect(resolve).toHaveBeenCalledWith(false);
  });

  it("renders nothing when there is no pending request", () => {
    const { container } = render(
      <HBFSGridConfirmDialog
        state={{ pending: undefined, request: vi.fn(), resolve: vi.fn(), dismiss: vi.fn() }}
      />,
    );
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/base-ui/src/confirm-dialog.test.tsx`. Expected FAIL: module missing.

- [ ] **Step 3: Implement `HBFSGridConfirmDialog`.** Create `packages/base-ui/src/confirm-dialog.tsx`:

```tsx
import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ConfirmDialogState } from "@hbfs-grid/react";

export interface HBFSGridConfirmDialogProps {
  state: ConfirmDialogState;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export const HBFSGridConfirmDialog = ({
  state,
  title = "Confirm action",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
}: HBFSGridConfirmDialogProps) => {
  const open = state.pending !== undefined;
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) state.resolve(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop data-hbfs-grid-confirm-backdrop="" />
        <AlertDialog.Popup data-hbfs-grid-confirm-dialog="">
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description>{state.pending?.label}</AlertDialog.Description>
          <div className="hbfs-grid-confirm-actions">
            <button type="button" onClick={() => state.resolve(false)}>
              {cancelLabel}
            </button>
            <button
              type="button"
              className={
                state.pending?.tone ? `hbfs-grid-cell-tone-${state.pending.tone}` : undefined
              }
              onClick={() => state.resolve(true)}
            >
              {confirmLabel}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/base-ui/src/confirm-dialog.test.tsx`. Expected PASS. (If `AlertDialog.Popup` does not render `role="alertdialog"` in happy-dom, assert on `data-hbfs-grid-confirm-dialog` instead — adjust the "renders nothing" test to query `[data-hbfs-grid-confirm-dialog]`.)

- [ ] **Step 5: Write a failing context-menu test.** Create `packages/base-ui/src/context-menu.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, RowAction } from "@hbfs-grid/core";
import type { OpenContextMenu } from "@hbfs-grid/react";
import { HBFSGridContextMenu } from "./context-menu";

interface Row {
  id: string;
}

const api = { refetch: vi.fn(), getRow: () => ({ id: "a" }) } as unknown as GridApi<Row>;
const menu: OpenContextMenu = {
  target: "row",
  rowId: "a",
  anchor: { x: 10, y: 20, width: 0, height: 0 },
};

afterEach(() => cleanup());

describe("HBFSGridContextMenu", () => {
  it("renders one menu item per resolved row action and runs it on click", () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [{ id: "open", label: "Open", scope: "row", onClick }];
    const close = vi.fn();
    render(
      <HBFSGridContextMenu api={api} menu={menu} close={close} resolveRowActions={() => actions} />,
    );
    screen.getByRole("menuitem", { name: "Open" }).click();
    expect(onClick).toHaveBeenCalled();
  });
});
```

- [ ] **Step 6: Run and verify FAIL.** Run: `bun run test packages/base-ui/src/context-menu.test.tsx`. Expected FAIL: module missing.

- [ ] **Step 7: Implement `HBFSGridContextMenu`.** Create `packages/base-ui/src/context-menu.tsx`:

```tsx
import { Menu } from "@base-ui/react/menu";
import type { GridApi, RowAction } from "@hbfs-grid/core";
import { createActionRunner, type OpenContextMenu } from "@hbfs-grid/react";
import { useMemo } from "react";

export interface HBFSGridContextMenuProps<TRow> {
  api: GridApi<TRow>;
  menu: OpenContextMenu;
  close: () => void;
  /** Resolve the row actions to show for the menu target (typically the actions column's actions). */
  resolveRowActions: (rowId: string) => readonly RowAction<TRow>[];
}

export const HBFSGridContextMenu = <TRow,>({
  api,
  menu,
  close,
  resolveRowActions,
}: HBFSGridContextMenuProps<TRow>) => {
  const runner = useMemo(() => createActionRunner<TRow>({ api, onPendingChange: () => {} }), [api]);
  if (menu.target !== "row" && menu.target !== "cell") return null;
  const rowId = menu.rowId;
  const row = api.getRow(rowId);
  if (row === undefined) return null;
  const actions = resolveRowActions(rowId);

  return (
    <Menu.Root open onOpenChange={(next) => !next && close()} modal={false}>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="start"
          anchor={{
            getBoundingClientRect: () =>
              ({
                x: menu.anchor.x,
                y: menu.anchor.y,
                width: menu.anchor.width,
                height: menu.anchor.height,
                top: menu.anchor.y,
                left: menu.anchor.x,
                right: menu.anchor.x + menu.anchor.width,
                bottom: menu.anchor.y + menu.anchor.height,
                toJSON: () => ({}),
              }) as DOMRect,
          }}
        >
          <Menu.Popup data-hbfs-grid-context-menu="">
            {actions.map((action) => (
              <Menu.Item
                key={action.id}
                data-hbfs-grid-action-id={action.id}
                onClick={() => {
                  void runner.runRow(action, row, close);
                }}
              >
                {action.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};
```

- [ ] **Step 8: Run and verify PASS.** Run: `bun run test packages/base-ui/src/context-menu.test.tsx`. Expected PASS. (If `Menu.Positioner`'s `anchor` prop name differs in this `@base-ui/react@1.4.1`, check `packages/base-ui/src/column-menu.tsx`'s working `Menu` usage and the installed types under `node_modules/.bun/@base-ui+react@1.4.1.../@base-ui/react/menu`; record the exact prop in the gaps list if it cannot be confirmed without running.)

- [ ] **Step 9: Write + implement `HBFSGridBulkToolbar`.** Create `packages/base-ui/src/bulk-toolbar.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridToolbarContext } from "@hbfs-grid/react";
import { HBFSGridBulkToolbar } from "./bulk-toolbar";

afterEach(() => cleanup());

const context = {
  selection: { count: 3, precision: "exact", isAllMatching: false, clear: vi.fn() },
  bulkActions: [{ id: "x", label: "Write off", scope: "bulk", onClick: vi.fn() }],
  runBulkAction: vi.fn(),
  resolveBulkAction: () => ({ visible: true, disabled: false }),
  messages: (_k: string, fallback: string) => fallback,
} as unknown as GridToolbarContext<{ id: string }>;

describe("HBFSGridBulkToolbar", () => {
  it("shows the selection count and runs a bulk action", () => {
    render(<HBFSGridBulkToolbar context={context} />);
    expect(screen.getByText(/3 selected/i)).toBeTruthy();
    screen.getByRole("button", { name: "Write off" }).click();
    expect(context.runBulkAction).toHaveBeenCalledWith(context.bulkActions[0]);
  });

  it("renders nothing when nothing is selected", () => {
    const empty = { ...context, selection: { ...context.selection, count: 0 } } as typeof context;
    const { container } = render(<HBFSGridBulkToolbar context={empty} />);
    expect(container.firstChild).toBeNull();
  });
});
```

Implement `packages/base-ui/src/bulk-toolbar.tsx`:

```tsx
import type { GridToolbarContext } from "@hbfs-grid/react";

export interface HBFSGridBulkToolbarProps<TRow> {
  context: GridToolbarContext<TRow>;
}

export const HBFSGridBulkToolbar = <TRow,>({ context }: HBFSGridBulkToolbarProps<TRow>) => {
  const { selection, bulkActions, runBulkAction, resolveBulkAction, messages } = context;
  if (!selection.isAllMatching && (selection.count ?? 0) === 0) return null;

  const countLabel = selection.isAllMatching
    ? messages("hbfs-grid.bulk.allMatching", "All matching rows selected")
    : messages("hbfs-grid.bulk.count", `${selection.count ?? 0} selected`);

  return (
    <div className="hbfs-grid-bulk-toolbar" role="region" aria-label={messages("hbfs-grid.bulk.label", "Bulk actions")}>
      <span className="hbfs-grid-toolbar-selection">{countLabel}</span>
      {bulkActions.map((action) => {
        const { visible, disabled } = resolveBulkAction(action);
        if (!visible) return null;
        return (
          <button
            key={action.id}
            type="button"
            data-hbfs-grid-action-id={action.id}
            className={action.tone ? `hbfs-grid-cell-tone-${action.tone}` : undefined}
            disabled={disabled}
            onClick={() => runBulkAction(action)}
          >
            {action.label}
          </button>
        );
      })}
      <button type="button" className="hbfs-grid-bulk-clear" onClick={() => selection.clear()}>
        {messages("hbfs-grid.bulk.clear", "Clear")}
      </button>
    </div>
  );
};
```

- [ ] **Step 10: Run and verify PASS.** Run: `bun run test packages/base-ui/src/bulk-toolbar.test.tsx`. Expected PASS.

- [ ] **Step 11: Export from base-ui.** In `packages/base-ui/src/index.ts` add:

```ts
export { HBFSGridContextMenu } from "./context-menu";
export { HBFSGridConfirmDialog } from "./confirm-dialog";
export { HBFSGridBulkToolbar } from "./bulk-toolbar";
export type { HBFSGridContextMenuProps } from "./context-menu";
export type { HBFSGridConfirmDialogProps } from "./confirm-dialog";
export type { HBFSGridBulkToolbarProps } from "./bulk-toolbar";
```

- [ ] **Step 12: Run and verify PASS.** Run: `bun run test packages/base-ui` and `bun run typecheck`. Expected PASS.

- [ ] **Step 13: Commit.** `git commit -am "feat(base-ui): add BaseUI context menu, confirm dialog, and bulk toolbar"`

---

### Task 16: `requiresConfirm` integration in the actions cell + target-removed auto-dismiss

**Files:**
- Modify: `packages/react/src/components/actions-cell.tsx`
- Modify: `packages/react/src/components/actions-cell.test.tsx`
- Test: `packages/react/src/components/actions-cell.test.tsx`

- [ ] **Step 1: Write a failing confirm test.** Add to `packages/react/src/components/actions-cell.test.tsx`:

```tsx
it("defers a requiresConfirm action to the confirm callback and only runs on true", async () => {
  const onClick = vi.fn();
  const confirm = vi.fn(() => Promise.resolve(false));
  render(
    <ActionsCell
      api={api}
      row={{ id: "a" }}
      rowId="a"
      actions={[action("delete", { requiresConfirm: true, onClick })]}
      displayMax={3}
      requestConfirm={confirm}
    />,
  );
  screen.getByRole("button", { name: "delete" }).click();
  await Promise.resolve();
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ actionId: "delete", label: "delete" }),
  );
  expect(onClick).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test packages/react/src/components/actions-cell.test.tsx`. Expected FAIL: `requestConfirm` prop unknown; confirm not honored.

- [ ] **Step 3: Add `requestConfirm` to `ActionsCell`.** In `actions-cell.tsx`, add to `ActionsCellProps`:

```ts
  /** When supplied, `requiresConfirm` actions await this before running. Returns user's choice. */
  requestConfirm?: (request: { actionId: string; label: string; tone?: RowAction<TRow>["tone"] }) => Promise<boolean>;
```

Change `run` to gate on confirm:

```ts
  const run = (action: RowAction<TRow>) => {
    const execute = () => {
      void runner.runRow(action, row, () => setOpen(false));
    };
    if (action.requiresConfirm && requestConfirm) {
      void requestConfirm({
        actionId: action.id,
        label: action.label,
        ...(action.tone ? { tone: action.tone } : {}),
      }).then((confirmed) => {
        if (confirmed) execute();
      });
      return;
    }
    execute();
  };
```

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test packages/react/src/components/actions-cell.test.tsx`. Expected PASS.

- [ ] **Step 5: Document the target-removed auto-dismiss contract.** The dialog `dismiss()` (Task 12) resolves the pending request `false`, so an action whose target row is deleted while the dialog is open never runs (`onClick` not fired). The mount that owns `useConfirmDialogState` calls `dismiss()` when its target row leaves `getRenderRow(rowId)`; emit `action-confirm-dismissed` via `api._emitWarning` at that call site (this wiring lives in the example/consumer, Task 17). No further `actions-cell` change is needed here.

- [ ] **Step 6: Commit.** `git commit -am "feat(react): gate requiresConfirm actions behind a confirm callback"`

---

### Task 17: Examples + Playwright/axe coverage

**Files:**
- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-actions.spec.ts`
- Test: `bun run test:browser --grep actions`

- [ ] **Step 1: Wire real actions + bulk toolbar + context menu into the example.** In `apps/examples/src/basic.tsx`:
  - Expand the `actions` column's `actions` to two row actions (`review`, `escalate`) with `tone` and a `requiresConfirm` on `escalate`.
  - Mount `useContextMenuState(api)` and `useConfirmDialogState()` at the example shell, render `<HBFSGridContextMenu api={api} menu={menu} close={close} resolveRowActions={() => actionsForRow} />` when `menu` is set, and `<HBFSGridConfirmDialog state={confirmState} />`.
  - Pass `requestConfirm={confirmState.request}` down via a custom actions renderer or by setting `actionsDisplayMax` and using the default cell with the confirm hook (since `ActionsCell` `requestConfirm` is the integration point, expose it through a thin `customRenderers` or render the actions column directly — simplest: render `<DefaultHBFSGridToolbar>` with `renderEnd={(ctx) => <HBFSGridBulkToolbar context={ctx} />}` and add `bulkActions` to the toolbar).
  - Add `bulkActions={[{ id: "writeOff", label: "Write off", scope: "bulk", onClick: (selection, ctx) => { /* iterate explicit rowIds or use selection.scope.filter for all-matching */ ctx.refresh(); } }]}` to the toolbar.
  - Subscribe to `api.events.rowContextMenu`/`cellContextMenu` through `useContextMenuState` and ensure the menu opens at the anchor.

- [ ] **Step 2: Write the Playwright + axe spec.** Create `apps/examples/tests/hbfs-grid-actions.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("renders row actions and runs a bulk action with no axe violations", async ({ page }) => {
  await page.goto("/");

  const firstRow = page.locator('[data-hbfs-grid-row-id]').first();
  await firstRow.locator("[data-hbfs-grid-action-id]").first().waitFor();

  // Select a row, run a bulk action from the toolbar.
  await firstRow.click();
  await expect(page.getByText(/selected/i)).toBeVisible();
  await page.locator('[data-hbfs-grid-action-id="writeOff"]').first().click();

  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});

test("right-click opens the context menu and selects the row", async ({ page }) => {
  await page.goto("/");
  const firstRow = page.locator('[data-hbfs-grid-row-id]').first();
  await firstRow.click({ button: "right" });
  await expect(page.locator("[data-hbfs-grid-context-menu]")).toBeVisible();
  await expect(firstRow).toHaveAttribute("aria-selected", "true");
});

test("Shift+F10 opens the context menu from the keyboard", async ({ page }) => {
  await page.goto("/");
  const firstRow = page.locator('[data-hbfs-grid-row-id]').first();
  await firstRow.locator('[role="gridcell"]').first().click();
  await page.keyboard.press("Shift+F10");
  await expect(page.locator("[data-hbfs-grid-context-menu]")).toBeVisible();
});
```

(Confirm `@axe-core/playwright` is the import used by `apps/examples/tests/hbfs-grid-a11y.spec.ts` — match its import style and config.)

- [ ] **Step 3: Run and verify FAIL before example wiring is complete.** Run: `bun run test:browser --grep actions`. Expected FAIL before Step 1 wiring lands; PASS after.

- [ ] **Step 4: Run and verify PASS.** Run: `bun run test:browser --grep actions`. Expected PASS.

- [ ] **Step 5: Commit.** `git commit -am "feat(examples): add row actions, bulk toolbar, and context menu demo with playwright+axe coverage"`

---

### Task 18: Docs section + INDEX + Changeset (per-phase DoD)

**Files:**
- Create: `docs/guides/actions-context-menu-bulk-toolbar.md`
- Modify: `docs/plans/INDEX.md`
- Create: `.changeset/phase-eleven-actions.md`
- Modify: `docs/STRUCTURAL-CSS-ALLOWLIST.md` (register new neutral class names if the allowlist enumerates them)

- [ ] **Step 1: Write the docs guide.** Create `docs/guides/actions-context-menu-bulk-toolbar.md` covering: the `ActionsColumnDef` + `RowAction`/`BulkAction` model; `ActionContext` (`gridApi`/`refresh`/`closeMenu`); inline-vs-kebab via `actionsDisplayMax` (default 2); the three context-menu events (`cellContextMenu`/`rowContextMenu`/`headerContextMenu`) with anchor rect + `preventDefault`; right-click-selects-unselected and that an all-matching member is not demoted; `Shift+F10`/ContextMenu key parity; `useContextMenuState`/`useConfirmDialogState`; the selection-aware `HBFSGridToolbar` context (precision-driven `count`); async pending/`aria-busy` + rejected-action `GridWarningEvent`; `requiresConfirm` as the only confirmation layer; the headless path (bare buttons, zero optional packages) vs the `@hbfs-grid/base-ui` `HBFSGridContextMenu`/`HBFSGridConfirmDialog`/`HBFSGridBulkToolbar`. State explicitly: no aggregates-over-selection (ADR-0007) — `selectedAggregates` is reserved-`undefined`.

- [ ] **Step 2: Update the roadmap index.** In `docs/plans/INDEX.md`, set Phase 11's plan-written checkbox (`| 11 | Actions + context menu + bulk toolbar | - [x] | - [ ] |`) and leave implementation unchecked until all verification passes.

- [ ] **Step 3: Register any enumerated structural class names.** If `docs/STRUCTURAL-CSS-ALLOWLIST.md` enumerates the public class names, add `.hbfs-grid-actions-cell`, `.hbfs-grid-actions-kebab`, `.hbfs-grid-actions-kebab-menu`, `.hbfs-grid-bulk-toolbar`, `.hbfs-grid-toolbar-selection`, `.hbfs-grid-action-button` (read the file first to match its format; if it documents only a policy and not a list, add a one-line note).

- [ ] **Step 4: Add the Changeset.** Create `.changeset/phase-eleven-actions.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/base-ui": minor
---

Add row actions with ActionContext, cell/row/header context-menu events, a selection-aware bulk toolbar, and a filter-only AllMatchingScope selection model with precision-aware membership/count helpers. Includes BaseUI context menu, confirm dialog, and bulk toolbar defaults.
```

- [ ] **Step 5: Commit.** `git commit -am "docs(core,react,base-ui): document actions, context menu, and bulk toolbar; add changeset"`

---

## Final Verification

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep actions
```

Expected: all PASS. (If `bun run format` reports diffs, run `bun run format:write` and re-commit.)

## Spec Coverage (§5 Phase 11)

- ActionContext + ctx-aware onClick/visible/disabled → Tasks 6, 7, 9.
- Default-N inline-vs-kebab with override (`actionsDisplayMax`) → Task 10.
- Three context-menu events (anchor rect + target ids + preventDefault) → Tasks 8, 11.
- Right-click unselected selects it; all-matching member not demoted → Task 11.
- Keyboard parity (Shift+F10 / ContextMenu) → Task 14.
- Header context menu reuses Phase 5 column menu → header `onContextMenu` (Task 11) opens the existing `HBFSGridColumnMenu` path; documented in Task 18.
- Async affordances (pending/aria-busy/disabled, second click no-op, rejected → GridWarningEvent) → Tasks 9, 10; edge (a)/(b).
- requiresConfirm + target-removed auto-dismiss → Tasks 12, 16; edge (c).
- Bulk feedback via live-region announcer → Task 14.
- Toolbar selection-kind-agnostic from day one (precision count) → Tasks 3, 13.
- Owned T0.2 (AllMatchingScope + isRowSelected/getSelectedRowCount/buildAllMatchingScope + data-row-only enforcement) → Tasks 1–5.
- Deferred discipline (no aggregates-over-selection; reserved `selectedAggregates?: undefined`) → Task 13.
