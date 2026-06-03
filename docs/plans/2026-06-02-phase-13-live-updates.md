# Phase 13 — Live Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each Task is a self-contained TDD loop: write a failing test, run it (expect FAIL), write the minimal implementation, run it (expect PASS), then commit.

**Goal:** Surface per-cell live-update change deltas (`lastChange { previousValue, value, direction }`) and a direction-aware flash on the public cell box, plus a `liveBackpressure` event, on top of the already-built RAF-batched patch pipeline.

**Architecture:** The patch queue, RAF batching, cell-update coalescing, structural-patch ordering, and `InMemoryAdapter.setData` patch emission already exist (`patch-queue.ts`, `create-grid.ts` `applyPatchToCache`, `in-memory-adapter.ts` `setData`). Phase 13 adds a transient per-cell `lastChange` ledger in the `createGrid` closure (populated on cell-update / row-update flush with the coalesced net-change rule), exposes it via `GridApi.getLastChange` + a new `events.liveBackpressure` channel fed by the existing patch-queue overwhelmed diagnostic, threads it into `RenderContext.lastChange`, and toggles `data-hbfs-grid-cell-flash` on the public `.hbfs-grid-cell` box via the Phase-10/T0.4 composer (here: an imperative cell effect) with flash-timer cancel on recycle. Themes own the `@keyframes`, up/down colors, and `prefers-reduced-motion`.

**Tech Stack:** TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspace, Vitest, React 19, happy-dom for DOM tests, Playwright + `@axe-core/playwright` in `apps/examples`, oxlint/oxfmt, Conventional Commits, Changesets.

---

## Required Reading

- `CONTEXT.md` (glossary: Patch, Backpressure Coalescing, Class/Attribute/Style Composer, Positioner Host vs Semantic Box)
- `docs/adr/0003-live-updates-via-mixed-patches-server-authoritative.md`
- `docs/adr/0011-state-and-selection-contract.md` (T0.3 selection lifecycle + `selectionChange.source`)
- `docs/adr/0014-render-composition-host-box-separation.md` (T0.4 composer + `data-hbfs-grid-cell-flash`)
- `docs/plans/2026-06-02-phases-10-22-design.md` §3 (T0.3, T0.4), §5 Phase 13, §6 sequencing, §8 glossary, §9 deferred
- `packages/core/src/live/patch.ts`
- `packages/core/src/grid/patch-queue.ts`
- `packages/core/src/grid/create-grid.ts` (`applyPatchToCache` `:1193-1285`; `events` `:1722-1734`; `getCellValue`/`getRow`/`getFormattedCellValue` `:1695-1721`)
- `packages/core/src/grid/diagnostic.ts`
- `packages/core/src/grid/events.ts`
- `packages/core/src/grid/grid-api.ts`
- `packages/core/src/in-memory-adapter/in-memory-adapter.ts` (`setData` `:201-240`)
- `packages/react/src/components/cell.tsx`, `default-text-cell.tsx`, `row-pool.tsx`
- `packages/react/src/types/hbfs-grid-props.ts` (`RenderContext` `:16-21`)
- `packages/themes/src/tokens.css`, `light.css`, `dark.css`, `print.css`

## Task-0 Ownership for this phase

- **OWNS (foundational):** nothing. Phase 13 implements only feature work.
- **CONSUMES — reference, do NOT re-implement:**
  - **T0.3 (Phase 12 / ADR-0011):** selection prune-on-`row-delete` (prune `explicit.rowIds` + all-matching `excludedRowIds`), focus-follows-rowId on delete of the focused row, and `selectionChange.source` extended to `'api' | 'state' | 'patch' | 'view-change'`. Phase 13 assumes these exist; the flash/`lastChange` work never touches selection or focus state. The only Phase-13 interaction is that a `row-delete` flash-timer must be cancelled on recycle (Task 6), which is independent of selection pruning.
  - **T0.4 (Phase 10 / ADR-0014):** the imperative class/attribute/style composer that writes to the public `.hbfs-grid-cell` / `.hbfs-grid-row` semantic boxes (never the private `.hbfs-grid-cell-positioner` / `.hbfs-grid-row-positioner` hosts), including the rule that **flash is written as a `data-hbfs-grid-cell-flash` attribute** and that pending flash timers are cancelled on recycle. Phase 13 supplies the flash *value* (`up` / `down` / `neutral`) and the coalesced net-change suppression; it does not build the host/box split or the composer scaffolding.

> If, at implementation time, Phase 10's composer is a separate module (e.g. `packages/react/src/components/cell-composer.ts`), the flash logic in Task 6 lands inside that module. If Phase 10 has not yet extracted a standalone composer, Task 6 implements the flash effect directly in the cell render path (`default-text-cell.tsx` and the custom/registered branches of `cell.tsx`) writing to the same public `.hbfs-grid-cell` box. Either way the attribute name and recycle-cancel rule are the T0.4 contract.

---

## File Structure

Core:

- Modify: `packages/core/src/live/patch.ts` — add `PatchChangeDirection` + `LastChange` shared types.
- Modify: `packages/core/src/grid/last-change.ts` *(new)* — pure `computeChangeDirection` + `mergeLastChange` net-change coalescing helpers.
- Create: `packages/core/src/grid/last-change.test.ts` — unit tests for the pure helpers.
- Modify: `packages/core/src/grid/events.ts` — add `LiveBackpressureEvent`.
- Modify: `packages/core/src/grid/events.test.ts` — assert the new event is emitted.
- Modify: `packages/core/src/grid/grid-api.ts` — add `getLastChange` + `events.liveBackpressure` to `GridApi`.
- Modify: `packages/core/src/grid/create-grid.ts` — transient lastChange ledger, populate on cell/row patch flush, expose `getLastChange`, emit `liveBackpressure` from the patch-queue overwhelmed signal, clear ledger on structural delete/view change/destroy.
- Modify: `packages/core/src/grid/create-grid.patches.test.ts` — lastChange + coalescing + backpressure integration tests.
- Modify: `packages/core/src/index.ts` — export `LastChange`, `PatchChangeDirection`, `LiveBackpressureEvent`, `computeChangeDirection`, `mergeLastChange`.

React:

