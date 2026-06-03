# Phase 12 — Select-all-across-pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Gmail-style select-all-across-pages — a precision-driven banner, all-matching-aware click reducer, and pre-selected rendering of scrolled-in rows — on top of the owned `applyState` partial-patch contract (T0.1) and the selection lifecycle invariant (T0.3).

**Architecture:** Core owns the partial `applyState` overload + derived `ClearableGridStatePatch<TRow>` type, the `onUnknownRef` field-class split, and the selection lifecycle (row-delete prune, view-change auto-clear, all-matching filter-equality validation at every ingress, and the extended `selectionChange.source`). React owns the all-matching-aware selection reducer, render-selected via the consumed core `isRowSelected` helper, and a neutral `SelectionBannerContext` via `useSelectionBanner`. `@hbfs-grid/base-ui` mounts the styled `HBFSGridSelectAllBanner`; `@hbfs-grid/themes` ships banner visuals.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspace, Vitest (+ happy-dom for `*.test.tsx`), React 19, Playwright + `@axe-core/playwright` in `apps/examples`, oxfmt formatting, oxlint.

---

## Required Reading

- `CONTEXT.md` and the glossary additions in `docs/plans/2026-06-02-phases-10-22-design.md` §8.
- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 (T0.1, T0.2, T0.3), §5 Phase 12, §6 sequencing, §9 deferred.
- `docs/adr/0011-state-and-selection-contract.md` (governs this phase).
- `packages/core/src/selection/selection.ts` (selection union + serialize/deserialize).
- `packages/core/src/grid/grid-state.ts` (`GridStateBase`, `PersistedGridState`, `migrateGridState`).
- `packages/core/src/grid/create-grid.ts` (`applyState` `:2013`, `setSelection` `:2178`, `validateApplyState` `:1471`, all-matching gates `:336`/`:1480`/`:2181`, patch/`row-delete` `:1260`, `selectionsEqual` `:273`).
- `packages/core/src/grid/events.ts` (`SelectionChangeEvent` `:61`).
- `packages/core/src/grid/query-key.ts` (`canonicalizeViewQuery` `:260`).
- `packages/react/src/interactions/selection-reducer.ts` and `use-grid-interactions.ts`.
- `packages/react/src/components/grid-view.tsx`, `cell.tsx` (`:66` `isRowSelected`), `grid-toolbar.tsx`.
- `packages/base-ui/src/index.ts`, `packages/base-ui/src/grid-toolbar.tsx`.

## Prerequisites

- **Phase 11 owns T0.2** — assume the following already exist in `@hbfs-grid/core` and are exported from `packages/core/src/index.ts`. Reference them; do not re-implement:
  - `AllMatchingScope<TRow> = { filter?: FilterExpr<TRow> }` (filter-only matched-set descriptor).
  - The all-matching `Selection` variant stores `scope: AllMatchingScope<TRow>` (NOT a range-bearing `Query<TRow>`), keeping `excludedRowIds`.
  - `buildAllMatchingScope(grid)` — produces the scope from the grid's current effective filter.
  - `isRowSelected(selection, rowId): boolean` — membership over data-row ids only.
  - `getSelectedRowCount(selection, totalCount, precision): { count: number | undefined; precision: TotalCountPrecision }` — precision-aware.
  - `api.selectAllMatching(): AdapterResult<void>` — escalates to all-matching using `buildAllMatchingScope`.
- **Phase 11 also makes `GridToolbarContext` selection-kind-agnostic** (the toolbar already exposes `api` + `snapshot`; the selection count reads through `getSelectedRowCount`). Phase 12 consumes this; it does not rebuild the toolbar.
- This means `selectionsEqual` (`create-grid.ts:273`) and `selectionQueriesEqual` (`:267`) have already been migrated by Phase 11 to compare `scope.filter` canonically (no range term). Phase 12 builds on that; the T0.3 ingress validation below reuses the same canonical-filter comparison.

> NOTE FOR THE EXECUTING AGENT — the current tree (pre-Phase-10/11) still stores `query: Query<TRow>` on the all-matching variant and has no `scope`/helpers. If you execute this plan before Phase 11 lands, you must first complete Phase 11's T0.2 migration; otherwise the type references below (`scope`, `AllMatchingScope`, `isRowSelected`, `buildAllMatchingScope`, `selectAllMatching`) will not resolve. This plan is written against the post-T0.2 contract per the design spec.

## File Structure

Core (owned T0.1 + T0.3 + Phase 12 wiring):

- Modify: `packages/core/src/grid/grid-state.ts` — add the derived `ClearableGridStatePatch<TRow>` mapped type.
- Create: `packages/core/src/grid/clearable-state-patch.test.ts` — type-level + runtime patch-default tests.
- Modify: `packages/core/src/grid/grid-api.ts` — `applyState` overload signature; `ApplyStateOptions` type; add `onUnknownRef` option.
- Modify: `packages/core/src/grid/create-grid.ts` — partial-merge clearing rule, `onUnknownRef` split, T0.3 lifecycle (row-delete prune by kind, view-change auto-clear, ingress filter-equality validation), `selectionChange.source` plumbing.
- Modify: `packages/core/src/grid/create-grid.commands.test.ts` — partial-apply clearing + `onUnknownRef` tests.
- Modify: `packages/core/src/grid/create-grid.patches.test.ts` — T0.3 row-delete/reinsert-by-kind + view-change auto-clear tests.
- Modify: `packages/core/src/grid/create-grid.lifecycle.test.ts` — ingress filter-equality at `initialState`/`applyState`.
- Modify: `packages/core/src/grid/events.ts` — extend `SelectionChangeEvent.source`.
- Modify: `packages/core/src/grid/events.test.ts` — source-value coverage.
- Modify: `packages/core/src/index.ts` — export `ClearableGridStatePatch`, `ApplyStateOptions`.

React (Phase 12 feature):

