# Phase 19 — Multi Grid Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task is one TDD loop: write a failing test, run it (expect FAIL), write the minimal implementation, run it (expect PASS), commit.

**Goal:** Ship `@hbfs-grid/multi-grid` — a pair-only coordinator that scrolls partner rows into view and applies replace-on-interaction per-direction visual highlight across two `GridApi`s — on top of the owned core primitives `findAbsoluteIndexByRowId`, `GridScrollEvent.source`, and the absolute-index scroll path.

**Architecture:** `@hbfs-grid/core` gains a row-cache row-id→absolute-index lookup, a `source: 'user' | 'api'` discriminator on `GridScrollEvent`, and an absolute-index scroll path so `scrollToRow` can scroll to a cached-but-off-projection partner (set `viewport.scrollTop` so the index mounts, then DOM-refine via the existing `pendingScrollRequest`). `@hbfs-grid/multi-grid` is a new optional package (peer-deps core + react): a framework-neutral `createMultiGrid` coordinator that subscribes to two grids' `rowClick`/`rowFocus`/`scroll` channels, keeps an internal `(gridName, rowId)` match index, and emits `onPair`/`onClearPair`; plus a thin `<MultiGrid>` React layout wrapper. The coordinator never syncs real selection — only the `.hbfs-grid-paired-highlight` class on the public `.hbfs-grid-row` box (consuming T0.7).

**Tech Stack:** ESM TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspace, Vitest (`node` + `happy-dom` projects), React 19, `@testing-library/react`, Playwright + `@axe-core/playwright` in `apps/examples`, oxfmt formatting, Conventional Commits, Changesets.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 (T0.4/T0.7), §5 Phase 19, §4 roster, §6 sequencing, §8 glossary, §9 deferred.
- `docs/adr/0006-multi-grid-coordination-via-external-package.md` (incl. the 2026-06-02 pair-only amendment).
- `docs/adr/0014-render-composition-host-box-separation.md` (the public `.hbfs-grid-row` box carries highlight classes; T0.7).
- `packages/core/src/grid/row-cache.ts` — `RowCache<TRow>`, `RowCacheEntry<TRow>` (`startIndex`, `length`, `rowIdByIndex`).
- `packages/core/src/grid/events.ts` — `GridScrollEvent`, `RowClickEvent`, `RowFocusEvent`, `createChannel`.
- `packages/core/src/grid/grid-api.ts` — `GridApi<TRow>` surface (`events`, `scrollToRow`, `highlight`, `clearHighlight`).
- `packages/core/src/grid/grid-snapshot.ts` — `PendingScrollRequest`, `ScrollToRowOptions`, `viewport`.
- `packages/core/src/grid/create-grid.ts` — `rowById`, `currentViewQueryKey`, `scheduleScrollEmit` (≈1141), `scrollToRow` (≈2271), `setViewport` (≈2262), `getRenderRowMetrics`.
- `packages/react/src/components/viewport.tsx` — DOM `scrollTop` → `api.setViewport`; anchor layout effect.
- `packages/react/src/intent/pending-intents.ts` — `usePendingIntents` scroll/focus ack.

## Prerequisites (CONSUMED — already implemented by the owning earlier phases; do NOT re-implement)

- **T0.7 (Phase 10):** `snapshot.highlights` is rendered onto the public `.hbfs-grid-row` box via the T0.4 composer. This phase reads `gridApi.highlight(rowIds, ".hbfs-grid-paired-highlight")` / `clearHighlight(className)` and assumes those classes land on the row box. If the highlight render path is not yet wired when this phase starts, raise it as a blocking dependency rather than re-implementing it here.
- Phases 2/3/4: the row cache (`createRowCache`), the React shell row pool, and the interaction surface (`_notifyRowClick` / `_notifyRowFocus`, `events.rowClick` / `events.rowFocus` / `events.scroll`) already exist.

## Scope Commitments

- **Owned core primitives (implemented first, Tasks 1–3):**
  - `RowCache.findAbsoluteIndexByRowId(viewKey, rowId): number | undefined`.
  - `GridScrollEvent.source: 'user' | 'api'` — `'user'` for DOM-driven viewport scroll, `'api'` for programmatic scroll.
  - The absolute-index scroll path: when `scrollToRow(rowId)` targets a cached-but-off-projection row, resolve its absolute index, set `viewport.scrollTop` so the row mounts, then DOM-refine through the existing `pendingScrollRequest`. Handles synthetic-row (group/detail) projected-offset shifts because the cache's `rowIdByIndex` is already the *projected render-row* index.
- **`@hbfs-grid/multi-grid` package (Tasks 4–9):**
  - Pure `createMatchSet(matches)` building a `(gridName, rowId)` index over `MatchSet` rows (`leftIds`/`rightIds` cardinality-agnostic).
  - `createMultiGrid({ grids, matchSet, pairing, layout, ... })` taking two already-created `GridApi`s; subscribes to `rowClick`/`rowFocus`/`scroll`; replace-on-interaction per-direction highlight; 3 partner tiers (in-window / cached-off-projection / unloaded); `onPair`/`onClearPair` callbacks; `destroy()` removing every listener.
  - `<MultiGrid>` thin React wrapper: side-by-side / stacked layout; mounts the coordinator and tears it down on unmount.
- **Out of scope (deferred, ADR-0006/0007):** real cross-grid selection sync, cross-grid bulk targeting, drag-and-drop matching, N>2 grids in the public API, cross-grid partner fetch/resolver for unloaded partner rows.

## Public API Shape

Core changes:

```ts
// events.ts
export interface GridScrollEvent {
  scrollTop: number;
  scrollLeft: number;
  viewportRows: { firstIndex: number; lastIndex: number };
  source: "user" | "api";
}

// row-cache.ts — added to RowCache<TRow>
findAbsoluteIndexByRowId(viewKey: string, rowId: string): number | undefined;
```

`@hbfs-grid/multi-grid` public surface (`packages/multi-grid/src/index.ts`):

```ts
export interface GridMatch {
  leftIds: readonly string[];
  rightIds: readonly string[];
}

export interface MatchSet {
  matches: readonly GridMatch[];
}

export interface MatchIndex {
  /** Partner rowIds in the *other* grid for a given (gridName, rowId). */
  partnersOf(gridName: string, rowId: string): readonly { gridName: string; rowId: string }[];
}

export const createMatchSet: (matches: readonly GridMatch[]) => MatchSet;

export type MultiGridLayout = "side-by-side" | "stacked";

export interface PairedGrid<TRow = unknown> {
  name: string;
  api: GridApi<TRow>;
}

export interface PairEvent {
  /** The grid the user interacted with. */
  sourceGridName: string;
  sourceRowId: string;
  /** Partner rows keyed by partner grid name, split by render tier. */
  partners: readonly {
    gridName: string;
    rowId: string;
    tier: "in-window" | "cached" | "unloaded";
  }[];
  visibleCount: number;
  hiddenCount: number;
}

export interface CreateMultiGridOptions {
  grids: readonly [PairedGrid, PairedGrid];
  matchSet: MatchSet;
  /** Which interaction triggers pairing. Default "click". */
  pairing?: "click" | "focus";
  highlightClassName?: string; // default "hbfs-grid-paired-highlight" (CSS class token, no dot)
  scrollPartnerIntoView?: boolean; // default true
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
}

export interface MultiGridCoordinator {
  readonly matchIndex: MatchIndex;
  /** Programmatically pair as if the user interacted with this row. */
  pair(gridName: string, rowId: string): void;
  clearPair(): void;
  destroy(): void;
}

export const createMultiGrid: (opts: CreateMultiGridOptions) => MultiGridCoordinator;
```

React wrapper (`packages/multi-grid/src/multi-grid.tsx`):

```ts
export interface MultiGridProps {
  grids: readonly [PairedGrid, PairedGrid];
  matchSet: MatchSet;
  layout?: MultiGridLayout; // default "side-by-side"
  pairing?: "click" | "focus";
  highlightClassName?: string;
  scrollPartnerIntoView?: boolean;
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
  /** The two <HBFSGrid> elements, in grid order. A plain JSX array `[<HBFSGrid/>, <HBFSGrid/>]`. */
  children: readonly ReactNode[];
}

export const MultiGrid: (props: MultiGridProps) => ReactElement;
```