- Modify: `packages/react/src/types/hbfs-grid-props.ts` — add `lastChange?: LastChange` to `RenderContext`.
- Modify: `packages/react/src/components/cell.tsx` — thread `api.getLastChange(rowId, column.id)` into `RenderContext` for the custom/registered paths; pass flash data to `DefaultTextCell`.
- Modify: `packages/react/src/components/cell.test.tsx` — assert `lastChange` is threaded.
- Modify: `packages/react/src/components/default-text-cell.tsx` — on each cell-update tick, toggle `data-hbfs-grid-cell-flash` on the public box (direction-aware), with a flash timeout that is cancelled on recycle/unmount.
- Modify: `packages/react/src/components/default-text-cell.test.tsx` — assert the flash attribute appears with the right direction, clears after the timeout, and is cancelled when `rowId` changes (recycle).
- Modify: `packages/react/src/index.ts` — re-export `LastChange` type if not already surfaced through `@hbfs-grid/core`.

Themes:

- Modify: `packages/themes/src/tokens.css` — add flash duration + up/down/neutral tone tokens (structural defaults, no color).
- Modify: `packages/themes/src/light.css` — `@keyframes` + up/down/neutral flash colors + `prefers-reduced-motion` guard.
- Modify: `packages/themes/src/dark.css` — same for the dark scope.
- Modify: `packages/themes/src/theme-css.test.ts` — assert flash keyframes/colors live in theme files, tokens in tokens.css.

Examples + docs:

- Modify: `apps/examples/src/basic.tsx` — a "Start ticker" control driving `InMemoryAdapter.setData` and a "catching up" indicator bound to `events.liveBackpressure`.
- Create: `apps/examples/tests/hbfs-grid-live-flash.spec.ts` — Playwright: a ticker burst flashes cells up/down and the flash clears.
- Modify: `apps/examples/tests/hbfs-grid-a11y.spec.ts` — axe scan while the ticker is running (no new violations).
- Modify: `docs/plans/INDEX.md` — Phase 13 status + plan-file link.
- Create: `docs/adr/0014-render-composition-host-box-separation.md` is already present — add a docs note section under `apps/docs` is Phase 21; for Phase 13 DoD the docs section is a `## Live updates` block authored in the per-phase docs file (see Task 9).

---

## Implementation Tasks

### Task 1: Shared `LastChange` + `PatchChangeDirection` types

**Files:**

- Modify: `packages/core/src/live/patch.ts` (append after the `PatchObserver` interface, currently ends `:44`)
- Modify: `packages/core/src/index.ts` (the `Patch, PatchObserver` re-export is at `:156`)
- Test: `packages/core/src/grid/last-change.test.ts` (created in Task 2; this task is pure type surface, exercised there)

- [ ] **Step 1: Add the shared types**

In `packages/core/src/live/patch.ts`, append:

```ts
export type PatchChangeDirection = "up" | "down" | "neutral";

/**
 * The transient delta a live patch produced for a single (rowId, field) cell.
 * `previousValue` is the value before the *first* coalesced patch in the burst;
 * `value` is the value after the *last* patch. `direction` is the net comparison
 * (numeric ordering when both ends are finite numbers, otherwise `neutral`).
 */
export interface LastChange {
  previousValue: unknown;
  value: unknown;
  direction: PatchChangeDirection;
}
```

- [ ] **Step 2: Export from the core barrel**

In `packages/core/src/index.ts`, change the existing line `export type { Patch, PatchObserver } from "./live/patch";` (`:156`) to:

```ts
export type { LastChange, Patch, PatchChangeDirection, PatchObserver } from "./live/patch";
```

- [ ] **Step 3: Typecheck**

Run: `bun run typecheck`

Expected: PASS (pure additive types).

- [ ] **Step 4: Commit**

`git commit -am "feat(core): add LastChange and PatchChangeDirection live-update types"`

---

### Task 2: Pure `computeChangeDirection` + `mergeLastChange` helpers

**Files:**

- Create: `packages/core/src/grid/last-change.ts`
- Create: `packages/core/src/grid/last-change.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write failing helper tests**

Create `packages/core/src/grid/last-change.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { computeChangeDirection, mergeLastChange } from "./last-change";

describe("computeChangeDirection", () => {
  it("returns up when the numeric value increases", () => {
    expect(computeChangeDirection(10, 20)).toBe("up");
  });

  it("returns down when the numeric value decreases", () => {
    expect(computeChangeDirection(20, 10)).toBe("down");
  });

  it("returns neutral when numeric values are equal", () => {
    expect(computeChangeDirection(10, 10)).toBe("neutral");
  });

  it("returns neutral for non-numeric values", () => {
    expect(computeChangeDirection("a", "b")).toBe("neutral");
    expect(computeChangeDirection(null, 5)).toBe("neutral");
    expect(computeChangeDirection(5, undefined)).toBe("neutral");
  });

  it("returns neutral when either side is NaN or non-finite", () => {
    expect(computeChangeDirection(Number.NaN, 5)).toBe("neutral");
    expect(computeChangeDirection(5, Number.POSITIVE_INFINITY)).toBe("neutral");
  });
});