- Modify: `packages/react/src/interactions/selection-reducer.ts` — all-matching-aware demote-on-click rules.
- Modify: `packages/react/src/interactions/selection-reducer.test.ts` — reducer rules.
- Modify: `packages/react/src/interactions/use-grid-interactions.ts` — `Ctrl/Cmd+A` escalate (loaded→all-matching) gated by capability; demote rules on click.
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx` — escalation + demote keyboard/pointer tests.
- Modify: `packages/react/src/components/cell.tsx` — render-selected via consumed `isRowSelected` (covers all-matching).
- Modify: `packages/react/src/components/cell.test.tsx` — all-matching pre-selected render.
- Create: `packages/react/src/selection/use-selection-banner.ts` — neutral `SelectionBannerContext` + precision-driven copy.
- Create: `packages/react/src/selection/use-selection-banner.test.tsx` — banner state + copy.
- Modify: `packages/react/src/index.ts` — export `useSelectionBanner`, `SelectionBannerContext`, `SelectionBannerCopy`.

base-ui + themes:

- Create: `packages/base-ui/src/select-all-banner.tsx` — `HBFSGridSelectAllBanner`.
- Create: `packages/base-ui/src/select-all-banner.test.tsx`.
- Modify: `packages/base-ui/src/index.ts` — export `HBFSGridSelectAllBanner`.
- Modify: `packages/react/src/styles.css` — structural `.hbfs-grid-select-all-banner` rules.
- Modify: `packages/themes/src/*` (the existing theme stylesheet) — banner colors.

DoD:

- Modify: `apps/examples/src/basic.tsx` — wire the banner + a `selectAllAcrossPages` adapter.
- Create: `apps/examples/tests/hbfs-grid-select-all.spec.ts` — Playwright + axe coverage.
- Modify: `docs/plans/INDEX.md` — Phase 12 status.
- Create: `docs/guide/select-all-across-pages.md` (or the established per-phase docs location) — feature docs section.
- Create: `.changeset/phase-twelve-select-all.md` — Changeset.
- Register new message keys in the core catalog (T0.6 `defaultMessages`) — see Task 11.

---

## Implementation Tasks

### Task 1 (OWNS T0.1a): Derived `ClearableGridStatePatch<TRow>` mapped type

**Files:**

- Modify: `packages/core/src/grid/grid-state.ts` (after `PersistedGridState` `:39`)
- Create: `packages/core/src/grid/clearable-state-patch.test.ts`
- Modify: `packages/core/src/index.ts` (`:111-118` grid-state export block)

- [ ] **Step 1: Write failing patch-type test**

Create `packages/core/src/grid/clearable-state-patch.test.ts`:

```ts
import { describe, expect, expectTypeOf, it } from "vitest";
import type { ClearableGridStatePatch, GridState } from "./grid-state";

interface Row {
  id: string;
  amount: number;
}

describe("ClearableGridStatePatch", () => {
  it("omits version (a patch is not persisted state)", () => {
    expectTypeOf<ClearableGridStatePatch<Row>>().not.toHaveProperty("version");
  });

  it("makes every field optional and explicit-undefined-able", () => {
    const clearFilter: ClearableGridStatePatch<Row> = { filter: undefined };
    const clearSort: ClearableGridStatePatch<Row> = { sort: undefined };
    const empty: ClearableGridStatePatch<Row> = {};
    expect(Object.hasOwn(clearFilter, "filter")).toBe(true);
    expect("sort" in clearSort).toBe(true);
    expect(Object.keys(empty)).toEqual([]);
  });

  it("recurses into columns so each sub-key is optional and undefined-able", () => {
    const clearWidths: ClearableGridStatePatch<Row> = { columns: { widths: undefined } };
    const clearOrder: ClearableGridStatePatch<Row> = { columns: { order: undefined } };
    expect(Object.hasOwn(clearWidths.columns!, "widths")).toBe(true);
    expect(Object.hasOwn(clearOrder.columns!, "order")).toBe(true);
  });

  it("stays assignable from a non-version GridState projection", () => {
    expectTypeOf<Omit<GridState<Row>, "version">>().toMatchTypeOf<ClearableGridStatePatch<Row>>();
  });
});
```

- [ ] **Step 2: Run it and confirm FAIL**

Run: `bun run test packages/core/src/grid/clearable-state-patch.test.ts`
Expected: FAIL — `ClearableGridStatePatch` is not exported.

- [ ] **Step 3: Add the derived mapped type to `grid-state.ts`**

Append after `export const migrateGridState` (`grid-state.ts:47`). It derives from `GridState<TRow>` (the V3 alias), strips `version`, and makes every field optional + `| undefined`, recursing one level into `columns`:

```ts
type ClearablePatch<T> = {
  [K in keyof T]?: T[K] | undefined;
};

/**
 * Partial-apply patch shape for `applyState(patch, { partial: true })`.
 *
 * Derived from {@link GridState} (never hand-duplicated, so it cannot drift
 * across state versions): `version` is omitted because a patch is not persisted
 * state, and every field is made optional AND `| undefined`-able so that under
 * `exactOptionalPropertyTypes` a caller can express an explicit clear
 * (`{ filter: undefined }`) distinct from "leave untouched" (key absent).
 * `columns` recurses so individual sub-keys (`order`/`widths`/`hidden`/`pinned`)
 * are each independently clearable.
 */
export type ClearableGridStatePatch<TRow> = ClearablePatch<
  Omit<GridState<TRow>, "version" | "columns">
> & {
  columns?: ClearablePatch<GridState<TRow>["columns"]> | undefined;
};
```

- [ ] **Step 4: Export it from `packages/core/src/index.ts`**

Add `ClearableGridStatePatch` to the `grid-state` type export block (`:111`):

```ts
export type {
  ClearableGridStatePatch,
  GridState,
  GridStateV1,
  GridStateV2,
  GridStateV3,
  PersistedGridState,
} from "./grid/grid-state";
```

- [ ] **Step 5: Run it and confirm PASS**

Run: `bun run test packages/core/src/grid/clearable-state-patch.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(core): derive ClearableGridStatePatch mapped type (T0.1)"`

---

### Task 2 (OWNS T0.1b): `applyState` overload + `ApplyStateOptions`

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (`:112`)
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write a failing overload-shape test**

Add to `packages/core/src/grid/create-grid.commands.test.ts` (inside an existing `describe`, e.g. the column-mutators block, or a new `describe("createGrid applyState overload")`):

```ts
it("accepts a ClearableGridStatePatch in partial mode and a full state otherwise", () => {
  const grid = createGrid({
    adapter: makeAdapter(),
    getRowId: (r) => r.id,
    scheduler: createManualScheduler(),
    enabled: false,
  });
  // Partial: a patch with no version and an explicit-undefined clear typechecks.
  expect(grid.applyState({ filter: undefined }, { partial: true }).ok).toBe(true);
  // Full: a versioned PersistedGridState typechecks.
  const full = grid.getState();
  expect(grid.applyState(full).ok).toBe(true);
  grid.destroy();
});
```

- [ ] **Step 2: Run it and confirm FAIL (type error)**

Run: `bun run typecheck` then `bun run test packages/core -t "applyState overload"`
Expected: FAIL — `{ filter: undefined }` is not assignable to `PersistedGridState<TRow>`.

- [ ] **Step 3: Add the overload + options type to `grid-api.ts`**

Add the import near the other grid-state imports (`grid-api.ts:29`):

```ts
import type { ClearableGridStatePatch, GridState, PersistedGridState } from "./grid-state";
```

Add an options interface above `GridApi` (or near `CreateGridOptions`):

```ts
export interface ApplyStateOptions {
  partial?: boolean;
  /**
   * How to treat column/field references the schema does not recognize.
   * `'error'` (default): hard-reject the whole apply. `'drop'`: drop unknown
   * `sort`/`groupBy`/`aggregations` refs individually, but still reject the
   * whole apply on an unknown `filter`/`columnFilter` ref.
   */
  onUnknownRef?: "error" | "drop";
}
```

Replace the single `applyState` signature (`:112`) with an overload pair:

```ts
  applyState(state: PersistedGridState<TRow>, opts?: { onUnknownRef?: "error" | "drop" }): AdapterResult<void>;
  applyState(
    patch: ClearableGridStatePatch<TRow>,
    opts: ApplyStateOptions & { partial: true },
  ): AdapterResult<void>;
```

- [ ] **Step 4: Export `ApplyStateOptions`**

In `packages/core/src/index.ts` `CreateGridOptions`/`GridApi` export line (`:110`):

```ts
export type { ApplyStateOptions, CreateGridOptions, GridApi } from "./grid/grid-api";
```

- [ ] **Step 5: Adjust the implementation signature in `create-grid.ts`**

The implementation at `create-grid.ts:2013` (`applyState(state, opts)`) currently types `state: PersistedGridState<TRow>`. Widen the implementation signature so it satisfies both overloads (the implementation signature is not part of the public type):

```ts
    applyState(
      state: PersistedGridState<TRow> | ClearableGridStatePatch<TRow>,
      opts?: ApplyStateOptions,
    ): AdapterResult<void> {
```

Import `ClearableGridStatePatch` and `ApplyStateOptions` at `create-grid.ts:48` / `:46`:

```ts
import { migrateGridState, type ClearableGridStatePatch, type GridState, type PersistedGridState } from "./grid-state";
```
and add `ApplyStateOptions` to the `grid-api` type import (`:46`):

```ts
import type { ApplyStateOptions, CreateGridOptions, GridApi } from "./grid-api";
```

Inside the body, the existing `migrateGridState(state)` call only runs in the non-partial branch in Task 3 below; for now keep the body compiling by narrowing — in partial mode the value is a patch (no `version`), so do not call `migrateGridState` on it. Replace the top of the body:

```ts
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const partial = opts?.partial === true;
      // (Task 3 rebuilds the merge below; this step only makes the overload compile.)
      const migratedState = partial
        ? undefined
        : migrateGridState(state as PersistedGridState<TRow>);
      void migratedState;
```

(Task 3 replaces the entire merge body; this step is just to keep `typecheck` green between commits.)

- [ ] **Step 6: Run typecheck + test**

Run: `bun run typecheck` then `bun run test packages/core -t "applyState overload"`
Expected: PASS.

- [ ] **Step 7: Commit**

`git commit -am "feat(core): overload applyState with ClearableGridStatePatch + ApplyStateOptions (T0.1)"`

---

### Task 3 (OWNS T0.1c): Partial-merge single key-presence clearing rule

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (`applyState` body `:2013-2158`)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

The Clearing Table (design §3 T0.1): present-with-`undefined` clears to default —
`filter`→removed; `columnFilters`→`{}`; `sort`→`[]`; `groupBy`→`[]`; `aggregations`→`[]`;
`expandedGroups`→`[]`; `expandedDetail`→`[]`; `selection`→`{ kind:'explicit', rowIds:∅ }`;
`columns` (top-level)→all sub-keys reset; `columns.order`→schema default order; `columns.hidden`→`[]`;
`columns.widths`→`{}`; `columns.pinned`→`{}`. (Per-key width/pinned clearing is deferred — §9.)