> `children` is typed `readonly ReactNode[]` (not a 2-tuple) so a JSX array literal `{[<HBFSGrid/>, <HBFSGrid/>]}` assigns without a tuple-arity error. Under `noUncheckedIndexedAccess`, `children[0]` / `children[1]` are `ReactNode | undefined`, both renderable. The wrapper only ever reads the first two.

## File Structure

Core (modify):

- `packages/core/src/grid/row-cache.ts` — add `findAbsoluteIndexByRowId` to the interface + factory.
- `packages/core/src/grid/row-cache.test.ts` — coverage for the new lookup.
- `packages/core/src/grid/events.ts` — add `source` to `GridScrollEvent`.
- `packages/core/src/grid/events.test.ts` — assert the discriminator type compiles (channel emit).
- `packages/core/src/grid/create-grid.ts` — thread scroll source; absolute-index scroll path in `scrollToRow`.
- `packages/core/src/grid/create-grid.commands.test.ts` — scroll source + off-projection scroll tests.
- `packages/react/src/components/viewport.tsx` — apply programmatic `viewport.scrollTop` to the DOM container.
- `packages/react/src/components/viewport.test.tsx` — programmatic scroll sync test.

`@hbfs-grid/multi-grid` (create):

- `packages/multi-grid/package.json` — add deps/peer-deps/exports (modify existing skeleton).
- `packages/multi-grid/src/match-set.ts` — `createMatchSet` + `MatchIndex`.
- `packages/multi-grid/src/match-set.test.ts`.
- `packages/multi-grid/src/coordinator.ts` — `createMultiGrid`.
- `packages/multi-grid/src/coordinator.test.ts`.
- `packages/multi-grid/src/multi-grid.tsx` — `<MultiGrid>` React wrapper.
- `packages/multi-grid/src/multi-grid.test.tsx`.
- `packages/multi-grid/src/index.ts` — barrel (replace `export {};`).
- `packages/multi-grid/src/types.ts` — shared interfaces.

Config / DoD (modify/create):

- `vitest.config.ts` — add a `multi-grid` happy-dom project.
- `packages/themes/src/light.css` + `packages/themes/src/dark.css` — `.hbfs-grid-paired-highlight` colors.
- `apps/examples/src/multi-grid.tsx` (create) + `apps/examples/src/main.tsx` (modify) — runnable example.
- `apps/examples/tests/hbfs-grid-multi-grid.spec.ts` (create) — Playwright + axe coverage.
- `apps/docs/src/content/multi-grid.md` (create) — docs section.
- `.changeset/phase-nineteen-multi-grid.md` (create) — Changeset.
- `docs/plans/INDEX.md` (modify) — mark Phase 19 plan written.

No new core message keys are introduced by this phase (the coordinator is visual-only and emits no localized strings); the message-catalog DoD line is therefore a no-op confirmation recorded in the Self-Review.

---

## Implementation Tasks

### Task 1: Owned T0 — `RowCache.findAbsoluteIndexByRowId`

**Files:**

- Modify: `packages/core/src/grid/row-cache.ts` (interface ≈30-62; factory return object ≈162-324)
- Modify: `packages/core/src/grid/row-cache.test.ts`

- [ ] **Step 1: Write failing test**

Add to `packages/core/src/grid/row-cache.test.ts` inside the `describe("createRowCache (random-access)", ...)` block:

```ts
it("findAbsoluteIndexByRowId maps a rowId to its projected absolute index", () => {
  const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
  cache.markLoading("v1", "r1", offsetRange(0, 3), 0);
  cache.commitSuccess("v1", "r1", {
    rows: [{ id: "a" }, { id: "b" }, { id: "c" }],
    rowIdByIndex: ["a", "b", "c"],
    fetchedAt: 0,
  });
  cache.markLoading("v1", "r2", offsetRange(10, 2), 10);
  cache.commitSuccess("v1", "r2", {
    rows: [{ id: "k" }, { id: "l" }],
    rowIdByIndex: ["k", "l"],
    fetchedAt: 0,
  });

  expect(cache.findAbsoluteIndexByRowId("v1", "b")).toBe(1);
  expect(cache.findAbsoluteIndexByRowId("v1", "l")).toBe(11);
  expect(cache.findAbsoluteIndexByRowId("v1", "missing")).toBeUndefined();
  expect(cache.findAbsoluteIndexByRowId("unknown-view", "b")).toBeUndefined();
});
```

- [ ] **Step 2: Run the test and verify it FAILS**

Run: `bun run test -- packages/core/src/grid/row-cache.test.ts`

Expected: FAIL — `cache.findAbsoluteIndexByRowId is not a function`.

- [ ] **Step 3: Add the method to the interface**

In `packages/core/src/grid/row-cache.ts`, add to `interface RowCache<TRow>` (after `findContaining`, ≈line 33):

```ts
  /**
   * Resolves the absolute (projected render-row) index of a rowId across cached entries,
   * or `undefined` when the row is not in any cached `rowIdByIndex`. Used by the
   * absolute-index scroll path to scroll to a cached-but-off-projection row.
   */
  findAbsoluteIndexByRowId(viewKey: string, rowId: string): number | undefined;
```

- [ ] **Step 4: Implement in the factory**

In the returned object (after the `findContaining` method, ≈line 182):

```ts
    findAbsoluteIndexByRowId(viewKey, rowId) {
      const bucket = views.get(viewKey);
      if (!bucket) return undefined;
      for (const e of bucket.byKey.values()) {
        const entry = e.entry;
        if (entry.state !== "success" || !entry.rowIdByIndex) continue;
        const local = entry.rowIdByIndex.indexOf(rowId);
        if (local !== -1) return entry.startIndex + local;
      }
      return undefined;
    },
```

- [ ] **Step 5: Run the test and verify it PASSES**

Run: `bun run test -- packages/core/src/grid/row-cache.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(core): add findAbsoluteIndexByRowId row-cache primitive"`

### Task 2: Owned T0 — `GridScrollEvent.source`

**Files:**

- Modify: `packages/core/src/grid/events.ts` (`GridScrollEvent` ≈55-59)
- Modify: `packages/core/src/grid/events.test.ts`
- Modify: `packages/core/src/grid/create-grid.ts` (`scheduleScrollEmit` ≈1141-1162; `setViewport` ≈2262-2270; `scrollToRow` ≈2271-2283)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write failing test for user-sourced scroll**

Add to `packages/core/src/grid/create-grid.commands.test.ts`. This file already defines `makeAdapter()`, the async `drain(scheduler)` helper, `getRowId: (r) => r.id`, and `rows` (50 rows of `{ id, amount, name }`). Reuse them verbatim:

```ts
it("emits GridScrollEvent.source 'user' for a DOM-driven viewport scroll", async () => {
  const scheduler = createManualScheduler();
  const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
  await drain(scheduler);
  const events: GridScrollEvent[] = [];
  grid.events.scroll.subscribe((event) => events.push(event));

  grid.setViewport({ scrollTop: 320 });
  await drain(scheduler);

  expect(events.at(-1)?.source).toBe("user");
});
```

Add `GridScrollEvent` to the existing `import type { DetailExpansionChangeEvent } from "./events";` line so it reads `import type { DetailExpansionChangeEvent, GridScrollEvent } from "./events";`.

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`

Expected: FAIL — `source` is `undefined` (property does not exist).

- [ ] **Step 3: Add `source` to the event type**

In `packages/core/src/grid/events.ts`, replace the `GridScrollEvent` interface:

```ts
export interface GridScrollEvent {
  scrollTop: number;
  scrollLeft: number;
  viewportRows: { firstIndex: number; lastIndex: number };
  /** "user" for DOM-driven viewport scrolls; "api" for programmatic scrolls. */
  source: "user" | "api";
}
```

- [ ] **Step 4: Thread the source through `scheduleScrollEmit`**

In `packages/core/src/grid/create-grid.ts`, add a module-scoped flag next to the other mutable runtime state (after `let pendingScrollEmitCancel: (() => void) | undefined;`, ≈line 505):

```ts
  let nextScrollEmitSource: "user" | "api" = "user";