describe("mergeLastChange (coalesced net-change rule)", () => {
  it("seeds from a single patch", () => {
    expect(mergeLastChange(undefined, 10, 20)).toEqual({
      previousValue: 10,
      value: 20,
      direction: "up",
    });
  });

  it("keeps the first previousValue and the last value across a burst", () => {
    // 10 -> 20 -> 30 is a single net "up".
    const first = mergeLastChange(undefined, 10, 20);
    const second = mergeLastChange(first, 20, 30);
    expect(second).toEqual({ previousValue: 10, value: 30, direction: "up" });
  });

  it("returns undefined when the net value is unchanged (10 -> 20 -> 10)", () => {
    const first = mergeLastChange(undefined, 10, 20);
    const second = mergeLastChange(first, 20, 10);
    expect(second).toBeUndefined();
  });

  it("returns undefined when a single patch has equal previous and next values", () => {
    expect(mergeLastChange(undefined, 10, 10)).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test packages/core/src/grid/last-change.test.ts`

Expected: FAIL — module `./last-change` does not exist.

- [ ] **Step 3: Implement the helpers**

Create `packages/core/src/grid/last-change.ts`:

```ts
import type { LastChange, PatchChangeDirection } from "../live/patch";

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export const computeChangeDirection = (
  previousValue: unknown,
  value: unknown,
): PatchChangeDirection => {
  if (!isFiniteNumber(previousValue) || !isFiniteNumber(value)) return "neutral";
  if (value > previousValue) return "up";
  if (value < previousValue) return "down";
  return "neutral";
};

/**
 * Coalesced net-change rule (ADR-0003 / design §5 Phase 13b):
 * the net change of a burst is the *first* patch's previousValue vs the *last*
 * patch's value. When the net previous and next values are equal (Object.is),
 * the burst produced no visible change and no flash should be shown — returns
 * `undefined` so the caller clears the ledger entry.
 */
export const mergeLastChange = (
  existing: LastChange | undefined,
  patchPreviousValue: unknown,
  patchValue: unknown,
): LastChange | undefined => {
  const previousValue = existing?.previousValue ?? patchPreviousValue;
  const value = patchValue;
  if (Object.is(previousValue, value)) return undefined;
  return { previousValue, value, direction: computeChangeDirection(previousValue, value) };
};
```

- [ ] **Step 4: Export from the core barrel**

In `packages/core/src/index.ts`, add next to the other `./grid/...` exports (e.g. after the `GridDiagnosticEvent` export at `:95`):

```ts
export { computeChangeDirection, mergeLastChange } from "./grid/last-change";
```

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test packages/core/src/grid/last-change.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(core): add computeChangeDirection and mergeLastChange net-change helpers"`

---

### Task 3: `LiveBackpressureEvent` channel type

**Files:**

- Modify: `packages/core/src/grid/events.ts` (append after `DetailExpansionChangeEvent`, `:95`)
- Modify: `packages/core/src/grid/grid-api.ts` (imports `:15-28`; `events` block `:79-91`; `GridApi` methods)
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Add the event type**

In `packages/core/src/grid/events.ts`, after the `DetailExpansionChangeEvent` interface (ends `:95`):

```ts
export interface LiveBackpressureEvent {
  /** Why the patch queue shed its buffer; mirrors the diagnostic reason. */
  reason: "patch-queue-overwhelmed";
  /** Patch counts at the moment the queue shed its buffer. */
  rawCount: number;
  coalescedCount: number;
  structuralCount: number;
}
```

- [ ] **Step 2: Surface on `GridApi`**

In `packages/core/src/grid/grid-api.ts`, add `LiveBackpressureEvent` to the type import from `./events` (`:15-28`):

```ts
import type {
  GridWarningEvent,
  AggregationsChangeEvent,
  DetailExpansionChangeEvent,
  GroupByChangeEvent,
  GroupExpansionChangeEvent,
  GridScrollEvent,
  KeyModifiers,
  LiveBackpressureEvent,
  Observable,
  RowClickEvent,
  RowFocusEvent,
  SelectionChangeEvent,
  SortChangeEvent,
} from "./events";
```

Add `LastChange` to the existing import from `../live/patch` (add the import if absent — `grid-api.ts` does not yet import from `../live/patch`):

```ts
import type { LastChange } from "../live/patch";
```

In the `events` object (`:79-91`), add after `detailExpansionChange`:

```ts
    liveBackpressure: Observable<LiveBackpressureEvent>;
```

In the `GridApi` method list, add `getLastChange` next to the other read accessors (after `getFormattedCellValue` at `:77`):

```ts
  getLastChange(rowId: string, columnId: string): LastChange | undefined;
```

- [ ] **Step 3: Export the event type**

In `packages/core/src/index.ts`, add `LiveBackpressureEvent` to the existing `export type { ... } from "./grid/events";` group (find it by searching for `DetailExpansionChangeEvent`):

```ts
// alongside the existing events export
export type { LiveBackpressureEvent } from "./grid/events";
```

(If the events are re-exported in one block, append `LiveBackpressureEvent` to that block instead of a second statement.)

- [ ] **Step 4: Typecheck — verify FAIL**

Run: `bun run typecheck`

Expected: FAIL — `create-grid.ts` does not yet provide `getLastChange` or `events.liveBackpressure`, so the `GridApi` implementation is incomplete. This is the failing checkpoint; Task 4 makes it pass.

- [ ] **Step 5: Commit the type surface**

`git commit -am "feat(core): add LiveBackpressureEvent and getLastChange to GridApi surface"`

---

### Task 4: Populate the lastChange ledger + emit `liveBackpressure` in `createGrid`

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts`
  - imports: `Patch, PatchObserver` from `../live/patch` (`:19`)
  - channel declarations near `:484-507`
  - `applyPatchToCache` `:1193-1285`
  - patch-queue `onDiagnostic` `:1181`
  - view-query change clear point: `clearMeasuredRenderRowHeights()` site in `setViewQuery` `:1402`
  - `getCellValue`/read accessors `:1695-1721`
  - `events` block `:1722-1734`
  - `destroy` `:2241-2261`
- Modify: `packages/core/src/grid/create-grid.patches.test.ts`

- [ ] **Step 1: Write failing integration tests**

Add to `packages/core/src/grid/create-grid.patches.test.ts` (it already imports `InMemoryAdapter`, `createManualScheduler`, `createGrid`, `vi`, and defines `initial`, `makeAdapter`, `drain`):

```ts
import type { LiveBackpressureEvent } from "./events";

describe("createGrid lastChange ledger", () => {
  it("records direction-aware lastChange for a cell-update patch", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // initial row "5" has amount 5; bump it to 42 -> "up".
    const next = initial.map((r) => (r.id === "5" ? { ...r, amount: 42 } : r));
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("5", "amount")).toEqual({
      previousValue: 5,
      value: 42,
      direction: "up",
    });
    grid.destroy();
  });

  it("coalesces a burst to first-previous vs last-value (10->20->30 is one up)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Two setData calls within one frame coalesce in the patch queue.
    adapter.setData(initial.map((r) => (r.id === "3" ? { ...r, amount: 100 } : r)));
    adapter.setData(initial.map((r) => (r.id === "3" ? { ...r, amount: 200 } : r)));
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("3", "amount")).toEqual({
      previousValue: 3,
      value: 200,
      direction: "up",
    });
    grid.destroy();
  });

  it("clears lastChange when a coalesced burst nets no change (10->20->10)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "4" ? { ...r, amount: 999 } : r)));
    adapter.setData(initial.map((r) => (r.id === "4" ? { ...r, amount: 4 } : r)));
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("4", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("emits liveBackpressure when the patch queue is overwhelmed", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      patchQueue: { maxStructuralPerTick: 1 },
    });
    const events: LiveBackpressureEvent[] = [];
    grid.events.liveBackpressure.subscribe((event) => events.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      { kind: "row-insert", rowId: "200", row: { id: "200", amount: 200, status: "open" }, index: 0 },
      { kind: "row-insert", rowId: "201", row: { id: "201", amount: 201, status: "open" }, index: 1 },
    ]);
    await drain(scheduler);

    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBe("patch-queue-overwhelmed");
    grid.destroy();
  });

  it("clears lastChange for a row on row-delete", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "2" ? { ...r, amount: 77 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("2", "amount")).toBeDefined();

    adapter.setData(initial.filter((r) => r.id !== "2"));
    await drain(scheduler);
    expect(grid.getLastChange("2", "amount")).toBeUndefined();
    grid.destroy();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test packages/core/src/grid/create-grid.patches.test.ts`

Expected: FAIL — `grid.getLastChange` and `grid.events.liveBackpressure` do not exist.

- [ ] **Step 3: Add the ledger + channel declarations**

In `packages/core/src/grid/create-grid.ts`, add the import (`:19` already imports `Patch, PatchObserver`; add `LastChange`):

```ts
import type { LastChange, Patch, PatchObserver } from "../live/patch";
```

Add to the channel/imports area near the other channels (`:484-507`). First add the channel import alongside the existing event-type imports near the top of the file, then declare the channel and ledger:

```ts
  const liveBackpressureChannel = createChannel<LiveBackpressureEvent>();
  // Transient per-(rowId, field) live-update delta ledger. Never serialized.
  const lastChangeByCell = new Map<string, LastChange>();
  const lastChangeKey = (rowId: string, field: string): string => `${rowId}|${field}`;
```

Add the `mergeLastChange` import from `./last-change`:

```ts
import { mergeLastChange } from "./last-change";
```

Add the `LiveBackpressureEvent` to the existing `./events` type import block.

- [ ] **Step 4: Record lastChange on cell-update and row-update flush**

In `applyPatchToCache`, in the `cell-update` branch, inside the `if (touchedRow)` block (`:1213-1215`), after the `notifyRow` call, merge the ledger:

```ts
      if (touchedRow) {
        const key = lastChangeKey(patch.rowId, patch.field);
        const merged = mergeLastChange(lastChangeByCell.get(key), patch.previousValue, patch.value);
        if (merged === undefined) lastChangeByCell.delete(key);
        else lastChangeByCell.set(key, merged);
        subscriptionsStore.notifyCell(patch.rowId, patch.field);
        subscriptionsStore.notifyRow(patch.rowId);
      } else {
```

In the `row-update` branch, where changed fields are diffed (`:1247-1255`), record a per-field lastChange for each changed key:

```ts
      for (const key of keys) {
        if (prevRecord[key] !== newRecord[key]) {
          const cellKey = lastChangeKey(patch.rowId, key);
          const merged = mergeLastChange(
            lastChangeByCell.get(cellKey),
            prevRecord[key],
            newRecord[key],
          );
          if (merged === undefined) lastChangeByCell.delete(cellKey);
          else lastChangeByCell.set(cellKey, merged);
          subscriptionsStore.notifyCell(patch.rowId, key);
        }
      }
```

- [ ] **Step 5: Clear the ledger on row-delete and on view-query change**

In `applyPatchToCache`, in the structural-patch section, extend the existing `row-delete` handling (`:1262`) to also drop the deleted row's ledger entries. Add a helper near the ledger declaration:

```ts
  const clearLastChangeForRow = (rowId: string): void => {
    const prefix = `${rowId}|`;
    for (const key of lastChangeByCell.keys()) {
      if (key.startsWith(prefix)) lastChangeByCell.delete(key);
    }
  };
```

Then in the `row-delete` branch (alongside the existing `expandedDetail` prune at `:1262`):

```ts
    if (patch.kind === "row-delete") {
      clearLastChangeForRow(patch.rowId);
    }
    if (patch.kind === "row-delete" && expandedDetail.includes(patch.rowId)) {
      // ...existing expandedDetail prune...
```

In `setViewQuery`, at the cache-reset point (next to `clearMeasuredRenderRowHeights();` at `:1402`), clear the whole ledger — a new view is a different dataset:

```ts
    resetTotalTracking();
    clearMeasuredRenderRowHeights();
    lastChangeByCell.clear();
```

- [ ] **Step 6: Emit `liveBackpressure` from the patch-queue diagnostic**

The patch queue already emits a `patch-queue-overwhelmed` `GridDiagnosticEvent` (`patch-queue.ts:88-102`). Wire the grid's `onDiagnostic` (`create-grid.ts:1181`) to also emit the typed `liveBackpressure` event:

```ts
    onDiagnostic: (event) => {
      diagnosticChannel.emit(event);
      if (event.kind === "patch-queue-overwhelmed") {
        liveBackpressureChannel.emit({
          reason: "patch-queue-overwhelmed",
          rawCount: event.details.rawCount,
          coalescedCount: event.details.coalescedCount,
          structuralCount: event.details.structuralCount,
        });
      }
    },
```

- [ ] **Step 7: Expose `getLastChange` + the channel on the API**

Add the read accessor next to `getFormattedCellValue` (`:1714-1721`):

```ts
    getLastChange(rowId, columnId) {
      return lastChangeByCell.get(lastChangeKey(rowId, columnId));
    },
```

Add the channel to the `events` block (`:1722-1734`), after `detailExpansionChange`:

```ts
      liveBackpressure: liveBackpressureChannel.observable,
```

- [ ] **Step 8: Clear the ledger on destroy**

In `destroy` (`:2241-2261`), after `clearMeasuredRenderRowHeights();`:

```ts
      lastChangeByCell.clear();
```

- [ ] **Step 9: Run and verify PASS**

Run: `bun run test packages/core/src/grid/create-grid.patches.test.ts`

Expected: PASS.

- [ ] **Step 10: Commit**

`git commit -am "feat(core): record live-update lastChange ledger and emit liveBackpressure"`

---

### Task 5: `events.liveBackpressure` event-channel regression test

**Files:**

- Modify: `packages/core/src/grid/events.test.ts`

- [ ] **Step 1: Write failing event test**

`events.test.ts` already imports `InMemoryAdapter`, `createManualScheduler`, `createGrid`, `vi`, defines `interface Row { id: string; amount: number; name: string }`, a 2-row `rows` fixture, and `makeAdapter`. It has **no** `drain` helper, so add one at the top of the file (after the imports), then add the test in a new `describe`:

```ts
import type { PatchObserver } from "../live/patch";

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

describe("createGrid liveBackpressure event", () => {
  it("liveBackpressure emits then can be unsubscribed", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const original = adapter.subscribe?.bind(adapter);
    if (!original) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (next) => {
      observer = next;
      return original(next);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      patchQueue: { maxStructuralPerTick: 1 },
    });
    const events: unknown[] = [];
    const unsubscribe = grid.events.liveBackpressure.subscribe((event) => events.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      { kind: "row-insert", rowId: "a", row: { id: "a", amount: 1, name: "a" }, index: 0 },
      { kind: "row-insert", rowId: "b", row: { id: "b", amount: 2, name: "b" }, index: 1 },
    ]);
    await drain(scheduler);
    expect(events).toHaveLength(1);

    unsubscribe();
    observer?.onPatches?.([
      { kind: "row-insert", rowId: "c", row: { id: "c", amount: 3, name: "c" }, index: 0 },
      { kind: "row-insert", rowId: "d", row: { id: "d", amount: 4, name: "d" }, index: 1 },
    ]);
    await drain(scheduler);
    expect(events).toHaveLength(1);
    grid.destroy();
  });
});
```

- [ ] **Step 2: Run and verify FAIL (or PASS if Task 4 already satisfies it)**

Run: `bun run test packages/core/src/grid/events.test.ts`

Expected: PASS (Task 4 implemented the emission); this task is a dedicated unsubscribe-correctness regression. If it fails, the channel was not added to the `events` block — fix in `create-grid.ts`.

- [ ] **Step 3: Commit**

`git commit -am "test(core): cover liveBackpressure emission and unsubscribe"`

---

### Task 6: React — `data-hbfs-grid-cell-flash` direction-aware flash on the public cell box

**Files:**

- Modify: `packages/react/src/components/default-text-cell.tsx`
- Modify: `packages/react/src/components/default-text-cell.test.tsx`
- Modify: `packages/react/src/components/cell.tsx` (pass flash props into `DefaultTextCell` — `:156-170`)

> The flash is written to the **public `.hbfs-grid-cell` box** per T0.4. `default-text-cell.tsx` already owns the imperative cell update via `useLayoutEffect` + `api.subscribeCell` (`:40-59`). Phase 13 extends that effect: after each value update, read `api.getLastChange(rowId, columnId)` and toggle `data-hbfs-grid-cell-flash`. The flash timer is stored in a ref and cancelled on the effect cleanup (recycle/unmount) — this satisfies the T0.4 "cancel any pending flash timer on recycle" contract for the imperative cell path.

- [ ] **Step 1: Write failing component tests**

Add to `packages/react/src/components/default-text-cell.test.tsx` (reuse the file's existing render harness and `makeApi`; if it has none, mirror `cell.test.tsx:52-72`). Use fake timers:

```ts
import { act } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { LastChange } from "@hbfs-grid/core";