- [ ] **Step 1: Write failing clearing tests**

Add to `create-grid.commands.test.ts`:

```ts
describe("createGrid applyState partial clearing rule", () => {
  const setup = () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      enabled: false,
    });
    return { grid, scheduler };
  };

  it("present-with-undefined clears the field; absent key leaves it untouched", () => {
    const { grid } = setup();
    grid.setSort([{ field: "amount", direction: "asc" }]);
    grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } });

    // Clear filter, leave sort untouched (key absent).
    expect(grid.applyState({ filter: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().filter).toBeUndefined();
    expect(grid.getState().sort).toEqual([{ field: "amount", direction: "asc" }]);

    // Clear sort.
    expect(grid.applyState({ sort: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().sort).toEqual([]);
    grid.destroy();
  });

  it("clears columns.widths as a whole record and resets order from the schema default", () => {
    const { grid } = setup();
    grid.setColumnWidth("amount", 200);
    grid.setColumnOrder(["name", "amount"]);

    expect(grid.applyState({ columns: { widths: undefined } }, { partial: true }).ok).toBe(true);
    expect(grid.getState().columns.widths).toEqual({});
    // order untouched (sub-key absent)
    expect(grid.getState().columns.order).toEqual(["name", "amount"]);

    expect(grid.applyState({ columns: { order: undefined } }, { partial: true }).ok).toBe(true);
    expect(grid.getState().columns.order).toEqual(["amount", "name"]);
    grid.destroy();
  });

  it("clears selection to empty explicit when selection is present-with-undefined", () => {
    const { grid } = setup();
    grid.setSelection({ kind: "explicit", rowIds: new Set(["0", "1"]) });
    expect(grid.applyState({ selection: undefined }, { partial: true }).ok).toBe(true);
    const sel = grid.getState().selection;
    expect(sel.kind).toBe("explicit");
    if (sel.kind === "explicit") expect(sel.rowIds).toEqual([]);
    grid.destroy();
  });
});
```

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/core -t "partial clearing rule"`
Expected: FAIL — current partial branch ignores selection (`:2090`), merges widths/pinned, and uses defined-checks for sort/groupBy (so `{ sort: undefined }` is ignored, leaving the old sort).

- [ ] **Step 3: Replace the partial-merge block with the key-presence rule**

Replace the `effectiveState` construction (`create-grid.ts:2018-2041`) and the `selection` resolution (`:2090-2092`) with a single key-presence merge. Build `effectiveState: GridState<TRow>` so the rest of the existing body (validation, processColumnFilters, view-query rebuild, emits) is unchanged:

```ts
      const partial = opts?.partial === true;
      const currentState = api.getState();

      let effectiveState: GridState<TRow>;
      if (!partial) {
        effectiveState = migrateGridState(state as PersistedGridState<TRow>);
      } else {
        const patch = state as ClearableGridStatePatch<TRow>;
        const has = (key: keyof ClearableGridStatePatch<TRow>): boolean =>
          Object.prototype.hasOwnProperty.call(patch, key);

        // columns: top-level present clears all sub-keys; otherwise per-sub-key presence.
        const defaultColumns = defaultColumnsState(normalized);
        let nextColumns = currentState.columns;
        if (has("columns")) {
          const cp = patch.columns;
          if (cp === undefined) {
            nextColumns = defaultColumns;
          } else {
            const hasSub = (k: keyof typeof cp): boolean =>
              Object.prototype.hasOwnProperty.call(cp, k);
            nextColumns = {
              order: hasSub("order") ? (cp.order ?? defaultColumns.order) : currentState.columns.order,
              widths: hasSub("widths") ? (cp.widths ?? {}) : currentState.columns.widths,
              hidden: hasSub("hidden") ? (cp.hidden ?? []) : currentState.columns.hidden,
              pinned: hasSub("pinned") ? (cp.pinned ?? {}) : currentState.columns.pinned,
            };
          }
        }

        effectiveState = {
          version: 3,
          columns: nextColumns,
          sort: has("sort") ? (patch.sort ?? []) : currentState.sort,
          expandedGroups: has("expandedGroups")
            ? (patch.expandedGroups ?? [])
            : currentState.expandedGroups,
          expandedDetail: has("expandedDetail")
            ? (patch.expandedDetail ?? [])
            : currentState.expandedDetail,
          selection: has("selection")
            ? (patch.selection ?? { kind: "explicit", rowIds: [] })
            : currentState.selection,
        };
        if (has("filter")) {
          if (patch.filter !== undefined) effectiveState.filter = patch.filter;
        } else if (currentState.filter !== undefined) {
          effectiveState.filter = currentState.filter;
        }
        if (has("columnFilters")) {
          effectiveState.columnFilters = patch.columnFilters ?? {};
        } else if (currentState.columnFilters !== undefined) {
          effectiveState.columnFilters = currentState.columnFilters;
        }
        if (has("groupBy")) {
          if (patch.groupBy !== undefined) effectiveState.groupBy = patch.groupBy;
        } else if (currentState.groupBy !== undefined) {
          effectiveState.groupBy = currentState.groupBy;
        }
        if (has("aggregations")) {
          if (patch.aggregations !== undefined) effectiveState.aggregations = patch.aggregations;
        } else if (currentState.aggregations !== undefined) {
          effectiveState.aggregations = currentState.aggregations;
        }
      }
```

Then delete the now-stale TODO comment (`:2018-2020`) and change the later `selection` resolution (`:2090-2092`) so partial mode now uses the merged `effectiveState.selection` rather than holding the prior selection:

```ts
      const selection = deserializeSelection(effectiveState.selection);
```

`getState()` (`:2159`) already serializes the live selection, so `effectiveState.selection` round-trips correctly through `serializeSelection` in `currentState`. Note `defaultColumnsState` already exists (`create-grid.ts:116`).

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run test packages/core -t "partial clearing rule"`
Expected: PASS. Then run the full file: `bun run test packages/core/src/grid/create-grid.commands.test.ts` (the pre-existing partial-mode tests must still pass).

- [ ] **Step 5: Commit**

`git commit -am "feat(core): single key-presence clearing rule for partial applyState (T0.1)"`

---

### Task 4 (OWNS T0.1d): `onUnknownRef` field-class split

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (`validateApplyState` `:1471`, `extractStateRefs` `:91`)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