```

Replace `scheduleScrollEmit` (≈1141-1162) so the emit reads and resets the flag:

```ts
  const scheduleScrollEmit = (): void => {
    if (destroyed) return;
    if (pendingScrollEmitCancel) return;
    if (!scrollChannel.hasSubscribers()) return;
    const cancel = scheduler.scheduleFrame(() => {
      frameCancels.delete(cancel);
      pendingScrollEmitCancel = undefined;
      const source = nextScrollEmitSource;
      nextScrollEmitSource = "user";
      const snap = subscriptionsStore.getSnapshot();
      const totalRows = rowCache.loadedRowCount(currentViewQueryKey) || 0;
      const visible = computeVisibleRange(snap.viewport, {
        totalRows: Math.max(totalRows, 1),
        prefetchRows: 0,
      });
      scrollChannel.emit({
        scrollTop: snap.viewport.scrollTop,
        scrollLeft: snap.viewport.scrollLeft,
        viewportRows: { firstIndex: visible.firstIndex, lastIndex: visible.lastIndex },
        source,
      });
    });
    frameCancels.add(cancel);
    pendingScrollEmitCancel = cancel;
  };
```

- [ ] **Step 5: Run and verify the user test PASSES**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS for the new `'user'` test (the `'api'` path lands in Task 3).

- [ ] **Step 6: Add an events unit test for the discriminator**

`packages/core/src/grid/events.test.ts` already imports `createChannel` from `./events`. Change that import line to also pull the type: `import { createChannel, type GridScrollEvent } from "./events";`. Then add a focused test inside the `describe("createChannel", ...)` block (or a sibling `describe`):

```ts
it("GridScrollEvent carries a source discriminator", () => {
  const channel = createChannel<GridScrollEvent>();
  const received: GridScrollEvent[] = [];
  channel.observable.subscribe((event) => received.push(event));
  channel.emit({
    scrollTop: 0,
    scrollLeft: 0,
    viewportRows: { firstIndex: 0, lastIndex: 0 },
    source: "api",
  });
  expect(received[0]?.source).toBe("api");
});
```

If the file already emits a `GridScrollEvent` (search for `viewportRows`), also add `source: "user"` to that payload so the file type-checks under the new required field.

- [ ] **Step 7: Run the events test**

Run: `bun run test -- packages/core/src/grid/events.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit**

`git commit -am "feat(core): add source discriminator to GridScrollEvent"`

### Task 3: Owned T0 — absolute-index scroll path for off-projection rows

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts` (`scrollToRow` ≈2271-2283)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/react/src/components/viewport.tsx` (≈51-120)
- Modify: `packages/react/src/components/viewport.test.tsx`

- [ ] **Step 1: Write failing core test for off-projection scroll**

Add to `packages/core/src/grid/create-grid.commands.test.ts`. The file's shared `rows` array has 50 rows (`id` "0".."49"); a 320px viewport at 32px rows shows ~10 rows. After loading a far window then scrolling back to the top, row "45" is cached but off the top projection. Build a dedicated adapter inline with the same 50-row data so the test is self-contained:

```ts
it("scrollToRow scrolls a cached-but-off-projection row to mount, sourced 'api'", async () => {
  const scheduler = createManualScheduler();
  const grid = createGrid({
    adapter: makeAdapter(),
    getRowId: (r) => r.id,
    scheduler,
    initialViewport: { containerHeight: 320, rowHeight: 32 },
  });
  await drain(scheduler);
  // Load a far window so row "45" is cached but not in the top projection.
  grid.setViewport({ scrollTop: 45 * 32 });
  await drain(scheduler);
  // Scroll back to the top so "45" is cached (rowById) but OUTSIDE the visible projection.
  grid.setViewport({ scrollTop: 0 });
  await drain(scheduler);
  expect(grid.getRow("45")).toBeDefined(); // cached
  expect(grid.getSnapshot().rowIdByIndex).not.toContain("45"); // but off the visible projection

  const events: GridScrollEvent[] = [];
  grid.events.scroll.subscribe((event) => events.push(event));

  const result = grid.scrollToRow("45");
  await drain(scheduler);

  expect(result.ok).toBe(true);
  expect(grid.getSnapshot().viewport.scrollTop).toBeGreaterThan(0);
  expect(grid.getSnapshot().pendingScrollRequest?.rowId).toBe("45");
  expect(events.at(-1)?.source).toBe("api");
});
```

> The off-projection tier is "in the row cache (`rowById`) but not in the current visible `snapshot.rowIdByIndex` window" — `rowById` mirrors the whole cache, while `rowIdByIndex` is only the projected window (`computeVisibleRange`). The load-bearing assertions are: `viewport.scrollTop > 0`, the pending request targets the row, and the emitted scroll `source` is `"api"`.

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`

Expected: FAIL — today `scrollToRow` rejects with a validation error because `rowById` does not hold "150".

- [ ] **Step 3: Implement the absolute-index scroll path**

In `packages/core/src/grid/create-grid.ts`, replace the `scrollToRow` method (≈2271-2283):

```ts
    scrollToRow(rowId, opts) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const id = nextRequestId++;
      const request = opts !== undefined ? { id, rowId, opts } : { id, rowId };
      const snap = subscriptionsStore.getSnapshot();

      // In-projection (already in the visible window): a mounted node exists; usePendingIntents
      // DOM-refines it. `rowIdByIndex` is the visible projection, not the whole cache.
      if (snap.rowIdByIndex.includes(rowId)) {
        subscriptionsStore.update((s) => ({ ...s, pendingScrollRequest: request }));
        return ok(undefined);
      }

      // Cached off-projection: resolve the projected absolute index, set scrollTop so the
      // index mounts, then DOM-refine via the pending request. The cache's rowIdByIndex is
      // already the *projected render-row* index, so group/detail offset shifts are absorbed.
      const absoluteIndex = rowCache.findAbsoluteIndexByRowId(currentViewQueryKey, rowId);
      if (absoluteIndex === undefined) {
        return err(
          gridError("validation", `scrollToRow: row "${rowId}" is not in the loaded window.`),
        );
      }
      const targetScrollTop = Math.max(0, absoluteIndex * snap.viewport.rowHeight);
      nextScrollEmitSource = "api";
      subscriptionsStore.update((s) => ({
        ...s,
        viewport: { ...s.viewport, scrollTop: targetScrollTop },
        pendingScrollRequest: request,
      }));
      subscriptionsStore.notifyViewport();
      scheduleScrollEmit();
      schedulePlanAndFetch();
      return ok(undefined);
    },
```

> `rowById.has(rowId)` is NOT used to gate the in-projection branch: `rowById` mirrors the entire cache, so a cached-but-scrolled-away row would wrongly skip the scrollTop set. The visible-window check is `snap.rowIdByIndex.includes(rowId)`. `findAbsoluteIndexByRowId` then resolves any cached row (including off-projection ones) for the scrollTop computation.

> Note: `targetScrollTop = absoluteIndex * rowHeight` is a deliberate mount approximation. The exact pixel offset is corrected by the DOM `scrollIntoView` refine step in `usePendingIntents` once the row mounts. With detail rows present the approximation is off by the cumulative measured-detail delta, which the refine step then absorbs.

- [ ] **Step 4: Run and verify the core test PASSES**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`

Expected: PASS.

- [ ] **Step 5: Write failing React test for programmatic scrollTop sync**

`packages/react/src/components/viewport.test.tsx` already defines a module-level `snapshot`, an `interactions` object, and a mock `api` shape (a hand-rolled object with `getSnapshot`/`setViewport`/etc., NOT a real grid). Reuse that exact style. Add this test inside the `describe("<Viewport>", ...)` block:

```tsx
it("applies a programmatic viewport.scrollTop to the DOM container", () => {
  const programmaticSnapshot: GridSnapshot<Row> = {
    ...snapshot,
    viewport: { ...snapshot.viewport, scrollTop: 320 },
  };
  const api = {
    subscribe: () => () => {},
    getSnapshot: () => programmaticSnapshot,
    getState: () => ({ expandedDetail: [] }),
    setViewport: vi.fn(),
    focusCell: () => ({ ok: true, value: undefined }),
  } as unknown as GridApi<Row>;

  render(
    <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
      <RowElementMapProvider value={new Map()}>
        <Viewport<Row> interactions={interactions} />
      </RowElementMapProvider>
    </HBFSGridProvider>,
  );

  const container = document.querySelector(".hbfs-grid-viewport") as HTMLElement;
  expect(container.scrollTop).toBe(320);
});
```