describe("DefaultTextCell flash", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sets data-hbfs-grid-cell-flash=up on an upward change tick then clears it", () => {
    let listener: (() => void) | undefined;
    let change: LastChange | undefined;
    const api = makeApi({
      subscribeCell: (_r, _c, l) => {
        listener = l;
        return () => {};
      },
      getFormattedCellValue: () => "42",
      getLastChange: () => change,
    });

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );

    const cell = document.querySelector(".hbfs-grid-cell") as HTMLElement;
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();

    change = { previousValue: 10, value: 42, direction: "up" };
    act(() => listener?.());
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");

    act(() => vi.advanceTimersByTime(700));
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });

  it("does not flash when getLastChange is undefined (net-zero burst)", () => {
    let listener: (() => void) | undefined;
    const api = makeApi({
      subscribeCell: (_r, _c, l) => {
        listener = l;
        return () => {};
      },
      getLastChange: () => undefined,
    });

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );

    const cell = document.querySelector(".hbfs-grid-cell") as HTMLElement;
    act(() => listener?.());
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });

  it("cancels a pending flash timer when the cell recycles to a new rowId", () => {
    let listener: (() => void) | undefined;
    const api = makeApi({
      subscribeCell: (_r, _c, l) => {
        listener = l;
        return () => {};
      },
      getLastChange: () => ({ previousValue: 10, value: 42, direction: "up" }),
    });

    const { rerender } = render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );
    act(() => listener?.());
    const cell = document.querySelector(".hbfs-grid-cell") as HTMLElement;
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");

    // Recycle this pooled node to a different rowId before the flash timer fires.
    rerender(
      <DefaultTextCell
        api={api}
        rowId="r2"
        columnId="amount"
        columnType="number"
        crossField={false}
        ariaColIndex={1}
        ariaSelected={false}
        ariaCurrent={false}
        className="hbfs-grid-cell"
        dataFocused={false}
        interactions={{}}
      />,
    );
    // The stale flash attribute must be gone after recycle.
    expect(cell.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
  });
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test packages/react/src/components/default-text-cell.test.tsx`

Expected: FAIL — no flash attribute is written, and `getLastChange` is not on the test `makeApi` (extend the helper to allow the override; `makeApi` already spreads `overrides`).

- [ ] **Step 3: Implement the flash effect**

In `packages/react/src/components/default-text-cell.tsx`, add a flash timer ref and extend the layout effect (`:37-59`). The flash duration is read from a CSS-var-backed constant; default 600ms:

```ts
const FLASH_DURATION_MS = 600;