Rule: `'error'` (default) hard-rejects any unknown ref (today's behavior at `:1485-1491`). `'drop'` drops unknown `sort`/`groupBy`/`aggregations` refs individually but rejects the whole apply on an unknown `filter`/`columnFilter` ref.

- [ ] **Step 1: Write failing tests**

Add to `create-grid.commands.test.ts`:

```ts
describe("createGrid applyState onUnknownRef", () => {
  const setup = () =>
    createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

  it("'error' (default) rejects an unknown sort ref", () => {
    const grid = setup();
    const result = grid.applyState(
      { sort: [{ field: "ghost" as never, direction: "asc" }] },
      { partial: true },
    );
    expect(result.ok).toBe(false);
    grid.destroy();
  });

  it("'drop' silently drops an unknown sort ref but keeps known ones", () => {
    const grid = setup();
    const result = grid.applyState(
      {
        sort: [
          { field: "ghost" as never, direction: "asc" },
          { field: "amount", direction: "desc" },
        ],
      },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    grid.destroy();
  });

  it("'drop' still rejects the whole apply on an unknown filter ref", () => {
    const grid = setup();
    const result = grid.applyState(
      { filter: { kind: "predicate", predicate: { field: "ghost" as never, op: Operator.Eq, value: 1 } } },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(false);
    grid.destroy();
  });
});
```

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/core -t "applyState onUnknownRef"`
Expected: FAIL — `'drop'` mode does not exist; the unknown sort ref is rejected.

- [ ] **Step 3: Add a known-ref helper and a drop pass before validation**

In `create-grid.ts`, add a helper that returns the set of known schema field ids (the schema columns plus any overlay-introduced ids already known to `normalized`). Add above `createGrid` or as a closure helper after `normalized` is set:

```ts
  const knownFieldIds = (): ReadonlySet<string> =>
    new Set(normalized.map((c) => c.id));
```

In the `applyState` body, after `effectiveState` is built and before `validateApplyState(effectiveState)`, when `opts?.onUnknownRef === "drop"`, drop unknown presentation refs from `effectiveState.sort` / `groupBy` / `aggregations`:

```ts
      if (opts?.onUnknownRef === "drop") {
        const known = knownFieldIds();
        if (effectiveState.sort) {
          effectiveState.sort = effectiveState.sort.filter((c) =>
            known.has(c.field as unknown as string),
          );
        }
        if (effectiveState.groupBy) {
          effectiveState.groupBy = effectiveState.groupBy.filter((c) =>
            known.has(c.field as unknown as string),
          );
        }
        if (effectiveState.aggregations) {
          effectiveState.aggregations = effectiveState.aggregations.filter((c) =>
            c.field === undefined ? true : known.has(c.field as unknown as string),
          );
        }
      }
```

`validateApplyState` then still validates the (possibly trimmed) state. Because `filter`/`columnFilters` are not trimmed, an unknown filter ref still fails `validateApplyState` (`extractStateRefs` surfaces filter ids at `:104-107`, and `normalizeColumns` rejects unknown stateRefs at `:1485-1491`) — satisfying the "reject the whole apply on a bad filter ref" rule with no sub-predicate surgery.

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run test packages/core -t "applyState onUnknownRef"` then the full `create-grid.commands` file.
Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -am "feat(core): onUnknownRef field-class split for applyState (T0.1)"`

---

### Task 5 (OWNS T0.3a): Extend `selectionChange.source`

**Files:**

- Modify: `packages/core/src/grid/events.ts` (`:61-65`)
- Modify: `packages/core/src/grid/events.test.ts`

- [ ] **Step 1: Write a failing source-coverage test**

Add to `packages/core/src/grid/events.test.ts`:

```ts
it("SelectionChangeEvent.source accepts api | state | patch | view-change", () => {
  const sources: SelectionChangeEvent<unknown>["source"][] = [
    "api",
    "state",
    "patch",
    "view-change",
  ];
  expect(sources).toHaveLength(4);
});
```

Ensure `SelectionChangeEvent` is imported in the test file's import block.

- [ ] **Step 2: Run and confirm FAIL (type error)**

Run: `bun run typecheck`
Expected: FAIL — `"patch"` and `"view-change"` are not assignable to `"api" | "state"`.

- [ ] **Step 3: Extend the union**

In `events.ts:64`:

```ts
export interface SelectionChangeEvent<TRow> {
  selection: Selection<TRow>;
  previousSelection: Selection<TRow>;
  source: "api" | "state" | "patch" | "view-change";
}
```

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run typecheck` then `bun run test packages/core/src/grid/events.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -am "feat(core): extend selectionChange.source with patch and view-change (T0.3)"`

---

### Task 6 (OWNS T0.3b): Row-delete prune by kind + reinsert semantics

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (structural-patch handler around `:1260-1285`)
- Modify: `packages/core/src/grid/create-grid.patches.test.ts`

Semantics: on a `row-delete` patch, prune the id from `explicit.rowIds` AND from all-matching `excludedRowIds`. Reinsert (re-add) differs by kind:
- Explicit: reinserted same-id row is **unselected** (it is simply not in `rowIds`).
- All-matching: reinserted same-id row, if it matches `scope.filter`, is **selected** (no longer excluded). Pruning the deleted id from `excludedRowIds` achieves this automatically because membership is "matches scope minus excluded".

- [ ] **Step 1: Write failing tests**

Add to `create-grid.patches.test.ts`:

```ts
describe("createGrid selection lifecycle on row-delete (T0.3)", () => {
  it("prunes a deleted id from explicit.rowIds and emits source 'patch'", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setSelection({ kind: "explicit", rowIds: new Set(["0", "1"]) });
    const events: { source: string }[] = [];
    grid.events.selectionChange.subscribe((e) => events.push({ source: e.source }));

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("explicit");
    if (sel.kind === "explicit") expect([...sel.rowIds]).toEqual(["1"]);
    expect(events.some((e) => e.source === "patch")).toBe(true);
    grid.destroy();
  });

  it("prunes a deleted id from all-matching excludedRowIds (reinsert re-enters matched set)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    // all-matching with no filter, excluding "0".
    grid.selectAllMatching();
    grid.setSelection({
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["0"]),
    });

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("all-matching");
    if (sel.kind === "all-matching") expect([...sel.excludedRowIds]).toEqual([]);
    grid.destroy();
  });
});
```

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/core -t "selection lifecycle on row-delete"`
Expected: FAIL — current handler only prunes `expandedDetail` (`:1262`), never selection.

- [ ] **Step 3: Add a selection-prune helper and call it on row-delete**

Add a closure helper in `create-grid.ts` near the other selection helpers (after the channel declarations). It prunes the deleted id from the live selection and emits `selectionChange` with `source: "patch"` only when the selection actually changes:

```ts
  const pruneSelectionForDeletedRow = (deletedRowId: string): void => {
    const current = subscriptionsStore.getSnapshot().selection;
    if (current.kind === "explicit") {
      if (!current.rowIds.has(deletedRowId) && (current.rowAnchorId !== deletedRowId)) return;
      const rowIds = new Set(current.rowIds);
      rowIds.delete(deletedRowId);
      const next: Selection<TRow> = { kind: "explicit", rowIds };
      if (current.ranges) next.ranges = current.ranges;
      if (current.rowAnchorId !== undefined && current.rowAnchorId !== deletedRowId) {
        next.rowAnchorId = current.rowAnchorId;
      }
      if (selectionsEqual(current, next)) return;
      subscriptionsStore.update((s) => ({ ...s, selection: next }));
      selectionChangeChannel.emit({ selection: next, previousSelection: current, source: "patch" });
      return;
    }
    if (!current.excludedRowIds.has(deletedRowId)) return;
    const excludedRowIds = new Set(current.excludedRowIds);
    excludedRowIds.delete(deletedRowId);
    const next: Selection<TRow> = {
      kind: "all-matching",
      scope: current.scope,
      excludedRowIds,
    };
    subscriptionsStore.update((s) => ({ ...s, selection: next }));
    selectionChangeChannel.emit({ selection: next, previousSelection: current, source: "patch" });
  };
```

Then in the structural-patch handler, alongside the existing `expandedDetail` prune (`:1262`):

```ts
    if (patch.kind === "row-delete") {
      pruneSelectionForDeletedRow(patch.rowId);
      if (expandedDetail.includes(patch.rowId)) {
        const previousExpandedDetail = expandedDetail;
        expandedDetail = expandedDetail.filter((rowId) => rowId !== patch.rowId);
        measuredRenderRowHeights.delete(`detail:${patch.rowId}`);
        detailExpansionChangeChannel.emit({
          expandedDetail,
          previousExpandedDetail,
          source: "state",
        });
      }
    }
```

(Replace the existing `if (patch.kind === "row-delete" && expandedDetail.includes(patch.rowId)) { ... }` block with the above; `Selection` is already imported at `:26`.)

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run test packages/core -t "selection lifecycle on row-delete"` then the full `create-grid.patches` file.
Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -am "feat(core): prune selection by kind on row-delete patches (T0.3)"`

---

### Task 7 (OWNS T0.3c): View-change auto-clear of all-matching

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (`setViewQuery` `:1331`, around the view-key change at `:1399-1442`)
- Modify: `packages/core/src/grid/create-grid.patches.test.ts`

Rule: when a view-query change (filter / columnFilters change → view key changes) lands, auto-clear an all-matching selection (keep explicit). Emit `selectionChange` with `source: "view-change"`.

- [ ] **Step 1: Write failing test**

Add to `create-grid.patches.test.ts` (or `create-grid.commands.test.ts`; co-locate with the lifecycle block):

```ts
it("auto-clears an all-matching selection when the filter changes (source 'view-change')", async () => {
  const scheduler = createManualScheduler();
  const adapter = makeAdapter();
  const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
  await drain(scheduler);
  grid.selectAllMatching();
  const events: { source: string; kind: string }[] = [];
  grid.events.selectionChange.subscribe((e) =>
    events.push({ source: e.source, kind: e.selection.kind }),
  );

  grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } });
  await drain(scheduler);

  const sel = grid.getSnapshot().selection;
  expect(sel.kind).toBe("explicit");
  expect(events.some((e) => e.source === "view-change" && e.kind === "explicit")).toBe(true);
  grid.destroy();
});