> This tests the core->DOM sync directly: a snapshot whose `viewport.scrollTop` is `320` (as the absolute-index path in core would set) must drive the container's `scrollTop` to `320` via the new `useLayoutEffect`. (In happy-dom, assigning `element.scrollTop = 320` round-trips back as `320`.)

- [ ] **Step 6: Run and verify FAIL**

Run: `bun run test -- packages/react/src/components/viewport.test.tsx`

Expected: FAIL — the container `scrollTop` stays `0` because the DOM is never synced from `snapshot.viewport.scrollTop`.

- [ ] **Step 7: Sync the container scrollTop in `Viewport`**

In `packages/react/src/components/viewport.tsx`, add a `useLayoutEffect` after the existing size-observer effect (≈line 67), guarded to avoid the user-scroll feedback loop:

```tsx
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    // Only push core->DOM when they diverge (programmatic scroll). User scrolls already match.
    if (element.scrollTop !== snapshot.viewport.scrollTop) {
      element.scrollTop = snapshot.viewport.scrollTop;
    }
  }, [snapshot.viewport.scrollTop]);
```

(`useLayoutEffect` is already imported in this file.)

- [ ] **Step 8: Run and verify the React test PASSES**

Run: `bun run test -- packages/react/src/components/viewport.test.tsx`

Expected: PASS.

- [ ] **Step 9: Commit**

`git commit -am "feat(core,react): absolute-index scroll path for off-projection rows"`

### Task 4: `@hbfs-grid/multi-grid` package wiring

**Files:**

- Modify: `packages/multi-grid/package.json`
- Modify: `packages/multi-grid/src/index.ts`
- Create: `packages/multi-grid/src/types.ts`
- Modify: `vitest.config.ts`

- [ ] **Step 1: Add deps + peer-deps + exports to `package.json`**

Replace `packages/multi-grid/package.json` with:

```json
{
  "name": "@hbfs-grid/multi-grid",
  "version": "0.0.0",
  "files": ["dist", "README.md"],
  "type": "module",
  "sideEffects": false,
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "cd ../.. && HBFS_GRID_TSDOWN_PACKAGE=multi-grid bun run build:packages"
  },
  "dependencies": {
    "@hbfs-grid/core": "workspace:*",
    "@hbfs-grid/react": "workspace:*"
  },
  "peerDependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  }
}
```

(This mirrors `packages/base-ui/package.json`. The `build` script must use the shared `build:packages` runner so the React Compiler pass runs on the JSX wrapper, matching base-ui.)

- [ ] **Step 2: Add the `multi-grid` Vitest project**

In `vitest.config.ts`, add to the `workspaceAlias` map:

```ts
  "@hbfs-grid/multi-grid": resolve("packages/multi-grid/src/index.ts"),
```

and add a fourth project in the `projects` array (after the `base-ui` project):

```ts
      {
        resolve: { alias: workspaceAlias },
        test: {
          name: "multi-grid",
          environment: "happy-dom",
          include: ["packages/multi-grid/**/*.test.ts", "packages/multi-grid/**/*.test.tsx"],
        },
      },
```

- [ ] **Step 3: Create the shared types module**

Create `packages/multi-grid/src/types.ts`:

```ts
import type { GridApi } from "@hbfs-grid/core";
import type { ReactNode } from "react";

export interface GridMatch {
  leftIds: readonly string[];
  rightIds: readonly string[];
}

export interface MatchSet {
  matches: readonly GridMatch[];
}

export interface PartnerRef {
  gridName: string;
  rowId: string;
}

export interface MatchIndex {
  partnersOf(gridName: string, rowId: string): readonly PartnerRef[];
}

export type PartnerTier = "in-window" | "cached" | "unloaded";

export interface PairEvent {
  sourceGridName: string;
  sourceRowId: string;
  partners: readonly { gridName: string; rowId: string; tier: PartnerTier }[];
  visibleCount: number;
  hiddenCount: number;
}

export interface PairedGrid<TRow = unknown> {
  name: string;
  api: GridApi<TRow>;
}

export type MultiGridLayout = "side-by-side" | "stacked";

export interface CreateMultiGridOptions {
  grids: readonly [PairedGrid, PairedGrid];
  matchSet: MatchSet;
  pairing?: "click" | "focus";
  highlightClassName?: string;
  scrollPartnerIntoView?: boolean;
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
}

export interface MultiGridCoordinator {
  readonly matchIndex: MatchIndex;
  pair(gridName: string, rowId: string): void;
  clearPair(): void;
  destroy(): void;
}

export interface MultiGridProps {
  grids: readonly [PairedGrid, PairedGrid];
  matchSet: MatchSet;
  layout?: MultiGridLayout;
  pairing?: "click" | "focus";
  highlightClassName?: string;
  scrollPartnerIntoView?: boolean;
  onPair?: (event: PairEvent) => void;
  onClearPair?: () => void;
  children: readonly ReactNode[];
}
```

- [ ] **Step 4: Stub the barrel**

Replace `packages/multi-grid/src/index.ts`:

```ts
export type {
  CreateMultiGridOptions,
  GridMatch,
  MatchIndex,
  MatchSet,
  MultiGridCoordinator,
  MultiGridLayout,
  MultiGridProps,
  PairEvent,
  PairedGrid,
  PartnerRef,
  PartnerTier,
} from "./types";
```

- [ ] **Step 5: Verify the package type-checks**

Run: `bun run typecheck`

Expected: PASS (only types exported so far).

- [ ] **Step 6: Commit**

`git commit -am "chore(multi-grid): scaffold package deps, types, and vitest project"`

### Task 5: `createMatchSet` + `MatchIndex`

**Files:**

- Create: `packages/multi-grid/src/match-set.ts`
- Create: `packages/multi-grid/src/match-set.test.ts`
- Modify: `packages/multi-grid/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/multi-grid/src/match-set.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildMatchIndex, createMatchSet } from "./match-set";

describe("createMatchSet / buildMatchIndex", () => {
  const matchSet = createMatchSet([
    { leftIds: ["L1"], rightIds: ["R1", "R2"] }, // 1:N
    { leftIds: ["L2", "L3"], rightIds: ["R3"] }, // N:1
  ]);

  it("createMatchSet preserves matches", () => {
    expect(matchSet.matches).toHaveLength(2);
  });

  it("partnersOf resolves left -> right partners", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("left", "L1")).toEqual([
      { gridName: "right", rowId: "R1" },
      { gridName: "right", rowId: "R2" },
    ]);
  });

  it("partnersOf resolves right -> left partners across multiple matches", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("right", "R3")).toEqual([
      { gridName: "left", rowId: "L2" },
      { gridName: "left", rowId: "L3" },
    ]);
  });

  it("returns an empty list for an unmatched row", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("left", "L9")).toEqual([]);
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/multi-grid/src/match-set.test.ts`

Expected: FAIL — module not found.

- [ ] **Step 3: Implement `match-set.ts`**

Create `packages/multi-grid/src/match-set.ts`:

```ts
import type { GridMatch, MatchIndex, MatchSet, PartnerRef } from "./types";

export const createMatchSet = (matches: readonly GridMatch[]): MatchSet => ({ matches });

/**
 * Builds a `(gridName, rowId)` partner index. `gridOrder` is the two grid names in
 * `[left, right]` order — `leftIds` belong to `gridOrder[0]`, `rightIds` to `gridOrder[1]`.
 * Cardinality-agnostic: a row on either side maps to every partner row in the paired match.
 */
export const buildMatchIndex = (
  matchSet: MatchSet,
  gridOrder: readonly [string, string],
): MatchIndex => {
  const [leftName, rightName] = gridOrder;
  // key: `${gridName}\u0000${rowId}` -> ordered partner refs
  const forward = new Map<string, PartnerRef[]>();

  const key = (gridName: string, rowId: string): string => `${gridName}\u0000${rowId}`;
  const push = (gridName: string, rowId: string, partner: PartnerRef): void => {
    const k = key(gridName, rowId);
    const existing = forward.get(k);
    if (existing) {
      if (!existing.some((p) => p.gridName === partner.gridName && p.rowId === partner.rowId)) {
        existing.push(partner);
      }
    } else {
      forward.set(k, [partner]);
    }
  };

  for (const match of matchSet.matches) {
    for (const leftId of match.leftIds) {
      for (const rightId of match.rightIds) {
        push(leftName, leftId, { gridName: rightName, rowId: rightId });
        push(rightName, rightId, { gridName: leftName, rowId: leftId });
      }
    }
  }

  return {
    partnersOf(gridName, rowId) {
      return forward.get(key(gridName, rowId)) ?? [];
    },
  };
};
```