// inside the component, alongside textNodeRef:
const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

const clearFlash = (element: HTMLElement) => {
  if (flashTimerRef.current !== null) {
    clearTimeout(flashTimerRef.current);
    flashTimerRef.current = null;
  }
  element.removeAttribute("data-hbfs-grid-cell-flash");
};

useLayoutEffect(() => {
  const element = ref.current;
  if (!element) return;
  let textNode = textNodeRef.current;
  if (!textNode || textNode.parentNode !== element) {
    textNode = document.createTextNode("");
    element.textContent = "";
    element.append(textNode);
    textNodeRef.current = textNode;
  }

  const update = () => {
    textNode.nodeValue = api.getFormattedCellValue(rowId, columnId);
    const change = api.getLastChange(rowId, columnId);
    if (change === undefined) return;
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
    element.setAttribute("data-hbfs-grid-cell-flash", change.direction);
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      element.removeAttribute("data-hbfs-grid-cell-flash");
    }, FLASH_DURATION_MS);
  };
  update();

  const unsubscribe = crossField
    ? api.subscribeRow(rowId, update)
    : api.subscribeCell(rowId, columnId, update);

  return () => {
    unsubscribe();
    clearFlash(element);
  };
}, [api, rowId, columnId, crossField]);
```

> Note: the initial `update()` on mount runs `getLastChange`, but for a freshly-mounted cell the ledger entry is the one that triggered this mount only when the row was already in view; a pooled node recycling to a new `rowId` re-runs the effect (deps include `rowId`), whose cleanup `clearFlash` removes any stale attribute first — exactly the recycle-cancel guarantee. The initial mount of a brand-new on-screen cell will reflect the current ledger entry, which is the intended "flash the latest change" behavior for cells scrolled into view mid-burst.

- [ ] **Step 4: Thread `getLastChange` into the custom/registered `RenderContext` (cell.tsx)**

In `packages/react/src/components/cell.tsx`, in `getRenderData` (`:91-112`), add `lastChange` to the returned `ctx` (the `RenderContext` type gains the field in Task 7):

```ts
      ctx: {
        locale: "en-US",
        messages: {},
        now: () => Date.now(),
        gridApi: api,
        lastChange: api.getLastChange(rowId, column.id),
        isFocused:
          snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell.columnId === column.id,
        isSelected,
        isInRangeSelection,
      },