it("keeps an explicit selection across a filter change", async () => {
  const scheduler = createManualScheduler();
  const adapter = makeAdapter();
  const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
  await drain(scheduler);
  grid.setSelection({ kind: "explicit", rowIds: new Set(["0"]) });
  grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } });
  await drain(scheduler);
  const sel = grid.getSnapshot().selection;
  expect(sel.kind).toBe("explicit");
  if (sel.kind === "explicit") expect([...sel.rowIds]).toEqual(["0"]);
  grid.destroy();
});
```

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/core -t "auto-clears an all-matching"`
Expected: FAIL — `setViewQuery` never touches selection.

- [ ] **Step 3: Add the auto-clear inside `setViewQuery` when the key changes**

In `setViewQuery`, after `if (nextKey === previousKey) return ok(undefined);` (`:1399`) — i.e. only when the view query actually changes — add an all-matching auto-clear before the cache resets:

```ts
    const previousSelection = subscriptionsStore.getSnapshot().selection;
    if (previousSelection.kind === "all-matching") {
      const cleared: Selection<TRow> = { kind: "explicit", rowIds: new Set<string>() };
      subscriptionsStore.update((s) => ({ ...s, selection: cleared }));
      selectionChangeChannel.emit({
        selection: cleared,
        previousSelection,
        source: "view-change",
      });
    }
```