- [ ] **Step 4: Re-export from the barrel**

Add to `packages/multi-grid/src/index.ts`:

```ts
export { buildMatchIndex, createMatchSet } from "./match-set";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/multi-grid/src/match-set.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(multi-grid): add createMatchSet and (gridName,rowId) match index"`

### Task 6: `createMultiGrid` coordinator — pairing + per-direction highlight

**Files:**

- Create: `packages/multi-grid/src/coordinator.ts`
- Create: `packages/multi-grid/src/coordinator.test.ts`
- Modify: `packages/multi-grid/src/index.ts`

- [ ] **Step 1: Write failing test (pairing + replace-on-interaction highlight)**

Create `packages/multi-grid/src/coordinator.test.ts`. Build two real grids over a tiny in-memory dataset:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, type GridApi } from "@hbfs-grid/core";
import { createManualScheduler, type ManualScheduler } from "@hbfs-grid/core/testing";
import { createMatchSet } from "./match-set";
import { createMultiGrid } from "./coordinator";
import type { MultiGridCoordinator } from "./types";

interface Row {
  id: string;
}

const HL = "hbfs-grid-paired-highlight";
const rows = (ids: readonly string[]): Row[] => ids.map((id) => ({ id }));
const getRowId = (row: Row): string => row.id;

const makeGrid = (ids: readonly string[]): { api: GridApi<Row>; scheduler: ManualScheduler } => {
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: rows(ids),
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId,
    }),
    getRowId,
    scheduler,
    initialViewport: { containerHeight: 320, rowHeight: 32 },
  });
  api.start();
  scheduler.tick();
  return { api, scheduler };
};

let coordinator: MultiGridCoordinator | undefined;
afterEach(() => {
  coordinator?.destroy();
  coordinator = undefined;
});