```

> The `locale`/`messages` hardcoding is the T0.6 bug owned by Phase 10's i18n work — leave it as-is here; only add `lastChange`.

- [ ] **Step 5: Run and verify PASS**

Run: `bun run test packages/react/src/components/default-text-cell.test.tsx packages/react/src/components/cell.test.tsx`

Expected: PASS.

- [ ] **Step 6: Commit**

`git commit -am "feat(react): flash cells direction-aware via data-hbfs-grid-cell-flash on live updates"`

---

### Task 7: `RenderContext.lastChange` type + cell render-context test

**Files:**

- Modify: `packages/react/src/types/hbfs-grid-props.ts` (`RenderContext` `:16-21`)
- Modify: `packages/react/src/components/cell.test.tsx`

- [ ] **Step 1: Write failing render-context test**

Add to `packages/react/src/components/cell.test.tsx` (it already renders `Cell` with a custom renderer column and a `makeApi`):

```ts
it("threads lastChange into the custom renderer RenderContext", () => {
  const seen: Array<unknown> = [];
  const api = makeApi({
    getLastChange: () => ({ previousValue: 5, value: 12, direction: "up" as const }),
  });
  const column: NormalizedColumn<Row> = {
    kind: "view-only",
    id: "amount",
    copyable: true,
    overlay: {
      id: "amount",
      type: "custom",
      renderCell: ({ ctx }: CellRendererProps<Row>) => {
        seen.push(ctx.lastChange);
        return <span>x</span>;
      },
    },
  };
  render(
    <HBFSGridProvider api={api}>
      <Cell
        api={api}
        rowId="r1"
        row={row}
        column={column}
        snapshot={makeSnapshot()}
        ariaColIndex={1}
        interactions={{} as GridInteractionHandlers}
        rangeMembershipPredicates={[] as RangeMembershipPredicate[]}
      />
    </HBFSGridProvider>,
  );
  expect(seen[0]).toEqual({ previousValue: 5, value: 12, direction: "up" });
});
```

> Confirm `CellRendererProps` exposes `ctx`. If the existing custom-renderer test in this file uses a slightly different column/overlay shape, copy that exact shape and only add the `seen.push(ctx.lastChange)` assertion. Record any structural deviation in the gaps list.

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test packages/react/src/components/cell.test.tsx`

Expected: FAIL — `ctx.lastChange` is `undefined` typed off `RenderContext` (type error or assertion mismatch) because `RenderContext` has no `lastChange` field yet.

- [ ] **Step 3: Add `lastChange` to `RenderContext`**

In `packages/react/src/types/hbfs-grid-props.ts`, add `LastChange` to the `@hbfs-grid/core` import (`:1-12`):

```ts
import type {
  Adapter,
  AdapterResult,
  ColumnFilterModel,
  GridApi,
  GridError,
  GridSnapshot,
  FormatContext,
  LastChange,
  NormalizedColumn,
  PersistedGridState,
  SortClause,
} from "@hbfs-grid/core";
```

Extend `RenderContext` (`:16-21`):

```ts
export interface RenderContext<TRow> extends FormatContext {
  gridApi: GridApi<TRow>;
  /** The latest coalesced live-update delta for this cell, or undefined if none. */
  lastChange?: LastChange;
  isFocused: boolean;
  isSelected: boolean;
  isInRangeSelection: boolean;
}
```

- [ ] **Step 4: Run and verify PASS**

Run: `bun run test packages/react/src/components/cell.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -am "feat(react): expose lastChange on RenderContext"`

---

### Task 8: Themes — flash keyframes, up/down/neutral colors, reduced-motion

**Files:**

- Modify: `packages/themes/src/tokens.css` (token defaults — structural, no color)
- Modify: `packages/themes/src/light.css` (animation + colors in the light scope)
- Modify: `packages/themes/src/dark.css` (animation + colors in the dark scope)
- Modify: `packages/themes/src/theme-css.test.ts`

> Per ADR-0005, the flash *animation timing* (a structural token) lives in `tokens.css`; the up/down/neutral *colors* live in the theme scopes. The flash attribute is `data-hbfs-grid-cell-flash="up|down|neutral"` written on `.hbfs-grid-cell`.

- [ ] **Step 1: Write failing theme-CSS tests**

Add to `packages/themes/src/theme-css.test.ts` (it already has `declarationsFor` + `readThemeCss`):

```ts
it("defines the flash duration token in tokens.css and not in theme files", () => {
  const tokensCss = readThemeCss("tokens.css");
  expect(declarationsFor(tokensCss, ":where(:root)").get("--hbfs-grid-cell-flash-duration")).toBe(
    "600ms",
  );
});

it("defines up/down flash colors and a reduced-motion guard in each theme scope", () => {
  for (const file of ["light.css", "dark.css"]) {
    const css = readThemeCss(file);
    expect(css).toContain('[data-hbfs-grid-cell-flash="up"]');
    expect(css).toContain('[data-hbfs-grid-cell-flash="down"]');
    expect(css).toContain("@keyframes");
    expect(css).toContain("prefers-reduced-motion");
  }
});
```