Place this immediately after the `if (nextKey === previousKey) return ok(undefined);` guard so explicit selections (and no-op view changes) are unaffected.

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run test packages/core -t "auto-clears an all-matching"` and the explicit-keeps test.
Expected: PASS. Run the whole `create-grid.patches` and `create-grid.column-filters` files to confirm no regressions (column-filter changes also route through `setViewQuery`).

- [ ] **Step 5: Commit**

`git commit -am "feat(core): auto-clear all-matching selection on view-query change (T0.3)"`

---

### Task 8 (OWNS T0.3d): All-matching filter-equality validation at every ingress

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (`initialState` gate `:336`, `validateApplyState`/applyState selection handling, `setSelection` `:2178`)
- Modify: `packages/core/src/grid/create-grid.lifecycle.test.ts`
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

Rule: an all-matching selection is accepted only when its `scope.filter` **canonically equals the effective active filter** at that ingress. On mismatch: `setSelection` returns a `validation` `GridError`; an `initialState`/`applyState` restore **auto-clears** (`source: "view-change"`). `api.selectAllMatching()` always satisfies the invariant (it builds the scope from the current filter via `buildAllMatchingScope`).

Reuse: the effective active filter is `processColumnFilters({ columnFilters: currentColumnFilters, programmaticFilter: currentProgrammaticFilter, ... }).value.filter` — the same value stored at `currentViewQuery.filter`. Compare canonically via the helper Phase 11 introduced for scope equality; here add a small local comparator that mirrors `selectionQueriesEqual` but over `FilterExpr | undefined`.

- [ ] **Step 1: Write failing tests**

Add to `create-grid.commands.test.ts`:

```ts
describe("createGrid all-matching ingress filter equality (T0.3)", () => {
  const filterA = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 5 },
  };
  const filterB = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 9 },
  };

  it("setSelection rejects an all-matching scope whose filter != active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setFilter(filterA);
    const result = grid.setSelection({
      kind: "all-matching",
      scope: { filter: filterB },
      excludedRowIds: new Set(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("setSelection accepts an all-matching scope whose filter == active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setFilter(filterA);
    const result = grid.setSelection({
      kind: "all-matching",
      scope: { filter: filterA },
      excludedRowIds: new Set(),
    });
    expect(result.ok).toBe(true);
    grid.destroy();
  });
});
```

Add to `create-grid.lifecycle.test.ts`:

```ts
it("auto-clears an all-matching initialState whose scope.filter != active filter", () => {
  const grid = createGrid({
    adapter: makeAdapter(),
    getRowId: (r) => r.id,
    scheduler: createManualScheduler(),
    enabled: false,
    initialState: {
      version: 3,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      // active filter is undefined, but the scope carries a filter -> mismatch.
      selection: {
        kind: "all-matching",
        scope: { filter: { kind: "predicate", predicate: { field: "amount", op: Operator.Gt, value: 5 } } },
        excludedRowIds: [],
      },
    },
  });
  expect(grid.getSnapshot().selection.kind).toBe("explicit");
  grid.destroy();
});
```

(`makeAdapter` in lifecycle.test.ts already enables `selectAllAcrossPages` by default; confirm by reading the file head before writing.)

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts` and `bun run test packages/core/src/grid/create-grid.lifecycle.test.ts`
Expected: FAIL — `setSelection` (`:2181`) only gates on capability; `initialState` (`:336`) only gates on capability.

- [ ] **Step 3: Add a filter-equality helper**

Add near `selectionQueriesEqual` (`create-grid.ts:267`):

```ts
  const filtersCanonicallyEqual = (
    a: FilterExpr<TRow> | undefined,
    b: FilterExpr<TRow> | undefined,
  ): boolean => {
    if (a === b) return true;
    const left = a === undefined ? ok("") : canonicalizeViewQuery({ filter: a });
    const right = b === undefined ? ok("") : canonicalizeViewQuery({ filter: b });
    return left.ok && right.ok && left.value === right.value;
  };
```

This lives inside `createGrid` (so `TRow` and `ok` are in scope; `canonicalizeViewQuery` is imported at `:53`). The empty-string sentinel makes `undefined` filter canonically equal only to another `undefined`.

- [ ] **Step 4: Validate in `setSelection`**

Replace the `setSelection` body's all-matching gate (`:2181-2185`):

```ts
      if (selection.kind === "all-matching") {
        if (!capabilities.selectAllAcrossPages) {
          return err(
            gridError("validation", "Adapter does not support all-matching selection across pages."),
          );
        }
        if (!filtersCanonicallyEqual(selection.scope.filter, currentViewQuery.filter)) {
          return err(
            gridError(
              "validation",
              "All-matching selection scope filter must equal the active filter.",
            ),
          );
        }
      }
```

- [ ] **Step 5: Auto-clear in `initialState` and `applyState` restore**

The `initialState` capability check is at `:336` (it throws via `GridConfigError`). Keep the capability throw, but for a filter mismatch convert `initialSelection` to empty explicit instead of throwing. After `initialSelection` is computed (`:421-423`) and after `currentViewQuery.filter` is finalized (`:394-395`), add:

```ts
  let resolvedInitialSelection: Selection<TRow> = initialSelection;
  if (
    initialSelection.kind === "all-matching" &&
    !filtersCanonicallyEqual(initialSelection.scope.filter, currentViewQuery.filter)
  ) {
    resolvedInitialSelection = { kind: "explicit", rowIds: new Set<string>() };
  }
```

and use `resolvedInitialSelection` where `initialSelection` flows into `initialSnapshot.selection` (`:478`).

In `applyState`, in the non-partial branch after `selection` is deserialized (Task 3 step 3 produces `const selection = deserializeSelection(effectiveState.selection);`), auto-clear on mismatch and tag the emit `view-change`:

```ts
      let resolvedSelection = selection;
      if (
        resolvedSelection.kind === "all-matching" &&
        !filtersCanonicallyEqual(resolvedSelection.scope.filter, currentViewQuery.filter)
      ) {
        resolvedSelection = { kind: "explicit", rowIds: new Set<string>() };
      }
```

Use `resolvedSelection` in the snapshot update (`:2097`) and in the selection-change emit (`:2150-2156`); set that emit's `source` to `"view-change"` when the selection was auto-cleared due to mismatch, otherwise keep `"state"`. Concretely:

```ts
      const selectionAutoCleared = resolvedSelection !== selection;
      // ... use resolvedSelection in subscriptionsStore.update(...)
      if (!selectionsEqual(previousSelection, resolvedSelection)) {
        selectionChangeChannel.emit({
          selection: resolvedSelection,
          previousSelection,
          source: selectionAutoCleared ? "view-change" : "state",
        });
      }
```

`currentViewQuery.filter` is already recomputed earlier in `applyState` (`:2062`) before this point, so the comparison uses the just-applied active filter.

- [ ] **Step 6: Run and confirm PASS**

Run: `bun run test packages/core/src/grid/create-grid.commands.test.ts` and `bun run test packages/core/src/grid/create-grid.lifecycle.test.ts`.
Expected: PASS.

- [ ] **Step 7: Commit**

`git commit -am "feat(core): validate all-matching scope filter at every ingress (T0.3)"`

---

### Task 9 (Phase 12): All-matching-aware selection reducer

**Files:**

- Modify: `packages/react/src/interactions/selection-reducer.ts`
- Modify: `packages/react/src/interactions/selection-reducer.test.ts`

Phase 12 click rules (design §5 Phase 12): plain click demotes any all-matching to a single explicit; Ctrl/Cmd-click on an all-matching adds the row to `excludedRowIds` (or removes it if already excluded); Shift-click demotes to an explicit range. The existing reducer helpers already coerce all-matching → explicit via `toExplicitSelection` (`:5-8`) for plain/shift clicks. The new behavior is the Ctrl/Cmd-click path: when the current selection is all-matching, toggle membership via `excludedRowIds` instead of demoting.

- [ ] **Step 1: Write failing reducer test**

Add to `selection-reducer.test.ts`:

```ts
import { toggleRowSelection } from "./selection-reducer";

describe("toggleRowSelection on all-matching", () => {
  it("Ctrl/Cmd-click on an all-matching selection excludes the row (stays all-matching)", () => {
    const selection = {
      kind: "all-matching" as const,
      scope: {},
      excludedRowIds: new Set<string>(),
    };
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.excludedRowIds]).toEqual(["5"]);
  });

  it("Ctrl/Cmd-click on an already-excluded row re-includes it", () => {
    const selection = {
      kind: "all-matching" as const,
      scope: {},
      excludedRowIds: new Set<string>(["5"]),
    };
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.excludedRowIds]).toEqual([]);
  });
});
```

(Note: `toggleRowSelection` returns `ExplicitSelection<TRow>` today. The signature must widen to `Selection<TRow>` because the all-matching branch returns an all-matching selection. Update its return type accordingly.)

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/react -t "toggleRowSelection on all-matching"`
Expected: FAIL — `toggleRowSelection` always demotes to explicit.

- [ ] **Step 3: Add an all-matching branch to `toggleRowSelection`**

In `selection-reducer.ts`, change `toggleRowSelection`'s return type to `Selection<TRow>` and add a leading all-matching branch:

```ts
export const toggleRowSelection = <TRow>(
  selection: Selection<TRow>,
  rowId: string,
): Selection<TRow> => {
  if (selection.kind === "all-matching") {
    const excludedRowIds = new Set(selection.excludedRowIds);
    if (excludedRowIds.has(rowId)) excludedRowIds.delete(rowId);
    else excludedRowIds.add(rowId);
    return { kind: "all-matching", scope: selection.scope, excludedRowIds };
  }
  const explicit = toExplicitSelection(selection);
  const rowIds = new Set(explicit.rowIds);
  if (rowIds.has(rowId)) {
    rowIds.delete(rowId);
  } else {
    rowIds.add(rowId);
  }
  return explicitSelection({
    rowIds,
    ranges: explicit.ranges,
    rowAnchorId: rowId,
  });
};
```

`replaceRowSelection`, `extendRowSelection` (plain/shift click) already coerce all-matching → explicit via `toExplicitSelection`, so plain click and shift-range-click correctly demote. No change needed there.

- [ ] **Step 4: Run and confirm PASS**

Run: `bun run test packages/react/src/interactions/selection-reducer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -am "feat(react): all-matching-aware row toggle in selection reducer"`

---

### Task 10 (Phase 12): `Ctrl/Cmd+A` escalation + render-selected for all-matching

**Files:**

- Modify: `packages/react/src/interactions/use-grid-interactions.ts` (`onViewportKeyDown` `:147-159`)
- Modify: `packages/react/src/interactions/use-grid-interactions.test.tsx`
- Modify: `packages/react/src/components/cell.tsx` (`:66-71`)
- Modify: `packages/react/src/components/cell.test.tsx`

Rules (design §5 Phase 12 edge case (a)): first `Ctrl/Cmd+A` selects the loaded set (explicit). A second consecutive press escalates loaded→all-matching **only** with `capabilities.selectAllAcrossPages`; otherwise it is a no-op. Render: newly scrolled-in rows render pre-selected under an all-matching selection — `cell.tsx` must use the consumed core `isRowSelected` (which covers both kinds), not the explicit-only check it has today (`:66-67`).

- [ ] **Step 1: Write failing interaction + render tests**

Add to `use-grid-interactions.test.tsx`:

```ts
it("Ctrl/Cmd+A selects loaded rows; a second press escalates to all-matching when supported", async () => {
  const { api } = renderGrid(); // existing harness in this test file
  await flush();
  const viewport = screen.getByRole("rowgroup"); // or the existing viewport query
  viewport.focus();

  fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
  expect(api.getSnapshot().selection.kind).toBe("explicit");

  fireEvent.keyDown(viewport, { key: "a", ctrlKey: true });
  expect(api.getSnapshot().selection.kind).toBe("all-matching");
});
```

Add to `cell.test.tsx`:

```ts
it("renders a data cell as selected under an all-matching selection", () => {
  // mount a Cell with snapshot.selection = { kind: "all-matching", scope: {}, excludedRowIds: new Set() }
  // assert the rendered gridcell carries the hbfs-grid-cell-selected class.
});
```

(Mirror the harness already used in `cell.test.tsx`; pass a snapshot whose `selection` is all-matching with the cell's `rowId` not excluded.)

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/react/src/interactions/use-grid-interactions.test.tsx` and `bun run test packages/react/src/components/cell.test.tsx`
Expected: FAIL — `Ctrl+A` never escalates; `cell.tsx` only marks explicit selections selected.

- [ ] **Step 3: Escalate on second `Ctrl/Cmd+A`**

In `use-grid-interactions.ts`, replace the `Ctrl/Cmd+A` block (`:147-159`). The "already selected all loaded" condition: current selection is explicit AND `rowIds` already covers every selectable loaded id. On the second press, call `api.selectAllMatching()` (consumed from Phase 11) when the capability is enabled; otherwise no-op:

```ts
      if (isModifier && key.toLowerCase() === "a") {
        event.preventDefault();
        const snapshot = api.getSnapshot();
        const rowIds = selectableDataRowIds(api);
        const sel = snapshot.selection;
        const allLoadedSelected =
          sel.kind === "explicit" &&
          rowIds.length > 0 &&
          rowIds.every((id) => sel.rowIds.has(id));
        const alreadyAllMatching = sel.kind === "all-matching";
        if ((allLoadedSelected || alreadyAllMatching) && api.getCapabilities().selectAllAcrossPages) {
          api.selectAllMatching();
          return;
        }
        if (allLoadedSelected || alreadyAllMatching) {
          // No capability: second press is a no-op (stay on the loaded explicit set).
          return;
        }
        const current = sel.kind === "explicit" ? sel : undefined;
        setExplicitSelection(api, {
          kind: "explicit",
          rowIds: new Set(rowIds),
          ...(current?.ranges ? { ranges: current.ranges } : {}),
          ...(rowIds[0] ? { rowAnchorId: rowIds[0] } : {}),
        });
        return;
      }
```

- [ ] **Step 4: Render-selected via core `isRowSelected` in `cell.tsx`**

Add the import at the top of `cell.tsx`:

```ts
import { isRowSelected as isRowSelectedCore } from "@hbfs-grid/core";
```

Replace the explicit-only check (`:66-67`):

```ts
  const isRowSelected = isRowSelectedCore(snapshot.selection, rowId);
  const isInRangeSelection =
    snapshot.selection.kind === "explicit" &&
    rangeMembershipPredicates.some((isInRange) => isInRange({ rowId, columnId: column.id }));
```

`isRowSelectedCore` returns `false` for synthetic ids by contract (T0.2 defines it over data-row ids), and `Cell` is only rendered for data rows, so the call-site precondition holds. The rest of `className`/`aria-selected` is unchanged.

- [ ] **Step 5: Run and confirm PASS**

Run: `bun run test packages/react/src/interactions/use-grid-interactions.test.tsx` and `bun run test packages/react/src/components/cell.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(react): Ctrl+A escalation and all-matching-aware cell rendering"`

---

### Task 11 (Phase 12): Neutral `useSelectionBanner` + precision-driven copy + message keys

**Files:**

- Create: `packages/react/src/selection/use-selection-banner.ts`
- Create: `packages/react/src/selection/use-selection-banner.test.tsx`
- Modify: `packages/react/src/index.ts`
- Register message keys in the core catalog (T0.6 `defaultMessages` — Task owns the registration in `@hbfs-grid/core`'s catalog file).

Banner copy (design §5 Phase 12 edge case (b)), keyed by `getSelectedRowCount(...).precision`:
- `exact` → "Select all {M}" (M = total matching count)
- `approximate` → "Select all ~{M}"
- `none` → "Select all matching rows"

The banner is shown when there is a loaded explicit selection that does not yet cover the full matching set (i.e. `totalCount > selectableLoaded` and capability on), or to surface the "clear all-matching" action once escalated. Reserve `selectedAggregates?: undefined` (deferred-discipline — never a client-side partial sum).

- [ ] **Step 1: Write failing hook test**

Create `packages/react/src/selection/use-selection-banner.test.tsx`:

```tsx
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSelectionBanner } from "./use-selection-banner";

const makeApi = (overrides: Record<string, unknown> = {}) => {
  const snapshot = {
    selection: { kind: "explicit", rowIds: new Set(["0", "1"]) },
    totalCount: 1000,
    rowIdByIndex: ["0", "1"],
    messages: {},
    ...overrides,
  };
  return {
    getSnapshot: () => snapshot,
    getCapabilities: () => ({ selectAllAcrossPages: true, totalCount: "exact" }),
    subscribe: () => () => {},
    selectAllMatching: () => ({ ok: true as const, value: undefined }),
    setSelection: () => ({ ok: true as const, value: undefined }),
  } as never;
};

describe("useSelectionBanner", () => {
  it("offers select-all with exact copy when totalCount precision is exact", () => {
    const { result } = renderHook(() => useSelectionBanner(makeApi()));
    expect(result.current.visible).toBe(true);
    expect(result.current.selectAllLabel).toBe("Select all 1000");
    expect(result.current.selectedAggregates).toBeUndefined();
  });

  it("uses approximate copy when precision is approximate", () => {
    const api = makeApi();
    (api as { getCapabilities: () => unknown }).getCapabilities = () => ({
      selectAllAcrossPages: true,
      totalCount: "approximate",
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectAllLabel).toBe("Select all ~1000");
  });

  it("uses generic copy when precision is none", () => {
    const api = makeApi({ totalCount: undefined });
    (api as { getCapabilities: () => unknown }).getCapabilities = () => ({
      selectAllAcrossPages: true,
      totalCount: "none",
    });
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectAllLabel).toBe("Select all matching rows");
  });
});
```

(Read `cell.test.tsx` / `use-cell-value.test.ts` first to confirm the exact `@testing-library/react` import path and any happy-dom setup the React package uses.)

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/react/src/selection/use-selection-banner.test.tsx`
Expected: FAIL — the hook does not exist.

- [ ] **Step 3: Implement the hook + copy**

Create `packages/react/src/selection/use-selection-banner.ts`:

```ts
import { getSelectedRowCount, type GridApi, type Selection } from "@hbfs-grid/core";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";

export interface SelectionBannerCopy {
  /** "Select all 1000" | "Select all ~1000" | "Select all matching rows" */
  selectAllLabel: string;
  /** Count of currently-selected rows for the summary line. */
  selectedCount: number | undefined;
  selectedCountPrecision: "exact" | "approximate" | "none";
}

export interface SelectionBannerContext extends SelectionBannerCopy {
  visible: boolean;
  isAllMatching: boolean;
  canSelectAll: boolean;
  selectAll: () => void;
  clear: () => void;
  /** Reserved; never a client-side partial sum (deferred-discipline). */
  selectedAggregates?: undefined;
}

const message = (
  messages: Readonly<Record<string, string>> | undefined,
  key: string,
  fallback: string,
): string => messages?.[key] ?? fallback;

const interpolate = (template: string, count: number): string =>
  template.replace(/\{count\}/g, String(count));

export const useSelectionBanner = <TRow>(api: GridApi<TRow>): SelectionBannerContext => {
  const snapshot = useGridSnapshot(api);
  const capabilities = api.getCapabilities();
  const precision = capabilities.totalCount; // TotalCountPrecision: "exact" | "approximate" | "none"
  const messages = snapshot.messages;
  const { count } = getSelectedRowCount(snapshot.selection, snapshot.totalCount, precision);

  const total = snapshot.totalCount;
  const selectAllLabel =
    precision === "exact" && total !== undefined
      ? interpolate(message(messages, "grid.selectAllExact", "Select all {count}"), total)
      : precision === "approximate" && total !== undefined
        ? interpolate(message(messages, "grid.selectAllApproximate", "Select all ~{count}"), total)
        : message(messages, "grid.selectAllMatching", "Select all matching rows");

  const isAllMatching = snapshot.selection.kind === "all-matching";
  const selectableLoaded = snapshot.rowIdByIndex.length;
  const hasMoreThanLoaded =
    total === undefined ? precision === "none" : total > selectableLoaded;
  const visible =
    capabilities.selectAllAcrossPages &&
    (isAllMatching ||
      (snapshot.selection.kind === "explicit" &&
        snapshot.selection.rowIds.size > 0 &&
        hasMoreThanLoaded));

  return {
    visible,
    isAllMatching,
    canSelectAll: capabilities.selectAllAcrossPages,
    selectAllLabel,
    selectedCount: count,
    selectedCountPrecision: precision,
    selectAll: () => {
      api.selectAllMatching();
    },
    clear: () => {
      const empty: Selection<TRow> = { kind: "explicit", rowIds: new Set<string>() };
      api.setSelection(empty);
    },
  };
};
```

(Verified: `AdapterCapabilities.totalCount` is the flat `TotalCountPrecision = "exact" | "approximate" | "none"` (`capabilities.ts:4`/`:40`), so read `capabilities.totalCount` directly — there is no nested `.precision`. The consumed `getSelectedRowCount(selection, totalCount, precision)` (T0.2) takes precision as its third argument; pass `precision` through.)

- [ ] **Step 4: Export from `packages/react/src/index.ts`**

```ts
export { useSelectionBanner } from "./selection/use-selection-banner";
export type { SelectionBannerContext, SelectionBannerCopy } from "./selection/use-selection-banner";
```

- [ ] **Step 5: Register message keys in the core catalog**

In `@hbfs-grid/core`'s message catalog (T0.6 `defaultMessages` record + `HBFSGridMessageKey` union — owned by Phase 18/20's T0.6, already landed per sequencing if executed in order; if not yet present, add the keys to the catalog file the catalog lives in):

```ts
"grid.selectAllExact": "Select all {count}",
"grid.selectAllApproximate": "Select all ~{count}",
"grid.selectAllMatching": "Select all matching rows",
"grid.clearSelection": "Clear selection",
"grid.allMatchingSelected": "All matching rows selected",
```

(If T0.6's catalog is not yet implemented when this phase runs, register them in the existing message-fallback location and surface the dependency in the gaps list. The `grid.allMatchingSelected` key already has a fallback string in `live-announcements.ts:87`.)

- [ ] **Step 6: Run and confirm PASS**

Run: `bun run test packages/react/src/selection/use-selection-banner.test.tsx` then `bun run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

`git commit -am "feat(react): precision-driven useSelectionBanner + select-all message keys"`

---

### Task 12 (Phase 12): `HBFSGridSelectAllBanner` (base-ui) + structural + theme CSS

**Files:**

- Create: `packages/base-ui/src/select-all-banner.tsx`
- Create: `packages/base-ui/src/select-all-banner.test.tsx`
- Modify: `packages/base-ui/src/index.ts`
- Modify: `packages/react/src/styles.css` (structural only)
- Modify: the existing `@hbfs-grid/themes` stylesheet (banner colors)

- [ ] **Step 1: Write failing component test**

Create `packages/base-ui/src/select-all-banner.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HBFSGridSelectAllBanner } from "./select-all-banner";

const ctx = {
  visible: true,
  isAllMatching: false,
  canSelectAll: true,
  selectAllLabel: "Select all 1000",
  selectedCount: 2,
  selectedCountPrecision: "exact" as const,
  selectAll: vi.fn(),
  clear: vi.fn(),
};

describe("HBFSGridSelectAllBanner", () => {
  it("renders the precision-driven select-all action and calls selectAll on click", () => {
    render(<HBFSGridSelectAllBanner context={ctx} />);
    const button = screen.getByRole("button", { name: "Select all 1000" });
    button.click();
    expect(ctx.selectAll).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when not visible", () => {
    const { container } = render(
      <HBFSGridSelectAllBanner context={{ ...ctx, visible: false }} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
```

- [ ] **Step 2: Run and confirm FAIL**

Run: `bun run test packages/base-ui/src/select-all-banner.test.tsx`
Expected: FAIL — the component does not exist.

- [ ] **Step 3: Implement the banner**

Create `packages/base-ui/src/select-all-banner.tsx`:

```tsx
import type { SelectionBannerContext } from "@hbfs-grid/react";

export interface HBFSGridSelectAllBannerProps {
  context: SelectionBannerContext;
}

export const HBFSGridSelectAllBanner = ({ context }: HBFSGridSelectAllBannerProps) => {
  if (!context.visible) return null;
  return (
    <div className="hbfs-grid-select-all-banner" role="status" aria-live="polite">
      <span className="hbfs-grid-select-all-banner-summary">
        {context.isAllMatching
          ? "All matching rows selected"
          : `${context.selectedCount ?? 0} selected`}
      </span>
      {context.isAllMatching ? (
        <button type="button" className="hbfs-grid-select-all-banner-action" onClick={context.clear}>
          Clear selection
        </button>
      ) : context.canSelectAll ? (
        <button
          type="button"
          className="hbfs-grid-select-all-banner-action"
          onClick={context.selectAll}
        >
          {context.selectAllLabel}
        </button>
      ) : null}
    </div>
  );
};
```

Add to `packages/base-ui/src/index.ts`:

```ts
export { HBFSGridSelectAllBanner } from "./select-all-banner";
export type { HBFSGridSelectAllBannerProps } from "./select-all-banner";
```

- [ ] **Step 4: Add structural CSS (no colors) to `packages/react/src/styles.css`**

Append structural rules — layout/sizing/flex only, no banned visual properties (per `docs/STRUCTURAL-CSS-ALLOWLIST.md`):

```css
.hbfs-grid-select-all-banner {
  display: flex;
  align-items: center;
  gap: var(--hbfs-grid-space-2, 0.5rem);
  inline-size: 100%;
  box-sizing: border-box;
}
.hbfs-grid-select-all-banner-action {
  cursor: pointer;
}
```

- [ ] **Step 5: Add banner colors to the themes stylesheet**

In the `@hbfs-grid/themes` stylesheet (read the package's `src` first to find the entry CSS file), add the colored rules under `:where(.hbfs-grid-select-all-banner)` so structural-CSS-audit separation holds (colors live in themes, per ADR-0005):

```css
:where(.hbfs-grid-select-all-banner) {
  background-color: var(--hbfs-grid-color-accent-subtle);
  color: var(--hbfs-grid-color-accent-on-subtle);
  padding-block: var(--hbfs-grid-space-2);
  padding-inline: var(--hbfs-grid-space-3);
}
:where(.hbfs-grid-select-all-banner-action) {
  color: var(--hbfs-grid-color-accent);
  text-decoration: underline;
  background: transparent;
  border: 0;
}
```

(Use the actual token names defined in the themes package; read it first and substitute. If a needed token does not exist, reuse the closest existing accent token and surface in gaps.)

- [ ] **Step 6: Run and confirm PASS**

Run: `bun run test packages/base-ui/src/select-all-banner.test.tsx` then `bun run test packages/react/src/styles.css.audit.test.ts` (the structural-CSS audit test must still pass).
Expected: PASS.

- [ ] **Step 7: Commit**

`git commit -am "feat(base-ui,themes): HBFSGridSelectAllBanner with structural and theme styles"`

---

### Task 13 (Phase 12 DoD): Example, Playwright + axe, docs, INDEX, Changeset

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-select-all.spec.ts`
- Create: `docs/guide/select-all-across-pages.md`
- Modify: `docs/plans/INDEX.md`
- Create: `.changeset/phase-twelve-select-all.md`

- [ ] **Step 1: Wire the banner into the example**

In `apps/examples/src/basic.tsx`, ensure the adapter declares `selectAllAcrossPages: true` (InMemory default already does — confirm `defaultInMemoryCapabilities` at `capabilities.ts:78`), and render the banner above the grid:

```tsx
import { HBFSGridSelectAllBanner } from "@hbfs-grid/base-ui";
import { useSelectionBanner } from "@hbfs-grid/react";

// inside the component, with `api` already created:
const banner = useSelectionBanner(api);
// ...
<HBFSGridSelectAllBanner context={banner} />
```

Seed the example with enough rows (e.g. 1000) so `totalCount > loaded` and the banner appears once a loaded row is selected.

- [ ] **Step 2: Write Playwright + axe coverage**

Create `apps/examples/tests/hbfs-grid-select-all.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("select-all banner escalates to all-matching and stays accessible", async ({ page }) => {
  await page.goto("/");

  // Select the first loaded row, then verify the banner offers select-all.
  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.click();
  const banner = page.locator(".hbfs-grid-select-all-banner");
  await expect(banner).toBeVisible();

  // Click "Select all N" -> all-matching; subsequent scrolled rows render pre-selected.
  await banner.getByRole("button").click();
  await expect(banner).toContainText("All matching rows selected");

  const results = await new AxeBuilder({ page }).include(".hbfs-grid-select-all-banner").analyze();
  expect(results.violations).toEqual([]);
});
```

- [ ] **Step 3: Run the browser test before and after wiring**

Run: `bun run test:browser --grep select-all`
Expected before wiring: FAIL. After Step 1: PASS.

- [ ] **Step 4: Write the docs section**

Create `docs/guide/select-all-across-pages.md` covering: precision-driven banner copy (exact/approximate/none), the click model (plain demotes, Ctrl/Cmd toggles exclusion, Shift demotes to range), `Ctrl/Cmd+A` escalation gated by `selectAllAcrossPages`, the filter-equality invariant (all-matching selections are validated/auto-cleared when the active filter changes), and the deferred `selectedAggregates` note. Cross-link `docs/adr/0011-state-and-selection-contract.md`.

- [ ] **Step 5: Update INDEX status**

In `docs/plans/INDEX.md`, set Phase 12 to "plan written" now, and "implementation complete" only after final verification. Update the scope blurb (`:299`) from the stale `{ kind: "all-matching"; query; excluded }` to the filter-only `AllMatchingScope` contract.

- [ ] **Step 6: Add a Changeset**

Create `.changeset/phase-twelve-select-all.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/base-ui": minor
"@hbfs-grid/themes": minor
---

Add select-all-across-pages: overloaded applyState with a derived
ClearableGridStatePatch and onUnknownRef field-class split (T0.1); selection
lifecycle invariant — row-delete prune by kind, view-change auto-clear,
all-matching filter-equality validation at every ingress, and an extended
selectionChange.source (T0.3); a precision-driven select-all banner via
useSelectionBanner + HBFSGridSelectAllBanner; and all-matching-aware selection
rendering and Ctrl/Cmd+A escalation.
```

- [ ] **Step 7: Commit**

`git commit -am "docs(examples,plans): select-all example, Playwright+axe, docs, changeset"`

---

## Final Verification

Run:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep select-all
```

Expected: all PASS.

## Phase 12 Self-Review Notes

- **§5 Phase 12 coverage:** all-matching stores filter-only scope (consumed T0.2); plain/Ctrl/Shift click rules (Task 9 + 10); `Ctrl/Cmd+A` escalate gated by capability (Task 10); precision-driven banner copy (Task 11); `initialState`/URL all-matching accepted only with capability + filter-equality validation/auto-clear (Task 8); `onUnknownRef` ref tolerance (Task 4); reserved `selectedAggregates?: undefined` (Task 11).
- **Owned T0.1 coverage:** derived `ClearableGridStatePatch` (Task 1), overload + `onUnknownRef` option (Task 2), Clearing Table key-presence rule (Task 3), `onUnknownRef` field-class split (Task 4).
- **Owned T0.3 coverage:** `selectionChange.source` extended (Task 5), row-delete prune + reinsert-by-kind (Task 6), view-change auto-clear (Task 7), all-matching filter-equality at `initialState`/`applyState`/`setSelection` (Task 8).
- **Consumed (not re-implemented):** T0.2 helpers and `AllMatchingScope`/`buildAllMatchingScope`/`selectAllMatching` (Phase 11); selection-kind-agnostic `GridToolbarContext` (Phase 11).
- **Deferred-discipline:** no aggregates-over-selection; per-key `columns.widths`/`columns.pinned` clearing stays merges-only (§9).