describe("createMultiGrid", () => {
  it("highlights partner rows on the opposite grid when a row is clicked", () => {
    const left = makeGrid(["L1", "L2"]);
    const right = makeGrid(["R1", "R2"]);
    const highlightSpy = vi.spyOn(right.api, "highlight");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1", "R2"] }]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

    expect(highlightSpy).toHaveBeenCalledWith(["R1", "R2"], HL);
  });

  it("replaces the previous highlight on a new interaction (replace-on-interaction)", () => {
    const left = makeGrid(["L1", "L2"]);
    const right = makeGrid(["R1", "R2"]);
    const clearSpy = vi.spyOn(right.api, "clearHighlight");
    const highlightSpy = vi.spyOn(right.api, "highlight");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([
        { leftIds: ["L1"], rightIds: ["R1"] },
        { leftIds: ["L2"], rightIds: ["R2"] },
      ]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    left.api._notifyRowClick("L2", { shift: false, ctrl: false, meta: false, alt: false });

    expect(clearSpy).toHaveBeenCalledWith(HL);
    expect(highlightSpy).toHaveBeenLastCalledWith(["R2"], HL);
  });

  it("does not sync real selection (highlight only)", () => {
    const left = makeGrid(["L1"]);
    const right = makeGrid(["R1"]);
    const setSelectionSpy = vi.spyOn(right.api, "setSelection");

    coordinator = createMultiGrid({
      grids: [
        { name: "left", api: left.api },
        { name: "right", api: right.api },
      ],
      matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
    });

    left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(setSelectionSpy).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/multi-grid/src/coordinator.test.ts`

Expected: FAIL — `./coordinator` not found.

- [ ] **Step 3: Implement the coordinator core (pairing + highlight + partner tiers)**

Create `packages/multi-grid/src/coordinator.ts`:

```ts
import type { GridApi } from "@hbfs-grid/core";
import { buildMatchIndex } from "./match-set";
import type {
  CreateMultiGridOptions,
  MultiGridCoordinator,
  PairEvent,
  PairedGrid,
  PartnerRef,
  PartnerTier,
} from "./types";

// A classList token (no leading dot). The T0.7 composer applies it verbatim to the public
// `.hbfs-grid-row` box; the CSS selector in @hbfs-grid/themes is `.hbfs-grid-paired-highlight`.
const DEFAULT_HIGHLIGHT_CLASS = "hbfs-grid-paired-highlight";

/**
 * Classifies a partner row by render tier using public API only:
 *  - "in-window": in the current visible projection (`snapshot.rowIdByIndex`) — mounted now.
 *  - "cached": resolvable via `getRow` (it is in the row cache) but off the visible projection.
 *  - "unloaded": not in the cache (`getRow` returns `undefined`) — index unknown.
 *
 * v1 does NOT fetch unloaded partners; their highlight is still applied (it lights up when the
 * row scrolls into view because highlights ride `snapshot.highlights` on the public row box).
 */
const classifyPartner = (api: GridApi<unknown>, rowId: string): PartnerTier => {
  const snapshot = api.getSnapshot();
  if (snapshot.rowIdByIndex.includes(rowId)) return "in-window";
  return api.getRow(rowId) !== undefined ? "cached" : "unloaded";
};

export const createMultiGrid = (opts: CreateMultiGridOptions): MultiGridCoordinator => {
  const highlightClassName = opts.highlightClassName ?? DEFAULT_HIGHLIGHT_CLASS;
  const scrollPartnerIntoView = opts.scrollPartnerIntoView ?? true;
  const pairing = opts.pairing ?? "click";

  const byName = new Map<string, PairedGrid>();
  for (const grid of opts.grids) byName.set(grid.name, grid);
  const gridOrder: [string, string] = [opts.grids[0].name, opts.grids[1].name];
  const matchIndex = buildMatchIndex(opts.matchSet, gridOrder);

  let destroyed = false;
  // Grids that currently carry our highlight class, so we can clear exactly those on replace.
  const highlightedGridNames = new Set<string>();
  const unsubscribes: (() => void)[] = [];

  const clearPair = (): void => {
    if (highlightedGridNames.size === 0) return;
    for (const name of highlightedGridNames) {
      byName.get(name)?.api.clearHighlight(highlightClassName);
    }
    highlightedGridNames.clear();
    opts.onClearPair?.();
  };

  const pair = (sourceGridName: string, sourceRowId: string): void => {
    if (destroyed) return;
    clearPair(); // replace-on-interaction

    const partners = matchIndex.partnersOf(sourceGridName, sourceRowId);
    if (partners.length === 0) {
      opts.onPair?.({
        sourceGridName,
        sourceRowId,
        partners: [],
        visibleCount: 0,
        hiddenCount: 0,
      });
      return;
    }

    // Group partner ids by target grid so each grid gets a single highlight call.
    const byTargetGrid = new Map<string, string[]>();
    const tiered: { gridName: string; rowId: string; tier: PartnerTier }[] = [];
    let visibleCount = 0;
    let hiddenCount = 0;

    for (const partner of partners) {
      const targetGrid = byName.get(partner.gridName);
      if (!targetGrid) continue;
      const tier = classifyPartner(targetGrid.api as GridApi<unknown>, partner.rowId);
      tiered.push({ gridName: partner.gridName, rowId: partner.rowId, tier });
      if (tier === "in-window") visibleCount += 1;
      else hiddenCount += 1;
      const list = byTargetGrid.get(partner.gridName);
      if (list) list.push(partner.rowId);
      else byTargetGrid.set(partner.gridName, [partner.rowId]);
    }

    for (const [gridName, rowIds] of byTargetGrid) {
      byName.get(gridName)?.api.highlight(rowIds, highlightClassName);
      highlightedGridNames.add(gridName);
    }

    if (scrollPartnerIntoView) {
      // Scroll the first in-window/cached partner of each grid into view (best-effort).
      for (const [gridName, rowIds] of byTargetGrid) {
        const target = byName.get(gridName);
        if (!target) continue;
        for (const rowId of rowIds) {
          const result = target.api.scrollToRow(rowId);
          if (result.ok) break; // first scrollable partner per grid wins
        }
      }
    }

    const event: PairEvent = {
      sourceGridName,
      sourceRowId,
      partners: tiered,
      visibleCount,
      hiddenCount,
    };
    opts.onPair?.(event);
  };

  const subscribeGrid = (grid: PairedGrid): void => {
    if (pairing === "click") {
      unsubscribes.push(
        grid.api.events.rowClick.subscribe((event) => pair(grid.name, event.rowId)),
      );
    } else {
      unsubscribes.push(
        grid.api.events.rowFocus.subscribe((event) => {
          if (event.source === "api") return; // ignore programmatic focus to avoid loops
          pair(grid.name, event.rowId);
        }),
      );
    }
  };

  for (const grid of opts.grids) subscribeGrid(grid);

  return {
    matchIndex,
    pair,
    clearPair,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearPair();
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.length = 0;
    },
  };
};
```

- [ ] **Step 4: Re-export from the barrel**

Add to `packages/multi-grid/src/index.ts`:

```ts
export { createMultiGrid } from "./coordinator";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/multi-grid/src/coordinator.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(multi-grid): coordinator with pairing and per-direction highlight"`

### Task 7: Coordinator — `onPair` tier counts + teardown (zero listeners post-destroy)

**Files:**

- Modify: `packages/multi-grid/src/coordinator.test.ts`

- [ ] **Step 1: Write failing tests for tier counts and teardown**

Add to `packages/multi-grid/src/coordinator.test.ts`:

```ts
it("onPair reports visible vs hidden partner counts by tier", () => {
  const left = makeGrid(["L1"]);
  // right grid has only R1 loaded in-window; R2 is an id with no row => unloaded.
  const right = makeGrid(["R1"]);
  const onPair = vi.fn();

  coordinator = createMultiGrid({
    grids: [
      { name: "left", api: left.api },
      { name: "right", api: right.api },
    ],
    matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1", "R2"] }]),
    scrollPartnerIntoView: false,
    onPair,
  });

  left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

  const event = onPair.mock.calls[0]?.[0];
  expect(event.visibleCount).toBe(1);
  expect(event.hiddenCount).toBe(1);
  expect(event.partners).toEqual([
    { gridName: "right", rowId: "R1", tier: "in-window" },
    { gridName: "right", rowId: "R2", tier: "unloaded" },
  ]);
});

it("destroy() removes every subscription so no listeners remain", () => {
  const left = makeGrid(["L1"]);
  const right = makeGrid(["R1"]);
  const highlightSpy = vi.spyOn(right.api, "highlight");

  const local = createMultiGrid({
    grids: [
      { name: "left", api: left.api },
      { name: "right", api: right.api },
    ],
    matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
    scrollPartnerIntoView: false,
  });

  local.destroy();
  highlightSpy.mockClear();
  left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });

  expect(highlightSpy).not.toHaveBeenCalled();
});

it("destroy() clears any outstanding highlight", () => {
  const left = makeGrid(["L1"]);
  const right = makeGrid(["R1"]);
  const clearSpy = vi.spyOn(right.api, "clearHighlight");

  const local = createMultiGrid({
    grids: [
      { name: "left", api: left.api },
      { name: "right", api: right.api },
    ],
    matchSet: createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }]),
    scrollPartnerIntoView: false,
  });

  left.api._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
  clearSpy.mockClear();
  local.destroy();

  expect(clearSpy).toHaveBeenCalledWith(HL);
});
```

- [ ] **Step 2: Run and verify behavior**

Run: `bun run test -- packages/multi-grid/src/coordinator.test.ts`

Expected: PASS — the Task-6 implementation already satisfies tier counts (`in-window`/`unloaded`), teardown (`unsubscribes` cleared), and the destroy-clears-highlight path (`destroy()` calls `clearPair()`). If the tier-count test fails because `classifyPartner` returns `"cached"` for an absent row, fix `classifyPartner` so an id absent from both `rowIdByIndex` and `getRow` returns `"unloaded"` (it does: `getRow("R2")` is `undefined`). No new production code should be required; if any assertion fails, adjust the coordinator minimally and re-run.

- [ ] **Step 3: Commit**

`git commit -am "test(multi-grid): cover onPair tier counts and coordinator teardown"`

### Task 8: `<MultiGrid>` React layout wrapper

**Files:**

- Create: `packages/multi-grid/src/multi-grid.tsx`
- Create: `packages/multi-grid/src/multi-grid.test.tsx`
- Modify: `packages/multi-grid/src/index.ts`

- [ ] **Step 1: Write failing test**

Create `packages/multi-grid/src/multi-grid.test.tsx`:

```tsx
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, type GridApi } from "@hbfs-grid/core";
import { createManualScheduler } from "@hbfs-grid/core/testing";
import { createMatchSet } from "./match-set";
import { MultiGrid } from "./multi-grid";

interface Row {
  id: string;
}
const getRowId = (row: Row): string => row.id;
const makeApi = (ids: readonly string[]): GridApi<Row> => {
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: ids.map((id) => ({ id })),
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId,
    }),
    getRowId,
    scheduler,
  });
  api.start();
  scheduler.tick();
  return api;
};

describe("<MultiGrid>", () => {
  it("renders both children inside a side-by-side container", () => {
    const left = makeApi(["L1"]);
    const right = makeApi(["R1"]);
    const { container } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
      >
        {[<div key="l">left-grid</div>, <div key="r">right-grid</div>]}
      </MultiGrid>,
    );
    const root = container.querySelector(".hbfs-grid-multi-grid") as HTMLElement;
    expect(root).not.toBeNull();
    expect(root.getAttribute("data-hbfs-grid-multi-grid-layout")).toBe("side-by-side");
    expect(root.style.flexDirection).toBe("row");
    expect(root.textContent).toContain("left-grid");
    expect(root.textContent).toContain("right-grid");
  });

  it("uses a column flex direction for the stacked layout", () => {
    const left = makeApi(["L1"]);
    const right = makeApi(["R1"]);
    const { container } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
        layout="stacked"
      >
        {[<div key="l">left</div>, <div key="r">right</div>]}
      </MultiGrid>,
    );
    const root = container.querySelector(".hbfs-grid-multi-grid") as HTMLElement;
    expect(root.getAttribute("data-hbfs-grid-multi-grid-layout")).toBe("stacked");
    expect(root.style.flexDirection).toBe("column");
  });

  it("mounts a coordinator that pairs on interaction and tears down on unmount", () => {
    const left = makeApi(["L1"]);
    const right = makeApi(["R1"]);
    const highlightSpy = vi.spyOn(right, "highlight");

    const { unmount } = render(
      <MultiGrid
        grids={[
          { name: "left", api: left },
          { name: "right", api: right },
        ]}
        matchSet={createMatchSet([{ leftIds: ["L1"], rightIds: ["R1"] }])}
        scrollPartnerIntoView={false}
      >
        {[<div key="l">left</div>, <div key="r">right</div>]}
      </MultiGrid>,
    );

    left._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(highlightSpy).toHaveBeenCalledWith(["R1"], "hbfs-grid-paired-highlight");

    highlightSpy.mockClear();
    unmount();
    left._notifyRowClick("L1", { shift: false, ctrl: false, meta: false, alt: false });
    expect(highlightSpy).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test -- packages/multi-grid/src/multi-grid.test.tsx`

Expected: FAIL — `./multi-grid` not found.

- [ ] **Step 3: Implement `multi-grid.tsx`**

Create `packages/multi-grid/src/multi-grid.tsx`:

```tsx
import { useEffect, useRef, type ReactElement } from "react";
import { createMultiGrid } from "./coordinator";
import type { CreateMultiGridOptions, MultiGridCoordinator, MultiGridProps, PairEvent } from "./types";

export const MultiGrid = (props: MultiGridProps): ReactElement => {
  const {
    grids,
    matchSet,
    layout = "side-by-side",
    pairing,
    highlightClassName,
    scrollPartnerIntoView,
    onPair,
    onClearPair,
    children,
  } = props;

  // Hold the raw callbacks in a ref so prop changes take effect without re-creating the
  // coordinator. The wrappers passed into createMultiGrid read these (NOT each other).
  const callbacksRef = useRef<{
    onPair: ((event: PairEvent) => void) | undefined;
    onClearPair: (() => void) | undefined;
  }>({ onPair: undefined, onClearPair: undefined });
  callbacksRef.current = { onPair, onClearPair };

  const coordinatorRef = useRef<MultiGridCoordinator | undefined>(undefined);

  useEffect(() => {
    const options: CreateMultiGridOptions = {
      grids,
      matchSet,
      ...(pairing !== undefined ? { pairing } : {}),
      ...(highlightClassName !== undefined ? { highlightClassName } : {}),
      ...(scrollPartnerIntoView !== undefined ? { scrollPartnerIntoView } : {}),
      onPair: (event) => callbacksRef.current.onPair?.(event),
      onClearPair: () => callbacksRef.current.onClearPair?.(),
    };
    const coordinator = createMultiGrid(options);
    coordinatorRef.current = coordinator;
    return () => {
      coordinator.destroy();
      coordinatorRef.current = undefined;
    };
    // Re-create only when grid identities, the match set, or static config change.
  }, [
    grids[0].api,
    grids[1].api,
    grids[0].name,
    grids[1].name,
    matchSet,
    pairing,
    highlightClassName,
    scrollPartnerIntoView,
  ]);

  return (
    <div
      className="hbfs-grid-multi-grid"
      data-hbfs-grid-multi-grid-layout={layout}
      style={{
        display: "flex",
        flexDirection: layout === "stacked" ? "column" : "row",
        gap: 12,
        minBlockSize: 0,
        inlineSize: "100%",
        blockSize: "100%",
      }}
    >
      <div className="hbfs-grid-multi-grid-pane" style={{ flex: "1 1 0", minInlineSize: 0, minBlockSize: 0 }}>
        {children[0]}
      </div>
      <div className="hbfs-grid-multi-grid-pane" style={{ flex: "1 1 0", minInlineSize: 0, minBlockSize: 0 }}>
        {children[1]}
      </div>
    </div>
  );
};
```

> Layout is structural-only inline flex (no colors), so the package needs no shipped CSS file and no entry in the React structural-CSS audit (which guards `packages/react/src/styles.css`). `side-by-side` => `flex-direction: row`; `stacked` => `column`. The host page sizes the `.hbfs-grid-multi-grid` container (the example wraps it in a `height: 100vh` div).

> Note: the wrappers passed to `createMultiGrid` always read `callbacksRef.current.onPair` / `.onClearPair`, so the latest `onPair`/`onClearPair` props take effect without tearing the coordinator down — and there is no self-referential recursion.

- [ ] **Step 4: Re-export from the barrel**

Add to `packages/multi-grid/src/index.ts`:

```ts
export { MultiGrid } from "./multi-grid";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test -- packages/multi-grid/src/multi-grid.test.tsx`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(multi-grid): add <MultiGrid> React layout wrapper"`

### Task 9: Themes highlight class + structural-CSS allowlist note

**Files:**

- Modify: `packages/themes/src/light.css`
- Modify: `packages/themes/src/dark.css`
- Modify: `docs/STRUCTURAL-CSS-ALLOWLIST.md`

- [ ] **Step 1: Add the highlight class to light theme**

The CSS selector is `.hbfs-grid-paired-highlight`; the coordinator passes the bare token `hbfs-grid-paired-highlight` to `highlight()` (no leading dot — it becomes a `classList` entry on the public `.hbfs-grid-row` box via the T0.7 composer). The existing `highlights` store keeps the token verbatim (the core integration test at `create-grid.integration.test.ts:1125` uses a dotless `"paired"` token), so the dotless token is correct. Append to `packages/themes/src/light.css`:

```css
:where(.hbfs-grid-row.hbfs-grid-paired-highlight),
:where(.hbfs-grid-pinned-row.hbfs-grid-paired-highlight) {
  background-color: var(--hbfs-grid-paired-highlight-bg, #fff3bf);
  box-shadow: inset 2px 0 0 0 var(--hbfs-grid-paired-highlight-accent, #f08c00);
}
```

- [ ] **Step 2: Add the highlight class to dark theme**

Append to `packages/themes/src/dark.css`:

```css
:where(.hbfs-grid-row.hbfs-grid-paired-highlight),
:where(.hbfs-grid-pinned-row.hbfs-grid-paired-highlight) {
  background-color: var(--hbfs-grid-paired-highlight-bg, #4d3a00);
  box-shadow: inset 2px 0 0 0 var(--hbfs-grid-paired-highlight-accent, #ffd43b);
}
```

- [ ] **Step 3: Note multi-grid structural classes in the allowlist doc**

In `docs/STRUCTURAL-CSS-ALLOWLIST.md`, under the section that lists allowed hbfs-grid structural class names, add a short paragraph (after the existing notes):

```md
## Multi-grid (Phase 19)

`@hbfs-grid/multi-grid` renders a structural `.hbfs-grid-multi-grid` container (`data-hbfs-grid-multi-grid-layout="side-by-side" | "stacked"`) with two `.hbfs-grid-multi-grid-pane` children. These ship in `@hbfs-grid/multi-grid` and carry layout only. The partner-highlight color contract is `.hbfs-grid-paired-highlight` (applied to the public `.hbfs-grid-row` / `.hbfs-grid-pinned-row` box via the T0.7 highlight path); colors live in `@hbfs-grid/themes`, never in the package CSS.
```

- [ ] **Step 4: Run the structural CSS audit + theme-affected tests**

Run: `bun run test -- packages/react/src/styles.css.audit.test.ts`

Expected: PASS (the audit guards `packages/react/src/styles.css`, which is unchanged; theme CSS is not audited, but run it to confirm no regression).

- [ ] **Step 5: Commit**

`git commit -am "feat(themes): add paired-highlight colors for multi-grid"`

### Task 10: Runnable example + Playwright + axe coverage (DoD)

**Files:**

- Create: `apps/examples/src/multi-grid.tsx`
- Modify: `apps/examples/src/main.tsx`
- Create: `apps/examples/tests/hbfs-grid-multi-grid.spec.ts`
- Modify: `apps/examples/package.json` (add `@hbfs-grid/multi-grid` dependency)

- [ ] **Step 1: Add the workspace dependency to the examples app**

In `apps/examples/package.json`, add to `dependencies`:

```json
    "@hbfs-grid/multi-grid": "workspace:*",
```

Run `bun install` to link it.

- [ ] **Step 2: Create the example component**

Create `apps/examples/src/multi-grid.tsx`:

```tsx
import { useEffect, useState } from "react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@hbfs-grid/core";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { createMatchSet, MultiGrid } from "@hbfs-grid/multi-grid";
import "@hbfs-grid/react/styles.css";
import "@hbfs-grid/themes/tokens.css";
import "@hbfs-grid/themes/light.css";

interface Bank {
  id: string;
  ref: string;
  amount: number;
}
interface Ledger {
  id: string;
  entry: string;
  amount: number;
}

const bankRows: Bank[] = Array.from({ length: 200 }, (_, i) => ({
  id: `B${i}`,
  ref: `BANK-${i.toString().padStart(4, "0")}`,
  amount: (i + 1) * 10,
}));
const ledgerRows: Ledger[] = Array.from({ length: 200 }, (_, i) => ({
  id: `G${i}`,
  entry: `LEDGER-${i.toString().padStart(4, "0")}`,
  amount: (i + 1) * 10,
}));

const bankColumns: ColumnDef<Bank>[] = [
  { id: "ref", field: "ref", type: "string", header: "Bank Ref", width: 160 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
];
const ledgerColumns: ColumnDef<Ledger>[] = [
  { id: "entry", field: "entry", type: "string", header: "Ledger Entry", width: 160 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
];

const getBankId = (row: Bank): string => row.id;
const getLedgerId = (row: Ledger): string => row.id;

// 1:1 match B{i} <-> G{i}, plus one 1:N for demonstration.
const matchSet = createMatchSet([
  ...bankRows.slice(0, 150).map((row, i) => ({ leftIds: [row.id], rightIds: [`G${i}`] })),
  { leftIds: ["B0"], rightIds: ["G0", "G1"] },
]);

declare global {
  interface Window {
    bankApi?: GridApi<Bank>;
    ledgerApi?: GridApi<Ledger>;
  }
}

export const MultiGridExample = () => {
  const [bankAdapter] = useState(
    () => new InMemoryAdapter<Bank>({ rows: bankRows, columns: bankColumns, getRowId: getBankId }),
  );
  const [ledgerAdapter] = useState(
    () =>
      new InMemoryAdapter<Ledger>({
        rows: ledgerRows,
        columns: ledgerColumns,
        getRowId: getLedgerId,
      }),
  );
  const bankApi = useGridApi<Bank>({ adapter: bankAdapter, getRowId: getBankId });
  const ledgerApi = useGridApi<Ledger>({ adapter: ledgerAdapter, getRowId: getLedgerId });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.bankApi = bankApi;
    window.ledgerApi = ledgerApi;
    return () => {
      if (window.bankApi === bankApi) delete window.bankApi;
      if (window.ledgerApi === ledgerApi) delete window.ledgerApi;
    };
  }, [bankApi, ledgerApi]);

  return (
    <div data-hbfs-grid-theme="light" style={{ height: "100vh", padding: 12 }}>
      <h1>hbfs-grid multi-grid</h1>
      <MultiGrid
        grids={[
          { name: "bank", api: bankApi as GridApi<unknown> },
          { name: "ledger", api: ledgerApi as GridApi<unknown> },
        ]}
        matchSet={matchSet}
      >
        {[
          <HBFSGrid key="bank" api={bankApi} />,
          <HBFSGrid key="ledger" api={ledgerApi} />,
        ]}
      </MultiGrid>
    </div>
  );
};
```

- [ ] **Step 3: Route the example via a query param in `main.tsx`**

Replace `apps/examples/src/main.tsx`:

```tsx
import { createRoot } from "react-dom/client";
import { BasicExample } from "./basic";
import { MultiGridExample } from "./multi-grid";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");

const example = new URLSearchParams(window.location.search).get("example");
const Root = example === "multi-grid" ? MultiGridExample : BasicExample;
createRoot(container).render(<Root />);
```

- [ ] **Step 4: Write the Playwright + axe spec**

Create `apps/examples/tests/hbfs-grid-multi-grid.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("clicking a bank row highlights the matched ledger row", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window && "ledgerApi" in window, undefined, {
    timeout: 10_000,
  });

  const bankPane = page.locator(".hbfs-grid-multi-grid-pane").first();
  await bankPane.locator('[data-hbfs-grid-row-id="B0"]').click();

  await expect(
    page.locator('.hbfs-grid-multi-grid-pane [data-hbfs-grid-row-id="G0"].hbfs-grid-paired-highlight'),
  ).toBeVisible();
});

test("multi-grid example has no critical accessibility violations", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window, undefined, { timeout: 10_000 });
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(results.violations).toEqual([]);
});
```

- [ ] **Step 5: Run before-impl sanity (the example must exist and route)**

Run: `bun run test:browser -- --grep multi-grid`

Expected: PASS once the example builds. The CSS selector `.hbfs-grid-paired-highlight` matches the dotless `classList` token `hbfs-grid-paired-highlight` that the coordinator applies — these are intentionally aligned in Task 6 + Task 9.

- [ ] **Step 6: Commit**

`git commit -am "feat(examples): add multi-grid finance example with playwright+axe coverage"`

### Task 11: Docs section + Changeset + INDEX (DoD)

**Files:**

- Create: `apps/docs/src/content/multi-grid.md`
- Create: `.changeset/phase-nineteen-multi-grid.md`
- Modify: `docs/plans/INDEX.md`

- [ ] **Step 1: Write the docs section**

Create `apps/docs/src/content/multi-grid.md`:

```md
# Multi-grid (`@hbfs-grid/multi-grid`)

`@hbfs-grid/multi-grid` coordinates a **pair** of grids for finance workflows. It is an optional package that peer-depends on `@hbfs-grid/core` and `@hbfs-grid/react`; the base bundle never carries multi-grid plumbing.

## What it does

- Takes two already-created `GridApi`s plus a `MatchSet` (`leftIds` / `rightIds`, supporting 1:1, 1:N, N:1, N:M).
- On interaction (click by default; `pairing: "focus"` opt-in) it highlights the partner rows on the *other* grid with `.hbfs-grid-paired-highlight` and scrolls the first partner into view.
- Highlight is **replace-on-interaction and per-direction**: a new interaction clears the previous highlight first.
- It emits `onPair` (with `visibleCount` / `hiddenCount` partner tiers) and `onClearPair`.

## What it does NOT do (v1)

- It never syncs real selection — bulk actions stay scoped to the grid the user actually selected in (ADR-0006).
- It does not fetch unloaded partner rows. An unloaded partner's highlight is stored and lights up when the row scrolls into view; `onPair` reports it as `hidden`.
- N>2 grids, drag-and-drop matching, and a cross-grid partner fetch/resolver are deferred (ADR-0006/0007).

## Usage

```tsx
import { createMatchSet, MultiGrid } from "@hbfs-grid/multi-grid";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";

const bankApi = useGridApi({ adapter: bankAdapter, getRowId });
const ledgerApi = useGridApi({ adapter: ledgerAdapter, getRowId });
const matchSet = createMatchSet([{ leftIds: ["B0"], rightIds: ["G0", "G1"] }]);

<MultiGrid
  grids={[{ name: "bank", api: bankApi }, { name: "ledger", api: ledgerApi }]}
  matchSet={matchSet}
>
  {[<HBFSGrid key="b" api={bankApi} />, <HBFSGrid key="l" api={ledgerApi} />]}
</MultiGrid>;
```

Add `@hbfs-grid/themes/light.css` (or `dark.css`) for the `.hbfs-grid-paired-highlight` colors. The headless coordinator (`createMultiGrid`) is also exported for non-React hosts.
```

- [ ] **Step 2: Write the Changeset**

Create `.changeset/phase-nineteen-multi-grid.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/multi-grid": minor
"@hbfs-grid/themes": minor
---

Add `@hbfs-grid/multi-grid`: a pair-only coordinator (`createMultiGrid`, `createMatchSet`, `<MultiGrid>`) that highlights and scrolls partner rows across two grids. Adds the supporting core primitives `RowCache.findAbsoluteIndexByRowId`, a `source: "user" | "api"` discriminator on `GridScrollEvent`, and an absolute-index scroll path so `scrollToRow` can reach cached-but-off-projection rows.
```

- [ ] **Step 3: Update the roadmap index**

In `docs/plans/INDEX.md`, set Phase 19's status to "plan written" linking `docs/plans/2026-06-02-phase-19-multi-grid.md`. (Set implementation-complete only after Final Verification passes; match the file's existing status notation.)

- [ ] **Step 4: Commit**

`git commit -am "docs(multi-grid): add multi-grid docs, changeset, and roadmap entry"`

## Final Verification

Run, in order, and confirm each PASSES before claiming completion:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser -- --grep multi-grid
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS (run `bun run format:write` first if oxfmt reports diffs)
- `bun run typecheck`: PASS
- `bun run test`: PASS (includes the new `multi-grid` Vitest project)
- `bun run test:browser -- --grep multi-grid`: PASS

## Phase 19 Self-Review Notes

- **Owned T0 implemented:** `findAbsoluteIndexByRowId` (Task 1), `GridScrollEvent.source` (Task 2), the absolute-index scroll path incl. synthetic-row offset handling (Task 3 — the cache's `rowIdByIndex` is the projected render-row index, so group/detail shifts are absorbed; the pixel approximation is DOM-refined).
- **Consumed (not re-implemented):** T0.7 highlight rendering on the public `.hbfs-grid-row` box (Phase 10). The coordinator only calls `highlight`/`clearHighlight`.
- **§5 Phase 19 coverage:** `createMatchSet` (Task 5); `createMultiGrid` taking created `GridApi`s (Task 6); `<MultiGrid>` side-by-side/stacked (Task 8); replace-on-interaction per-direction highlight (Task 6); 3 partner tiers in-window/cached/unloaded (Tasks 6–7); `onPair`/`onClearPair` with visible/hidden counts (Tasks 6–7); internal `(gridName, rowId)` match index (Task 5); teardown zero-listeners test (Task 7); pair-only public API, no selection sync (Task 6).
- **Deferred discipline:** no N>2 public API, no cross-grid selection sync/bulk targeting, no partner fetch for unloaded rows (v1 stores + lights on scroll-in).
- **No new message keys** are introduced (visual-only coordinator), so the message-catalog DoD is a confirmed no-op.