- [ ] **Step 2: Run and verify FAIL**

Run: `bun run test packages/themes/src/theme-css.test.ts`

Expected: FAIL — no flash tokens/keyframes exist.

- [ ] **Step 3: Add the flash duration token**

In `packages/themes/src/tokens.css`, inside the `:where(:root)` block (after `--hbfs-grid-numeric-font-variant`, `:40`):

```css
  --hbfs-grid-cell-flash-duration: 600ms;
```

- [ ] **Step 4: Add light-theme flash colors + keyframes + reduced-motion**

Append to `packages/themes/src/light.css`:

```css
@keyframes hbfs-grid-cell-flash-up-light {
  from {
    background-color: color-mix(in srgb, var(--hbfs-grid-tone-success-bg) 70%, transparent);
  }
  to {
    background-color: transparent;
  }
}

@keyframes hbfs-grid-cell-flash-down-light {
  from {
    background-color: color-mix(in srgb, var(--hbfs-grid-tone-danger-bg) 70%, transparent);
  }
  to {
    background-color: transparent;
  }
}

@keyframes hbfs-grid-cell-flash-neutral-light {
  from {
    background-color: color-mix(in srgb, var(--hbfs-grid-color-accent) 30%, transparent);
  }
  to {
    background-color: transparent;
  }
}

:where([data-hbfs-grid-theme="light"] .hbfs-grid-cell[data-hbfs-grid-cell-flash="up"]) {
  animation: hbfs-grid-cell-flash-up-light var(--hbfs-grid-cell-flash-duration) ease-out;
}

:where([data-hbfs-grid-theme="light"] .hbfs-grid-cell[data-hbfs-grid-cell-flash="down"]) {
  animation: hbfs-grid-cell-flash-down-light var(--hbfs-grid-cell-flash-duration) ease-out;
}

:where([data-hbfs-grid-theme="light"] .hbfs-grid-cell[data-hbfs-grid-cell-flash="neutral"]) {
  animation: hbfs-grid-cell-flash-neutral-light var(--hbfs-grid-cell-flash-duration) ease-out;
}

@media (prefers-reduced-motion: reduce) {
  :where([data-hbfs-grid-theme="light"] .hbfs-grid-cell[data-hbfs-grid-cell-flash]) {
    animation: none;
  }
}
```

- [ ] **Step 5: Add dark-theme flash colors + keyframes + reduced-motion**

Append the same block to `packages/themes/src/dark.css`, replacing `light` with `dark` in the `@keyframes` names, the `data-hbfs-grid-theme="dark"` selector scope, and the `hbfs-grid-cell-flash-*-dark` animation references.

- [ ] **Step 6: Run and verify PASS**

Run: `bun run test packages/themes/src/theme-css.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit**

`git commit -am "feat(themes): add direction-aware cell flash animations with reduced-motion guard"`

---

### Task 9: Example ticker + "catching up" indicator + docs section

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Modify: `docs/plans/INDEX.md`
- Create: `docs/live-updates.md` *(per-phase docs section; Phase 21 folds it into the Astro site)*

- [ ] **Step 1: Add a ticker control + backpressure indicator to the example**

In `apps/examples/src/basic.tsx`, add a ref-tracked interval that calls `adapter.setData` with mutated `amount` values on a subset of visible rows, plus a `liveBackpressure` subscription that toggles a "Catching up…" indicator. Add to the component body (near the existing `useEffect` blocks, after `:242`):

```tsx
  const [ticking, setTicking] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);

  useEffect(() => {
    const unsubscribe = api.events.liveBackpressure.subscribe(() => {
      setCatchingUp(true);
      window.setTimeout(() => setCatchingUp(false), 800);
    });
    return unsubscribe;
  }, [api]);

  useEffect(() => {
    if (!ticking) return;
    const interval = window.setInterval(() => {
      const visibleIds = api.getSnapshot().rowIdByIndex.slice(0, 12);
      let next = rowsRef.current;
      for (const rowId of visibleIds) {
        const current = next.find((row) => row.id === rowId);
        if (!current) continue;
        const delta = Math.round((Math.random() - 0.5) * 200) / 100;
        next = replaceRow(next, current.id, {
          amount: Math.round((current.amount + delta) * 100) / 100,
        });
      }
      rowsRef.current = next;
      adapter.setData(next);
    }, 250);
    return () => window.clearInterval(interval);
  }, [ticking, api, adapter]);
```

Add the controls into the example toolbar (next to the "Patch random cell" button, before `</div>` at `:315`):

```tsx
        <button type="button" onClick={() => setTicking((value) => !value)}>
          {ticking ? "Stop ticker" : "Start ticker"}
        </button>
        <span aria-live="polite" data-testid="catching-up">
          {catchingUp ? "Catching up…" : ""}
        </span>
```

- [ ] **Step 2: Write the docs section**

Create `docs/live-updates.md`:

```md
# Live updates

hbfs-grid applies adapter patches on an animation-frame batch. Cell updates coalesce
per `(rowId, field)`; structural patches (`row-insert | row-delete | row-move`)
preserve order and never silently reorder rows — the adapter is authoritative
(ADR-0003).

## Flash on change

When a cell value changes via a patch, `@hbfs-grid/react` writes a
`data-hbfs-grid-cell-flash="up" | "down" | "neutral"` attribute on the public
`.hbfs-grid-cell` box. `@hbfs-grid/themes` animates it (up = success tone, down = danger
tone) and disables the animation under `prefers-reduced-motion`. The direction is
the *net* change of a coalesced burst: `10 → 20 → 10` produces no flash, while
`10 → 20 → 30` produces a single "up" flash.

Read the same delta programmatically:

```ts
const change = api.getLastChange(rowId, "amount");
// { previousValue: 10, value: 30, direction: "up" } | undefined
```

Custom and registered cell renderers receive it on `ctx.lastChange`.

## Backpressure

Under extreme load the patch queue sheds its buffer and asks the adapter to
refetch. Subscribe to `api.events.liveBackpressure` to show a "catching up"
indicator while the grid re-syncs.

## Deferred (v2)

Editing / `writeCells`, undo/redo, presence, and fine-grained in-place patching
of grouped views are out of scope — grouped views refetch on patch (ADR-0007).
```

- [ ] **Step 3: Update the roadmap index**

In `docs/plans/INDEX.md`, set the Phase 13 status line (`:315`) plan-file link to this plan, and tick the "plan written" box in the status table (`:45`).

- [ ] **Step 4: Commit**

`git commit -am "docs(examples): add live-update ticker, backpressure indicator, and docs section"`

---

### Task 10: Playwright + axe browser coverage

**Files:**

- Create: `apps/examples/tests/hbfs-grid-live-flash.spec.ts`
- Modify: `apps/examples/tests/hbfs-grid-a11y.spec.ts`

- [ ] **Step 1: Write the flash Playwright spec**

Create `apps/examples/tests/hbfs-grid-live-flash.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("a patched cell receives a direction-aware flash attribute that clears", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();

  const cell = page.locator('[role="row"][aria-rowindex="2"] [data-hbfs-grid-column-id="amount"]');
  await expect(cell).toBeVisible();
  const before = Number((await cell.textContent())?.replace(/[^0-9.-]/g, "") ?? "0");

  await page.evaluate((next) => {
    (window as unknown as { patchRow: (id: string, u: Record<string, unknown>) => void }).patchRow(
      "0",
      { amount: next },
    );
  }, before + 100);

  await expect(cell).toHaveAttribute("data-hbfs-grid-cell-flash", "up");
  // The flash clears after the themed duration (600ms) + a margin.
  await expect(cell).not.toHaveAttribute("data-hbfs-grid-cell-flash", /.*/, { timeout: 2_000 });
});

test("the ticker drives repeated flashes without crashing the grid", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[role="grid"]')).toBeVisible();
  await page.getByRole("button", { name: "Start ticker" }).click();
  await expect(page.locator("[data-hbfs-grid-cell-flash]").first()).toBeVisible({ timeout: 3_000 });
  await page.getByRole("button", { name: "Stop ticker" }).click();
  await expect(page.locator('[role="grid"]')).toBeVisible();
});
```

- [ ] **Step 2: Add an axe scan during ticking**

Append to `apps/examples/tests/hbfs-grid-a11y.spec.ts` (it already has `import AxeBuilder from "@axe-core/playwright";` and uses `new AxeBuilder({ page }).analyze()`):

```ts
test("no axe violations while the live ticker runs", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();
  await page.getByRole("button", { name: "Start ticker" }).click();
  await page.waitForTimeout(600);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await page.getByRole("button", { name: "Stop ticker" }).click();
});
```

- [ ] **Step 3: Run and verify FAIL before, PASS after**

Run: `bun run test:browser --grep flash`

Expected before the React/themes work in this branch is on the example: FAIL. After Tasks 6–9 land and the example ticker exists: re-run and expect PASS.

Run: `bun run test:browser --grep "ticker runs"`

Expected: PASS.

- [ ] **Step 4: Commit**

`git commit -am "test(examples): cover live-update flash and ticker accessibility in Playwright"`

---

### Task 11: Changeset + final verification

**Files:**

- Create: `.changeset/<generated>.md` via `bun run changeset`

- [ ] **Step 1: Add a Changeset**

Run: `bun run changeset`

Select `@hbfs-grid/core`, `@hbfs-grid/react`, and `@hbfs-grid/themes` as **minor** (new public API: `getLastChange`, `events.liveBackpressure`, `RenderContext.lastChange`, `data-hbfs-grid-cell-flash` styling). Summary:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/themes": minor
---

Live updates: surface coalesced per-cell `lastChange { previousValue, value, direction }`
via `GridApi.getLastChange` and `RenderContext.lastChange`, add `events.liveBackpressure`,
and flash changed cells (`data-hbfs-grid-cell-flash="up|down|neutral"`) with reduced-motion-aware
theme animations.
```

- [ ] **Step 2: Final verification**

Run:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep flash
```

Expected: all PASS.

- [ ] **Step 3: Commit**

`git commit -am "chore: changeset for live-update flash and lastChange APIs"`

---

## Final Verification

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser --grep flash
bun run test:browser --grep "ticker runs"
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS
- `bun run typecheck`: PASS
- `bun run test`: PASS (core `last-change`, `create-grid.patches`, `events`; react `default-text-cell`, `cell`; themes `theme-css`)
- `bun run test:browser`: PASS

## Phase 13 Self-Review Notes

- **Pipeline reuse:** The patch queue, RAF batching, cell coalescing, structural ordering, grouped-view invalidate-only (`in-memory-adapter.ts:208-213`), and `setData` patch emission already exist. Phase 13 adds no new patch-application path — it observes the existing flush and records deltas. The plan does **not** re-implement any of those.
- **T0.3 consumed, not owned:** Selection prune-on-delete, focus-follows-rowId, and `selectionChange.source` `'patch'`/`'view-change'` are Phase 12's deliverables. This plan does not touch selection or focus state; the only delete-time work is the per-row `lastChange` ledger clear (Task 4 Step 5) and the per-cell flash-timer cancel on recycle (Task 6 Step 3), both independent of selection.
- **T0.4 consumed, not owned:** The host/box split and composer scaffolding are Phase 10's deliverables. The flash *value* and *coalesced suppression* are Phase 13's; they ride the public `.hbfs-grid-cell` box via `data-hbfs-grid-cell-flash`, never the positioner host. The plan flags the integration seam (Task 6 preamble) so the flash logic lands in Phase 10's composer module if it exists.
- **Net-change rule:** `mergeLastChange` keeps the first `previousValue` and last `value`; equal net values clear the entry (`10→20→10` → no flash; `10→20→30` → single "up"), matching design §5 Phase 13 edge (b). Verified by `last-change.test.ts` and `create-grid.patches.test.ts`.
- **Recycle safety:** The cell flash timer is stored in a ref cleared in the layout-effect cleanup (deps include `rowId`), so an index-keyed pooled node (`row-pool.tsx:319`) never flashes for the wrong rowId — design §5 Phase 13 edge (c).
- **Message keys:** Phase 13 introduces no new *core message catalog* keys — the "Catching up…" copy is example/base-ui-side UI text, not a `HBFSGridMessageKey`. The DoD "register new message keys" item is therefore satisfied vacuously (no new core keys); recorded explicitly here so a reviewer does not expect a catalog change.
- **No placeholders:** every step shows real code keyed to verified file/line anchors. Remaining uncertainties (test-fixture reuse in `events.test.ts`, the exact custom-renderer column shape in `cell.test.tsx`, the `AxeBuilder` import form, and whether Phase 10 has extracted a standalone composer module) are surfaced in the RETURN gaps list rather than left as in-plan placeholders.
