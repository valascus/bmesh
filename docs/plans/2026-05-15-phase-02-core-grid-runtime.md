# Phase 2 — Core Grid Runtime

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

## Goal

Ship `createGrid({ adapter, columns, initialState, ... }) → GridApi<TRow>`: a framework-agnostic grid runtime that drives the Phase 1 `Adapter` contract end-to-end. After this phase, the headless grid can be programmatically constructed, driven (filter/sort/group/scroll), observed (snapshot + per-cell + viewport + events), patched (live updates with coalescing and sparse-cache structural handling), and torn down — all without React, DOM, or visual rendering.

## Architecture

- Respect ADR-0001: keep `@hbfs-grid/core` framework-agnostic. No DOM, no React, no browser globals are imported at module load. A `Scheduler` abstraction allows the runtime to schedule frame and timer work without depending on `requestAnimationFrame`/`setTimeout` directly; a default scheduler exposes those when present.
- Respect ADR-0002 (and its Phase 2 Refinements): the grid is a pull-model consumer of `Adapter`; the range planner is selected by `(pagination + totalCount)`; the query state machine preserves `lastGood` on `error`/`refreshing`; aborts caused by query supersession are transparent; `gridApi.invalidate()` and `gridApi.refetch()` are first-class.
- Respect ADR-0003: live updates flow through a single patch queue, coalesced by `(rowId, field)` for `cell-update`, never coalesced for structural patches; `onInvalidate` wins over co-emitted patches.
- Respect ADR-0006: surface `events.rowClick`, `events.rowFocus`, `events.scroll`, plus imperative `scrollToRow`, `focusRow`, `highlight`, `clearHighlight`. These are zero-cost when no subscriber is attached.
- Respect ADR-0008: `Adapter.columns` is the schema authority; the grid declares a single `columns` array of `ColumnOverlay` entries; normalization runs at construction; saved state referencing View-only Columns is rejected.
- Respect ADR-0009: introduce the generic `ColumnOverlay` type in `@hbfs-grid/core` carrying `formatValue` and per-type display config; the React-specific `renderCell` extension lands in Phase 3 (`@hbfs-grid/react`).
- Phase 2 incremental cursor mode is forward-only. The runtime stores `prevCursor` returned by adapters, but it does not issue backward cursor requests until a later phase with explicit restore/back-walk safeguards.

## Tech Stack

- Package: `packages/core`
- Language: TypeScript strict mode (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- Tests: Vitest with `environment: "node"` for core tests.
- Coverage target: greater than 90 % statements on `src/grid/**`.
- Build: `tsdown` (must learn to also build `src/testing/index.ts` so `@hbfs-grid/core/testing` ships).
- Public subpath export: `@hbfs-grid/core/testing` for the manual scheduler.

## Required Sub-Skill

If the superpowers workflow is available, use `executing-plans` (or `subagent-driven-development` for fresh-context per task). If it is not available, execute the steps directly while preserving TDD and commit discipline.

## Required Reading

- `CONTEXT.md`
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md` (especially the Phase 2 Refinements)
- `docs/adr/0003-live-updates-via-mixed-patches-server-authoritative.md`
- `docs/adr/0004-renderer-mode-abstraction.md`
- `docs/adr/0006-multi-grid-coordination-via-external-package.md`
- `docs/adr/0008-column-ownership-schema-vs-view.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-15-phase-01-core-types-in-memory-adapter.md`

## Public API Scope

Add to `@hbfs-grid/core`'s public surface (from `src/index.ts`):

- `createGrid<TRow>(options: CreateGridOptions<TRow>) → GridApi<TRow>` (throws `GridConfigError` on fatal configuration validation)
- `GridConfigError` class (extends `Error`, carries a typed `GridError` on `.gridError`)
- Types: `GridApi`, `GridSnapshot`, `GridQueryState`, `LastGoodSnapshot`, `CreateGridOptions`, `ColumnOverlay`, `NormalizedColumn`, `ViewportState`, `ColumnLayoutState`, `Scheduler`, `Observable`, `RowClickEvent`, `RowFocusEvent`, `GridScrollEvent`, `GridDiagnosticEvent`, `ScrollToRowOptions`, `FormatContext`.
- Functions: `createDefaultScheduler()`, `canonicalizeQuery()`, `canonicalizeViewQuery()`, `canonicalizeRange()`, `validateSerializableValue()`, `normalizeColumns()`, `defaultFormatValue()`. (`selectPlanner` / `planRanges` / `computeTotalForScrollExtent` / `computeVisibleRange` / `computeColumnLayout` stay internal — used by `createGrid` only.)
- `defaultFormatValue` lives in `@hbfs-grid/core` because ADR-0009 reserves human-readable string formatting for paths the React shell does not own (ARIA, copy-as-TSV, Excel display formatting, future non-React shells). The React renderer imports it; it never reaches back into the shell.
- Update: `GridErrorKind` adds `"lifecycle"`.

Add a new subpath `@hbfs-grid/core/testing` exporting:

- `createManualScheduler() → ManualScheduler` (with `tick()`, `advance(ms)`, `pendingFrameCount()`, `pendingTimerCount()`).

## File Layout

```text
packages/core/src/
├── adapter/
│   └── errors.ts                            # MODIFY: add "lifecycle" to GridErrorKind
├── grid/                                     # NEW
│   ├── scheduler.ts                          # Scheduler interface + createDefaultScheduler
│   ├── query-key.ts                          # canonical serialization + validation
│   ├── column-overlay.ts                     # generic ColumnOverlay type + FormatContext
│   ├── column-normalization.ts               # normalize adapter + overlays + view-only
│   ├── column-layout.ts                      # visible/hidden/order/pinned/width derivation
│   ├── row-cache.ts                          # bounded cache (LRU and no-evict modes)
│   ├── range-planner.ts                      # random-access vs incremental-window
│   ├── viewport.ts                           # fixed-height viewport math
│   ├── grid-state-machine.ts                 # GridQueryState transitions + lastGood
│   ├── highlights.ts                         # highlight Map + inverse index
│   ├── patch-queue.ts                        # coalescing + structural sparse-cache policy
│   ├── subscriptions.ts                      # subscribe/getSnapshot + per-cell + viewport
│   ├── events.ts                             # per-channel Observable<T>
│   ├── diagnostic.ts                         # diagnostic event types
│   ├── grid-snapshot.ts                      # GridSnapshot shape + builder
│   ├── grid-api.ts                           # GridApi interface
│   └── create-grid.ts                        # createGrid factory + lifecycle
├── testing/
│   ├── adapter-contract.ts                   # existing
│   ├── manual-scheduler.ts                   # NEW
│   └── index.ts                              # NEW: re-export adapter-contract + manual-scheduler
└── index.ts                                  # MODIFY: export new public surface
```

Tests live beside the modules they verify (`*.test.ts`). Integration tests for the end-to-end `createGrid` lifecycle live at `packages/core/src/grid/create-grid.test.ts`.

Workspace updates outside `packages/core/src`:

- `packages/core/package.json`: add `./testing` to `exports`; teach the `build` script to compile both `src/index.ts` and `src/testing/index.ts`.
- `tsdown.config.ts`: extend per-package entry detection so the core package emits a second bundle for `src/testing/index.ts`.

## Type Design

### Scheduler

```ts
export interface Scheduler {
  scheduleFrame(task: () => void): () => void;
  scheduleAfter(delayMs: number, task: () => void): () => void;
  now(): number;
}
```

Default: prefers `globalThis.requestAnimationFrame` (with `cancelAnimationFrame`), falls back to a 16 ms `setTimeout`. `now()` prefers `globalThis.performance.now()`, falls back to `Date.now()`.

### Observable channel

```ts
export interface Observable<T> {
  subscribe(listener: (event: T) => void): () => void;
}
```

A minimal `createChannel<T>()` factory returns `{ observable: Observable<T>; emit(event: T): void; hasSubscribers(): boolean }`. `hasSubscribers()` is used to short-circuit DOM-side notify calls (ADR-0006 zero-cost requirement).

### ColumnOverlay

```ts
export interface ColumnOverlay<TRow> {
  id: string;

  // Schema-overlay case: id matches an Adapter Schema Column.
  header?: string;
  /** Initial default only — seeds GridState.columns.widths if initialState omits it. Runtime mutations write to GridState. */
  width?: number;
  /** Initial default only — seeds GridState.columns.pinned if initialState omits it. Runtime mutations write to GridState. */
  pinned?: "start" | "end";
  formatValue?: (
    value: unknown,
    row: TRow,
    col: NormalizedColumn<TRow>,
    ctx: FormatContext,
  ) => string;
  numberFormat?: Intl.NumberFormatOptions;
  dateFormat?: Intl.DateTimeFormatOptions;
  enumLabels?: Record<string, string>;
  booleanLabels?: { true: string; false: string };

  // View-only case: id does not match a Schema Column.
  // Permitted shapes — anything else fails normalization.
  type?: "actions" | "custom";
  subtype?: string;            // when type: "custom"
  actions?: readonly RowAction<TRow>[];  // when type: "actions"
  valueGetter?: ValueGetter<TRow>;       // when type: "custom"
}

export interface FormatContext {
  locale: string;
  messages: Readonly<Record<string, string>>;
  now(): number;
}
```

### NormalizedColumn

```ts
export type NormalizedColumn<TRow> =
  | {
      kind: "schema";
      id: string;
      column: ColumnDef<TRow>;     // from adapter
      overlay?: ColumnOverlay<TRow>;
    }
  | {
      kind: "view-only";
      id: string;
      overlay: ColumnOverlay<TRow>; // type is "actions" or "custom" (fieldless)
    };
```

### GridQueryState

```ts
export interface LastGoodSnapshot<TRow> {
  viewQueryKey: string;
  rows: readonly TRow[];          // last rendered visible range, not whole result set
  totalCount?: number;
  fetchedAt: number;
}

export type GridQueryState<TRow> =
  | { kind: "idle" }
  | { kind: "loading"; viewQueryKey: string }
  | { kind: "success"; viewQueryKey: string; fetchedAt: number }
  | {
      kind: "refreshing";
      viewQueryKey: string;
      previousViewQueryKey?: string;
      lastGood?: LastGoodSnapshot<TRow>;
    }
  | {
      kind: "error";
      viewQueryKey: string;
      error: GridError;
      lastGood?: LastGoodSnapshot<TRow>;
    };
```

**Preservation rule for `rows` / `rowsStartIndex` / `rowIdByIndex` during `refreshing` and `error`.** Mutators that change the view query (`setFilter`, `setSort`, `applyState`, `invalidate`, `refetch`) update **only** `queryState` (transitioning to `refreshing` with `lastGood`) — they do **not** clear `snapshot.rows` / `snapshot.rowsStartIndex` / `snapshot.rowIdByIndex`. Those three fields continue to reflect the previously rendered range until the new query's first range commit replaces them in `commitSuccess`. The renderer can therefore read the same three aligned fields regardless of `queryState.kind`; `lastGood` exists for *metadata* ("the data on screen is stale, fetched at T") rather than as a parallel rendering source. `LastGoodSnapshot.rows` mirrors `snapshot.rows` at the moment the transition happened, and is preserved for restoration after a future state lifecycle (e.g. if the snapshot rows are eventually evicted from cache).

### GridSnapshot

```ts
export interface GridSnapshot<TRow> {
  queryState: GridQueryState<TRow>;
  rows: readonly TRow[];                       // rows currently rendered (visible range)
  rowsStartIndex: number;                       // absolute index of rows[0] in the materialized view
  rowIdByIndex: readonly string[];              // row ids aligned with rows; required by Phase 3 virtualization
  totalCount?: number;
  viewport: ViewportState;
  columnLayout: ColumnLayoutState<TRow>;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  pendingScrollRequest?: { id: number; rowId: string; opts?: ScrollToRowOptions };
  pendingFocusRequest?: { id: number; rowId: string; field?: string };
  selection: Selection<TRow>;
  focusedCell?: FocusedCell<TRow>;
}
```

### GridApi

```ts
export interface GridApi<TRow> {
  // useSyncExternalStore-compatible
  subscribe(listener: () => void): () => void;
  getSnapshot(): GridSnapshot<TRow>;

  // Granular subscriptions (listener is `() => void` to mirror useSyncExternalStore;
  // consumers read via getSnapshot / getCellValue / getFormattedCellValue / getRow).
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /** Fires on every patch that affects `rowId` — any field's `cell-update`, any `row-update`, or
   *  any structural patch (`row-insert`/`row-delete`/`row-move`) that touches `rowId`. Used by
   *  display-time formatters that read multiple fields of the row (e.g. an overlay `formatValue`
   *  that combines `amount` and `quantity`); subscribing only to a single `(rowId, field)` would
   *  miss patches to the *other* field that the formatter depends on. Per-cell subscribers
   *  remain the perf-friendly choice for default formatters that depend only on their own value. */
  subscribeRow(rowId: string, listener: () => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  getCellValue(rowId: string, columnId: string): unknown;
  /** Reads the cached row for `rowId`. Returns `undefined` when the row is outside the current
   *  loaded window. Used by display-time formatters that need to read other fields of the row
   *  beyond the column's own value (e.g. a custom `formatValue(value, row, …)` that combines
   *  fields). Always reads from the current cache, so cell-update patches are visible immediately
   *  without re-running React diffing. */
  getRow(rowId: string): TRow | undefined;
  /** Resolves `getCellValue` + `getRow` and runs the column's formatter (overlay `formatValue`
   *  if provided, otherwise the core `defaultFormatValue` for the schema type). Returns "" when
   *  the row is not loaded. Used by the React shell's default text cells to avoid stale-row
   *  closures, and by Phase 4 copy-as-TSV and Phase 15 Excel display mode. */
  getFormattedCellValue(rowId: string, columnId: string): string;

  events: {
    rowClick: Observable<RowClickEvent>;
    rowFocus: Observable<RowFocusEvent<TRow>>;
    scroll: Observable<GridScrollEvent>;
    diagnostic: Observable<GridDiagnosticEvent>;
  };

  // Query mutators (Phase 2 surface — grouped rendering lands in Phase 8)
  setFilter(filter?: FilterExpr<TRow>): AdapterResult<void>;
  setSort(sort?: readonly SortClause<TRow>[]): AdapterResult<void>;
  // `setGroupBy` / `setAggregations` are intentionally absent until Phase 8.
  // Phase 2 rejects non-empty `groupBy` / `aggregations` in `initialState` / `applyState`
  // with a `validation` `GridError` because the renderer cannot honor grouped results yet.

  // Column mutators
  setColumnOverlays(overlays: readonly ColumnOverlay<TRow>[]): AdapterResult<void>;
  setColumnOrder(order: readonly string[]): AdapterResult<void>;
  setColumnWidth(columnId: string, width: number): AdapterResult<void>;
  setColumnVisibility(columnId: string, visible: boolean): AdapterResult<void>;
  setColumnPinning(columnId: string, pin: "start" | "end" | null): AdapterResult<void>;

  // State + selection
  applyState(state: GridState<TRow>, opts?: { partial?: boolean }): AdapterResult<void>;
  getState(): GridState<TRow>;
  setSelection(selection: Selection<TRow>): AdapterResult<void>;

  // Lifecycle / queries
  start(): AdapterResult<void>;
  refetch(): AdapterResult<void>;
  invalidate(reason?: string): AdapterResult<void>;
  destroy(): void;

  // Viewport (shell forwards scroll/click here)
  setViewport(viewport: Partial<ViewportState>): AdapterResult<void>;

  // Imperative + headless
  scrollToRow(rowId: string, opts?: ScrollToRowOptions): AdapterResult<void>;
  focusRow(rowId: string, field?: string): AdapterResult<void>;
  highlight(rowIds: readonly string[], className: string): void;
  clearHighlight(className?: string): void;

  // Shell bridges (not public commands)
  /** @internal */ _notifyRowClick(rowId: string, modifiers: KeyModifiers): void;
  /** @internal */ _notifyRowFocus(rowId: string, source: "keyboard" | "mouse" | "api"): void;
  /** @internal */ _ackScrollRequest(id: number): void;
  /** @internal */ _ackFocusRequest(id: number): void;
}
```

### CreateGridOptions

```ts
export interface CreateGridOptions<TRow> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ColumnOverlay<TRow>[];
  initialState?: GridState<TRow>;
  enabled?: boolean;                  // default true
  locale?: string;                    // default "en-US"
  messages?: Record<string, string>;
  rowHeight?: number;                 // default 32
  prefetchRows?: number;              // default 50
  maxRowsPerRequest?: number;         // default 500
  maxCachedRanges?: number;           // default 8
  maxLoadedRows?: number;             // default unbounded for incremental, ignored for random-access
  gapPolicy?: "skeleton" | "clamp";   // default "skeleton"
  /**
   * Initial fetch range issued before the renderer reports a viewport. Used for the eager first request.
   * Default: branches on `adapter.capabilities.pagination` (not the planner mode), because an
   * incremental-window adapter may still be offset-paginated with `totalCount: "none"` and cannot
   * honor a cursor range. Defaults:
   *   - `pagination: "offset"` → `{ kind: "offset", offset: 0, limit: maxRowsPerRequest }`
   *   - `pagination: "cursor"` → `{ kind: "cursor", direction: "next", limit: maxRowsPerRequest }`
   */
  initialRange?: Range;
  /**
   * Viewport state to seed the snapshot before the renderer reports container size.
   * Default: `{ scrollTop: 0, scrollLeft: 0, containerHeight: rowHeight * 20, containerWidth: 0, rowHeight }`.
   * Used for `computeVisibleRange` before the shell calls `setViewport`.
   */
  initialViewport?: Partial<ViewportState>;
  filterDebounceMs?: number;          // default 150
  sortDebounceMs?: number;            // default 0
  scheduler?: Scheduler;              // default createDefaultScheduler()
  patchQueue?: {
    maxQueueSize?: number;            // default 10000
    maxQueueAge?: number;             // default 1000 ms
    maxStructuralPerTick?: number;    // default 1000
  };
}
```

## Implementation Plan

Each task is TDD: write the failing test, run it red, implement the minimal pass, run it green, commit. Every task ends with a `git commit`.

### Task 1: Add `"lifecycle"` to `GridErrorKind`

**Files:**

- Modify: `packages/core/src/adapter/errors.ts`
- Test: `packages/core/src/adapter/errors.test.ts`

- [ ] **Step 1: Write failing test**

```ts
import { describe, expect, it } from "vitest";
import { gridError } from "./errors";

describe("gridError", () => {
  it("accepts a lifecycle kind", () => {
    const error = gridError("lifecycle", "Grid has been destroyed.");
    expect(error.kind).toBe("lifecycle");
  });
});
```

- [ ] **Step 2: Run test, expect type error / fail**

Run: `bun run test -- --run packages/core/src/adapter/errors.test.ts`
Expected: type error on `"lifecycle"` literal — kind not assignable.

- [ ] **Step 3: Add `"lifecycle"` to `GridErrorKind` union**

Edit `errors.ts` line 1:

```ts
export type GridErrorKind = "network" | "adapter" | "validation" | "aborted" | "unknown" | "lifecycle";
```

- [ ] **Step 4: Run test, expect pass**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/adapter/errors.ts packages/core/src/adapter/errors.test.ts
git commit -m "feat(core): add lifecycle GridErrorKind for post-destroy calls"
```

### Task 2: Add `Scheduler` interface + default scheduler

**Files:**

- Create: `packages/core/src/grid/scheduler.ts`
- Test: `packages/core/src/grid/scheduler.test.ts`

- [ ] **Step 1: Write failing tests for `createDefaultScheduler`**

```ts
import { describe, expect, it, vi } from "vitest";
import { createDefaultScheduler } from "./scheduler";

describe("createDefaultScheduler", () => {
  it("schedules a frame task and runs it", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    scheduler.scheduleFrame(task);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("cancels a scheduled frame", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleFrame(task);
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(task).not.toHaveBeenCalled();
  });

  it("schedules a delayed task and cancels it", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleAfter(50, task);
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(task).not.toHaveBeenCalled();
  });

  it("returns monotonic now()", () => {
    const scheduler = createDefaultScheduler();
    const a = scheduler.now();
    const b = scheduler.now();
    expect(b).toBeGreaterThanOrEqual(a);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `scheduler.ts`**

```ts
export interface Scheduler {
  scheduleFrame(task: () => void): () => void;
  scheduleAfter(delayMs: number, task: () => void): () => void;
  now(): number;
}

const hasRaf = typeof globalThis.requestAnimationFrame === "function";

export const createDefaultScheduler = (): Scheduler => ({
  scheduleFrame(task) {
    if (hasRaf) {
      const id = globalThis.requestAnimationFrame(task);
      return () => globalThis.cancelAnimationFrame(id);
    }
    const id = setTimeout(task, 16);
    return () => clearTimeout(id);
  },
  scheduleAfter(delayMs, task) {
    const id = setTimeout(task, delayMs);
    return () => clearTimeout(id);
  },
  now() {
    if (typeof globalThis.performance?.now === "function") {
      return globalThis.performance.now();
    }
    return Date.now();
  },
});
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/scheduler.ts packages/core/src/grid/scheduler.test.ts
git commit -m "feat(core): add scheduler interface and default implementation"
```

### Task 3: Add `ManualScheduler` for tests

**Files:**

- Create: `packages/core/src/testing/manual-scheduler.ts`
- Test: `packages/core/src/testing/manual-scheduler.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it, vi } from "vitest";
import { createManualScheduler } from "./manual-scheduler";

describe("createManualScheduler", () => {
  it("tick() runs queued frame tasks", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    scheduler.scheduleFrame(task);
    expect(task).not.toHaveBeenCalled();
    scheduler.tick();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("cancel removes the frame task before tick", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleFrame(task);
    cancel();
    scheduler.tick();
    expect(task).not.toHaveBeenCalled();
  });

  it("advance(ms) fires expired timer tasks in order", () => {
    const scheduler = createManualScheduler();
    const calls: string[] = [];
    scheduler.scheduleAfter(50, () => calls.push("b"));
    scheduler.scheduleAfter(10, () => calls.push("a"));
    scheduler.advance(60);
    expect(calls).toEqual(["a", "b"]);
  });

  it("now() reflects accumulated advance()", () => {
    const scheduler = createManualScheduler();
    const start = scheduler.now();
    scheduler.advance(100);
    expect(scheduler.now() - start).toBe(100);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `manual-scheduler.ts`**

```ts
import type { Scheduler } from "../grid/scheduler";

export interface ManualScheduler extends Scheduler {
  tick(): void;
  advance(ms: number): void;
  pendingFrameCount(): number;
  pendingTimerCount(): number;
}

interface FrameTask {
  task: () => void;
  cancelled: boolean;
}

interface TimerTask {
  dueAt: number;
  task: () => void;
  cancelled: boolean;
}

export const createManualScheduler = (): ManualScheduler => {
  const frames: FrameTask[] = [];
  const timers: TimerTask[] = [];
  let virtualNow = 0;

  return {
    scheduleFrame(task) {
      const entry: FrameTask = { task, cancelled: false };
      frames.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    scheduleAfter(delayMs, task) {
      const entry: TimerTask = { dueAt: virtualNow + delayMs, task, cancelled: false };
      timers.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    now() {
      return virtualNow;
    },
    tick() {
      const snapshot = frames.splice(0, frames.length);
      for (const f of snapshot) {
        if (!f.cancelled) f.task();
      }
    },
    advance(ms) {
      virtualNow += ms;
      const due: TimerTask[] = [];
      for (let i = timers.length - 1; i >= 0; i -= 1) {
        const t = timers[i];
        if (!t) continue;
        if (t.dueAt <= virtualNow) {
          due.unshift(t);
          timers.splice(i, 1);
        }
      }
      due.sort((a, b) => a.dueAt - b.dueAt);
      for (const t of due) {
        if (!t.cancelled) t.task();
      }
    },
    pendingFrameCount() {
      return frames.filter((f) => !f.cancelled).length;
    },
    pendingTimerCount() {
      return timers.filter((t) => !t.cancelled).length;
    },
  };
};
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/testing/manual-scheduler.ts packages/core/src/testing/manual-scheduler.test.ts
git commit -m "feat(core): add manual scheduler for deterministic tests"
```

### Task 4: Canonical query keys + serializable-value validation

**Files:**

- Create: `packages/core/src/grid/query-key.ts`
- Test: `packages/core/src/grid/query-key.test.ts`

Implements `validateSerializableValue`, `canonicalizeRange`, `canonicalizeViewQuery`, `canonicalizeQuery`.

- [ ] **Step 1: Write failing tests, grouped by behavior**

```ts
import { describe, expect, it } from "vitest";
import {
  canonicalizeQuery,
  canonicalizeRange,
  canonicalizeViewQuery,
  validateSerializableValue,
} from "./query-key";
import { Operator } from "../filtering/operators";

describe("validateSerializableValue", () => {
  it.each([null, 1, "x", true, false, new Date("2026-01-01T00:00:00Z")])(
    "accepts %s",
    (v) => expect(validateSerializableValue(v).ok).toBe(true),
  );
  it.each([undefined, () => 0, Symbol("x"), 10n])(
    "rejects %s",
    (v) => expect(validateSerializableValue(v).ok).toBe(false),
  );
  it("recurses into arrays", () => {
    expect(validateSerializableValue([1, 2, () => 0]).ok).toBe(false);
  });
  it("recurses into plain objects", () => {
    expect(validateSerializableValue({ a: 1, b: { c: () => 0 } }).ok).toBe(false);
  });
  it("rejects class instances other than Date", () => {
    class Foo {}
    expect(validateSerializableValue(new Foo()).ok).toBe(false);
  });
});

describe("canonicalizeRange", () => {
  it("offset range hashes deterministically", () => {
    const a = canonicalizeRange({ kind: "offset", offset: 0, limit: 100 });
    const b = canonicalizeRange({ kind: "offset", offset: 0, limit: 100 });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });
  it("cursor range hashes deterministically", () => {
    const a = canonicalizeRange({ kind: "cursor", cursor: "abc", direction: "next", limit: 50 });
    const b = canonicalizeRange({ kind: "cursor", cursor: "abc", direction: "next", limit: 50 });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });
});

describe("canonicalizeViewQuery", () => {
  it("includes filter, sort, groupBy, aggregations; excludes range", () => {
    const q1 = {
      range: { kind: "offset", offset: 0, limit: 10 } as const,
      sort: [{ field: "amount", direction: "asc" }] as const,
    };
    const q2 = {
      range: { kind: "offset", offset: 100, limit: 10 } as const,
      sort: [{ field: "amount", direction: "asc" }] as const,
    };
    const a = canonicalizeViewQuery(q1);
    const b = canonicalizeViewQuery(q2);
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("preserves groupBy order", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      groupBy: [{ field: "region" }, { field: "product" }],
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      groupBy: [{ field: "product" }, { field: "region" }],
    });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });

  it("normalizes aggregations by (function, field ?? '', as)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      aggregations: [
        { function: "sum", field: "amount", as: "amountSum" },
        { function: "avg", field: "amount", as: "amountAvg" },
      ],
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      aggregations: [
        { function: "avg", field: "amount", as: "amountAvg" },
        { function: "sum", field: "amount", as: "amountSum" },
      ],
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("light-flattens nested same-kind and/or", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "and",
        children: [
          {
            kind: "and",
            children: [
              { kind: "predicate", predicate: { field: "a", op: Operator.Eq, value: 1 } },
              { kind: "predicate", predicate: { field: "b", op: Operator.Eq, value: 2 } },
            ],
          },
          { kind: "predicate", predicate: { field: "c", op: Operator.Eq, value: 3 } },
        ],
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "and",
        children: [
          { kind: "predicate", predicate: { field: "a", op: Operator.Eq, value: 1 } },
          { kind: "predicate", predicate: { field: "b", op: Operator.Eq, value: 2 } },
          { kind: "predicate", predicate: { field: "c", op: Operator.Eq, value: 3 } },
        ],
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("sorts and dedupes `in` value arrays (set semantics)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "s", op: Operator.In, value: [3, 1, 2, 1] },
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "s", op: Operator.In, value: [1, 2, 3] },
      },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("preserves order of `between` value arrays (positional)", () => {
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Between, value: [10, 20] },
      },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Between, value: [20, 10] },
      },
    });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });

  it("encodes Date predicates stably", () => {
    const d = new Date("2026-01-01T00:00:00.000Z");
    const a = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "predicate", predicate: { field: "ts", op: Operator.Eq, value: d } },
    });
    const b = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "predicate", predicate: { field: "ts", op: Operator.Eq, value: new Date(d) } },
    });
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it("rejects empty and/or as a validation error", () => {
    const r = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "and", children: [] },
    });
    expect(r.ok).toBe(false);
  });

  it("rejects functions in predicate values", () => {
    const r = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: {
        kind: "predicate",
        predicate: { field: "n", op: Operator.Eq, value: (() => 1) as unknown },
      },
    });
    expect(r.ok).toBe(false);
  });
});

describe("canonicalizeQuery", () => {
  it("differs when range differs but view-query is identical", () => {
    const v = { kind: "offset", offset: 0, limit: 10 } as const;
    const w = { kind: "offset", offset: 100, limit: 10 } as const;
    const a = canonicalizeQuery({ range: v });
    const b = canonicalizeQuery({ range: w });
    expect(a.ok && b.ok && a.value !== b.value).toBe(true);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `query-key.ts`**

Key rules:

- `validateSerializableValue` recursively accepts: `null`, primitives (number/string/boolean), `Date`, plain objects, arrays. Rejects: `undefined`, functions, symbols, `BigInt`, non-`Date` class instances.
- `canonicalRepr(value)` returns a deterministic JS value:
  - `null` → `"null"`
  - number: `Number.isNaN(v)` → `"N"`; `v === Infinity` → `"I"`; `v === -Infinity` → `"-I"`; else `String(v)`
  - string → `JSON.stringify(value)` (handles escaping)
  - boolean → `"true"`/`"false"`
  - Date → `"D:" + value.toISOString()`
  - array → `"[" + items.map(canonicalRepr).join(",") + "]"`
  - object → sort keys alphabetically; `"{" + keys.map(k => JSON.stringify(k)+":"+canonicalRepr(v[k])).join(",") + "}"`
- Filter normalization (light flatten). Each node is `{ kind: "and" | "or", children }`, `{ kind: "not", child }`, or `{ kind: "predicate", predicate: { field, op, value? } }`:
  - `and`/`or` with any child of same kind is flattened (one pass; recurse children first); empty children → `validation` error.
  - `not(x)` is left as-is.
  - For `kind: "predicate"`, read `node.predicate.{field,op,value}`. Value semantics:
    - `isNull`/`isNotNull`: drop `value` from canonical form (Phase 1's `Predicate.value` is already optional for these).
    - others: require `value !== undefined`; for `in`/`notIn`, sort + dedupe by `canonicalRepr`; for `between`, leave order as-is.
- Aggregations canonicalization sort key: `(function, field ?? "", as)`. Phase 1's `AggregationClause` is `{ field?, function, as }`.
- `canonicalizeViewQuery(query)` produces `"v1|" + filterRepr + "|" + sortRepr + "|" + groupByRepr + "|" + aggsRepr`.
- `canonicalizeRange(range)`: `"offset|" + offset + "|" + limit` or `"cursor|" + cursor + "|" + direction + "|" + limit`.
- `canonicalizeQuery(query)`: `viewKey + "/" + rangeKey`.
- All four functions return `AdapterResult<string>`. `validateSerializableValue` returns `AdapterResult<void>`.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/query-key.ts packages/core/src/grid/query-key.test.ts
git commit -m "feat(core): add canonical query keys and serializable-value validation"
```

### Task 5: `ColumnOverlay` type + column normalization + `defaultFormatValue`

**Files:**

- Create: `packages/core/src/grid/column-overlay.ts` (types only)
- Create: `packages/core/src/grid/column-normalization.ts`
- Create: `packages/core/src/grid/default-format-value.ts` (framework-agnostic per-type defaults)
- Test: `packages/core/src/grid/column-normalization.test.ts`
- Test: `packages/core/src/grid/default-format-value.test.ts`

- [ ] **Step 1: Write failing tests covering every normalization rule**

```ts
import { describe, expect, it } from "vitest";
import { normalizeColumns } from "./column-normalization";
import type { ColumnDef } from "../columns/column-def";
import type { ColumnOverlay } from "./column-overlay";

interface Row { id: string; amount: number; name: string }

const schema: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "name", field: "name", type: "string" },
];

describe("normalizeColumns", () => {
  it("returns schema-only render list when overlays are absent", () => {
    const r = normalizeColumns({ schema, overlays: [] });
    expect(r.ok && r.value.map((c) => c.id)).toEqual(["amount", "name"]);
    expect(r.ok && r.value.every((c) => c.kind === "schema")).toBe(true);
  });

  it("merges overlay onto matching schema column", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "amount", header: "Amount", width: 120 }];
    const r = normalizeColumns({ schema, overlays });
    if (!r.ok) throw new Error("expected ok");
    const amount = r.value.find((c) => c.id === "amount");
    expect(amount?.kind).toBe("schema");
    if (amount?.kind === "schema") {
      expect(amount.overlay?.header).toBe("Amount");
      expect(amount.overlay?.width).toBe(120);
    }
  });

  it("appends view-only actions column", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "row-actions", type: "actions", actions: [] },
    ];
    const r = normalizeColumns({ schema, overlays });
    expect(r.ok && r.value.map((c) => c.id)).toEqual(["amount", "name", "row-actions"]);
  });

  it("rejects view-only entry that declares a field", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "fake", type: "custom", valueGetter: () => 0, /* @ts-expect-error */ field: "amount" },
    ];
    const r = normalizeColumns({ schema, overlays });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.kind).toBe("validation");
  });

  it("rejects overlay that attempts to change type", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "amount", /* @ts-expect-error */ type: "currency" },
    ];
    const r = normalizeColumns({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate ids within adapter.columns", () => {
    const dup: ColumnDef<Row>[] = [...schema, { id: "amount", field: "amount", type: "number" }];
    const r = normalizeColumns({ schema: dup, overlays: [] });
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate ids within the overlays array", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "amount", header: "A" },
      { id: "amount", header: "B" },
    ];
    const r = normalizeColumns({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects view-only id that collides with a schema id", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "amount", type: "actions", actions: [] },
    ];
    const r = normalizeColumns({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects state.sort referencing a view-only column", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "row-actions", type: "actions", actions: [] },
    ];
    const r = normalizeColumns({
      schema,
      overlays,
      stateRefs: { sortIds: ["row-actions"], filterIds: [], groupIds: [], aggIds: [] },
    });
    expect(r.ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `column-overlay.ts` + `column-normalization.ts`**

`column-overlay.ts` exports the `ColumnOverlay<TRow>` and `FormatContext` types from the Type Design section above.

`column-normalization.ts` exports:

```ts
export interface NormalizeColumnsOptions<TRow> {
  schema: readonly ColumnDef<TRow>[];
  overlays: readonly ColumnOverlay<TRow>[];
  stateRefs?: {
    sortIds: readonly string[];
    filterIds: readonly string[];
    groupIds: readonly string[];
    aggIds: readonly string[];
  };
}

export const normalizeColumns = <TRow>(
  options: NormalizeColumnsOptions<TRow>,
): AdapterResult<readonly NormalizedColumn<TRow>[]> => { /* ... */ };
```

Validation steps in order:

1. Reject duplicate ids in `schema`.
2. Reject duplicate ids in `overlays`.
3. For each `overlay`:
   - If `id` matches a `schema` column: classify as overlay; reject if it declares `type`, `field`, or `filterOperators` (schema-fact override).
   - If `id` does not match: classify as view-only; require `type` is `"actions"` or `"custom"`; if `"custom"`, require no `field` (`valueGetter` is allowed); if `"actions"`, require `actions` array.
4. Reject if any view-only `id` collides with a schema id (defensive — covered by 3 but assert).
5. If `stateRefs` provided: reject if any id in `sortIds`/`filterIds`/`groupIds`/`aggIds` refers to a view-only column.
6. Return ordered `NormalizedColumn[]`: schema columns first (in `schema` order), view-only columns appended (in overlay order).

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Add failing tests for `defaultFormatValue`**

```ts
import { describe, expect, it } from "vitest";
import type { NormalizedColumn } from "./column-overlay";
import type { FormatContext } from "./column-overlay";
import { defaultFormatValue } from "./default-format-value";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

describe("defaultFormatValue", () => {
  it("returns the empty string for null/undefined", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      column: { id: "amount", field: "amount", type: "number" },
    };
    expect(defaultFormatValue(null, { amount: 0 }, col, ctx)).toBe("");
    expect(defaultFormatValue(undefined, { amount: 0 }, col, ctx)).toBe("");
  });

  it("formats numbers via Intl.NumberFormat with overlay.numberFormat", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      column: { id: "amount", field: "amount", type: "number" },
      overlay: { id: "amount", numberFormat: { maximumFractionDigits: 1 } },
    };
    expect(defaultFormatValue(1234.5, { amount: 1234.5 }, col, ctx)).toBe("1,234.5");
  });

  it("formats currency using the schema currency code", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "price",
      column: { id: "price", field: "amount", type: "currency", currency: "USD" },
    };
    expect(defaultFormatValue(1234.5, { amount: 1234.5 }, col, ctx)).toBe("$1,234.50");
  });

  it("formats date via Intl.DateTimeFormat", () => {
    const col: NormalizedColumn<{ ts: Date }> = {
      kind: "schema",
      id: "ts",
      column: { id: "ts", field: "ts", type: "date" },
      overlay: { id: "ts", dateFormat: { year: "numeric", month: "2-digit", day: "2-digit" } },
    };
    expect(defaultFormatValue(new Date("2026-05-15T00:00:00Z"), { ts: new Date(0) }, col, { ...ctx, locale: "en-GB" }))
      .toBe("15/05/2026");
  });

  it("formats boolean with overlay.booleanLabels or fallback Yes/No", () => {
    const col: NormalizedColumn<{ ok: boolean }> = {
      kind: "schema",
      id: "ok",
      column: { id: "ok", field: "ok", type: "boolean" },
    };
    expect(defaultFormatValue(true, { ok: true }, col, ctx)).toBe("Yes");
    expect(defaultFormatValue(false, { ok: false }, col, ctx)).toBe("No");
  });

  it("looks up enum labels with String(value) fallback", () => {
    const col: NormalizedColumn<{ status: string }> = {
      kind: "schema",
      id: "status",
      column: { id: "status", field: "status", type: "enum", values: ["a", "b"] },
      overlay: { id: "status", enumLabels: { a: "Active", b: "Blocked" } },
    };
    expect(defaultFormatValue("a", { status: "a" }, col, ctx)).toBe("Active");
    expect(defaultFormatValue("c", { status: "c" }, col, ctx)).toBe("c");
  });

  it("delegates to overlay.formatValue when provided", () => {
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      column: { id: "amount", field: "amount", type: "number" },
      overlay: {
        id: "amount",
        formatValue: (value, row) => `${row.amount}!`,
      },
    };
    expect(defaultFormatValue(10, { amount: 10 }, col, ctx)).toBe("10!");
  });

  it("returns the empty string for actions columns", () => {
    const col: NormalizedColumn<{ id: string }> = {
      kind: "view-only",
      id: "row-actions",
      overlay: { id: "row-actions", type: "actions", actions: [] },
    };
    expect(defaultFormatValue(undefined, { id: "1" }, col, ctx)).toBe("");
  });

  it("caches Intl instances by (locale, options) to avoid per-call allocation", () => {
    // Smoke: 1000 calls without crash; assert reasonable runtime.
    const col: NormalizedColumn<{ amount: number }> = {
      kind: "schema",
      id: "amount",
      column: { id: "amount", field: "amount", type: "number" },
    };
    for (let i = 0; i < 1000; i += 1) defaultFormatValue(i, { amount: i }, col, ctx);
  });
});
```

- [ ] **Step 6: Implement `default-format-value.ts`**

```ts
import type { NormalizedColumn } from "./column-overlay";
import type { FormatContext } from "./column-overlay";

const numberCache = new Map<string, Intl.NumberFormat>();
const dateCache = new Map<string, Intl.DateTimeFormat>();

const getNumberFormatter = (locale: string, opts: Intl.NumberFormatOptions) => {
  const key = `${locale}|${JSON.stringify(opts ?? {})}`;
  let fmt = numberCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, opts);
    numberCache.set(key, fmt);
  }
  return fmt;
};

const getDateFormatter = (locale: string, opts: Intl.DateTimeFormatOptions) => {
  const key = `${locale}|${JSON.stringify(opts ?? {})}`;
  let fmt = dateCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, opts);
    dateCache.set(key, fmt);
  }
  return fmt;
};

export const defaultFormatValue = <TRow>(
  value: unknown,
  row: TRow,
  column: NormalizedColumn<TRow>,
  ctx: FormatContext,
): string => {
  if (value == null) return "";

  if (column.kind === "view-only") {
    if (column.overlay.type === "actions") return "";
    return column.overlay.formatValue?.(value, row, column, ctx) ?? "";
  }

  const { column: schema, overlay } = column;
  if (overlay?.formatValue) return overlay.formatValue(value, row, column, ctx);

  switch (schema.type) {
    case "number":
      return getNumberFormatter(ctx.locale, overlay?.numberFormat ?? {}).format(Number(value));
    case "currency": {
      const currency = (schema as { currency?: string }).currency;
      const opts: Intl.NumberFormatOptions = currency
        ? { style: "currency", currency, ...overlay?.numberFormat }
        : { ...overlay?.numberFormat };
      return getNumberFormatter(ctx.locale, opts).format(Number(value));
    }
    case "date":
      return getDateFormatter(ctx.locale, overlay?.dateFormat ?? {}).format(value as Date);
    case "boolean": {
      const labels = overlay?.booleanLabels ?? { true: "Yes", false: "No" };
      return value ? labels.true : labels.false;
    }
    case "enum":
      return overlay?.enumLabels?.[String(value)] ?? String(value);
    case "string":
      return String(value);
    case "custom":
      return overlay?.formatValue?.(value, row, column, ctx) ?? "";
    case "actions":
      return "";
    default:
      return String(value);
  }
};
```

- [ ] **Step 7: Run all Task 5 tests green**

- [ ] **Step 8: Commit**

```sh
git add packages/core/src/grid/column-overlay.ts packages/core/src/grid/column-normalization.ts packages/core/src/grid/column-normalization.test.ts packages/core/src/grid/default-format-value.ts packages/core/src/grid/default-format-value.test.ts
git commit -m "feat(core): add column normalization and default formatValue"
```

### Task 6: Row cache

**Files:**

- Create: `packages/core/src/grid/row-cache.ts`
- Test: `packages/core/src/grid/row-cache.test.ts`

The cache stores per-`(viewQueryKey, rangeKey)` entries; each entry records request metadata (`range`, `startIndex`, `length`, cursors, terminal marker, `totalCount`) plus `state: "loading" | "success" | "error"` and the fetched rows/error payload. Two modes:

- `random-access`: bounded LRU keyed by recency of viewport touch; never evict the visible range.
- `incremental-window`: append-only with a `maxLoadedRows` safety valve; eviction (when applied) removes from the far end opposite scroll direction.

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { createRowCache } from "./row-cache";

interface Row { id: string }

const offsetRange = (offset: number, limit: number): Range => ({ kind: "offset", offset, limit });

describe("createRowCache (random-access)", () => {
  it("stores and retrieves a range", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [{ id: "a" }], fetchedAt: 0 });
    const entry = cache.get("v1", "r1");
    expect(entry?.state).toBe("success");
    expect(entry?.startIndex).toBe(0);
    expect(entry?.length).toBe(1);
    expect(entry?.rows?.map((r) => r.id)).toEqual(["a"]);
  });

  it("evicts least-recently-touched range when over capacity", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 2 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [], fetchedAt: 0 });
    cache.markLoading("v1", "r2", offsetRange(10, 10), 10);
    cache.commitSuccess("v1", "r2", { rows: [], fetchedAt: 0 });
    cache.touch("v1", "r1");
    cache.markLoading("v1", "r3", offsetRange(20, 10), 20);
    cache.commitSuccess("v1", "r3", { rows: [], fetchedAt: 0 });
    expect(cache.get("v1", "r2")).toBeUndefined();
    expect(cache.get("v1", "r1")?.state).toBe("success");
    expect(cache.get("v1", "r3")?.state).toBe("success");
  });

  it("never evicts the protected (visible) range", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 1 });
    cache.markLoading("v1", "visible", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "visible", { rows: [], fetchedAt: 0 });
    cache.protect("v1", "visible");
    cache.markLoading("v1", "other", offsetRange(10, 10), 10);
    cache.commitSuccess("v1", "other", { rows: [], fetchedAt: 0 });
    expect(cache.get("v1", "visible")?.state).toBe("success");
  });

  it("clear(viewKey) drops all entries for that view", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [], fetchedAt: 0 });
    cache.markLoading("v2", "r2", offsetRange(0, 10), 0);
    cache.commitSuccess("v2", "r2", { rows: [], fetchedAt: 0 });
    cache.clear("v1");
    expect(cache.get("v1", "r1")).toBeUndefined();
    expect(cache.get("v2", "r2")?.state).toBe("success");
  });

  it("findContaining returns the entry containing an absolute index", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", {
      rows: Array.from({ length: 10 }, (_, i) => ({ id: String(i) })),
      fetchedAt: 0,
    });
    expect(cache.findContaining("v1", 3)?.range.kind).toBe("offset");
    expect(cache.findContaining("v1", 50)).toBeUndefined();
  });
});

describe("createRowCache (incremental-window)", () => {
  it("does not evict by default", () => {
    const cache = createRowCache<Row>({ mode: "incremental-window" });
    for (let i = 0; i < 100; i += 1) {
      cache.markLoading("v1", `r${i}`, offsetRange(i, 1), i);
      cache.commitSuccess("v1", `r${i}`, { rows: [{ id: String(i) }], fetchedAt: i });
    }
    expect(cache.get("v1", "r0")?.state).toBe("success");
  });

  it("respects maxLoadedRows by evicting the opposite end", () => {
    const cache = createRowCache<Row>({ mode: "incremental-window", maxLoadedRows: 30 });
    for (let i = 0; i < 5; i += 1) {
      cache.markLoading("v1", `r${i}`, offsetRange(i * 10, 10), i * 10);
      cache.commitSuccess("v1", `r${i}`, {
        rows: Array.from({ length: 10 }, (_, j) => ({ id: `${i}-${j}` })),
        fetchedAt: i,
      });
    }
    // 50 rows in cache, max 30 → first two ranges (20 rows) should be evicted.
    expect(cache.get("v1", "r0")).toBeUndefined();
    expect(cache.get("v1", "r1")).toBeUndefined();
    expect(cache.get("v1", "r4")?.state).toBe("success");
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `row-cache.ts`**

Interface:

```ts
export interface RowCacheEntry<TRow> {
  state: "loading" | "success" | "error";
  /** Original request range that produced this entry. */
  range: Range;
  /**
   * Absolute starting index of this entry in the adapter-authoritative materialized view.
   * For offset mode this equals `range.offset`. For cursor mode the cache maintains a running
   * offset that accumulates as forward cursor responses arrive (the first response starts at 0).
   *
   * **Phase 2 scope:** incremental cursor mode is forward-only. The runtime never issues a
   * `prevCursor` request, even though the adapter contract (and `prevCursor` on this entry) supports it.
   * Backward cursor walking is reserved for Phase 14 (URL state restore), per the Q3 decision to avoid
   * unbounded backend crawlers. With the default `maxLoadedRows: unbounded`, forward-only mode covers
   * every realistic Phase 2 scroll path because the loaded window only grows forward.
   */
  startIndex: number;
  /** Number of rows in this entry. May be less than `range.limit` if the entry hit the
   *  terminal end of the dataset; in that case `terminal: true`. */
  length: number;
  rows?: readonly TRow[];
  rowIdByIndex?: readonly string[];
  totalCount?: number;
  nextCursor?: string;
  prevCursor?: string;
  /** True when this entry is the last in the dataset (no further forward pagination). */
  terminal?: boolean;
  error?: GridError;
  fetchedAt?: number;
}

export interface RowCache<TRow> {
  get(viewKey: string, rangeKey: string): RowCacheEntry<TRow> | undefined;
  /** Entries for `viewKey` sorted by `startIndex` ascending. Used by structural-patch
   *  application to walk affected ranges in order. */
  entriesByStartIndex(viewKey: string): readonly RowCacheEntry<TRow>[];
  /** Find the entry whose [startIndex, startIndex + length) interval contains `absoluteIndex`. */
  findContaining(viewKey: string, absoluteIndex: number): RowCacheEntry<TRow> | undefined;
  markLoading(viewKey: string, rangeKey: string, range: Range, startIndex: number): void;
  commitSuccess(viewKey: string, rangeKey: string, data: {
    rows: readonly TRow[];
    rowIdByIndex?: readonly string[];
    totalCount?: number;
    nextCursor?: string;
    prevCursor?: string;
    terminal?: boolean;
    fetchedAt: number;
  }): void;
  commitError(viewKey: string, rangeKey: string, error: GridError): void;
  touch(viewKey: string, rangeKey: string): void;
  protect(viewKey: string, rangeKey: string): void;
  unprotect(viewKey: string, rangeKey: string): void;
  clear(viewKey?: string): void;
  /** Apply a structural patch locally to affected entries; bump or decrement startIndex
   *  on later entries; return any ranges that could not be made locally exact and must
   *  be invalidated (boundary row unknown, payload missing, etc.). Implementation lives
   *  here so the patch queue stays free of cache-shape knowledge. */
  applyStructuralPatch(viewKey: string, patch: Patch<TRow>): {
    applied: boolean;
    invalidatedRangeKeys: readonly string[];
  };
  forEach(viewKey: string, cb: (rangeKey: string, entry: RowCacheEntry<TRow>) => void): void;
}

export const createRowCache = <TRow>(opts: {
  mode: "random-access" | "incremental-window";
  maxCachedRanges?: number;
  maxLoadedRows?: number;
}): RowCache<TRow> => { /* ... */ };
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/row-cache.ts packages/core/src/grid/row-cache.test.ts
git commit -m "feat(core): add bounded row cache with random-access and incremental modes"
```

### Task 7: Viewport math

**Files:**

- Create: `packages/core/src/grid/viewport.ts`
- Test: `packages/core/src/grid/viewport.test.ts`

Fixed-height viewport; returns `firstIndex`/`lastIndex` from scroll state.

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { computeVisibleRange, type ViewportState } from "./viewport";

describe("computeVisibleRange", () => {
  it("returns the first window when scrollTop is 0", () => {
    const range = computeVisibleRange(
      { scrollTop: 0, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 0 },
    );
    expect(range.firstIndex).toBe(0);
    expect(range.lastIndex).toBe(9);
  });

  it("includes prefetch margin above and below", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 100, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 5 },
    );
    expect(range.firstIndex).toBe(95);
    expect(range.lastIndex).toBe(114);
  });

  it("clamps to dataset bounds", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 995, containerHeight: 320, rowHeight: 32 },
      { totalRows: 1_000, prefetchRows: 50 },
    );
    expect(range.firstIndex).toBeGreaterThanOrEqual(0);
    expect(range.lastIndex).toBeLessThanOrEqual(999);
  });

  it("clamps firstVisibleIndex when scrollTop is beyond the known loaded extent", () => {
    const range = computeVisibleRange(
      { scrollTop: 32 * 5_000, containerHeight: 320, rowHeight: 32 },
      { totalRows: 50, prefetchRows: 0 },
    );
    expect(range.firstVisibleIndex).toBe(49);
    expect(range.lastVisibleIndex).toBe(49);
    expect(range.firstIndex).toBe(49);
    expect(range.lastIndex).toBe(49);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `viewport.ts`**

```ts
export interface ViewportState {
  scrollTop: number;
  scrollLeft: number;
  containerHeight: number;
  containerWidth: number;
  rowHeight: number;
}

export interface VisibleRange {
  firstIndex: number;
  lastIndex: number;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
}

export const computeVisibleRange = (
  viewport: Pick<ViewportState, "scrollTop" | "containerHeight" | "rowHeight">,
  opts: { totalRows: number; prefetchRows: number },
): VisibleRange => {
  const { scrollTop, containerHeight, rowHeight } = viewport;
  const maxIndex = Math.max(0, opts.totalRows - 1);
  const firstVisible = Math.min(maxIndex, Math.max(0, Math.floor(scrollTop / rowHeight)));
  const lastVisible = Math.min(
    maxIndex,
    Math.ceil((scrollTop + containerHeight) / rowHeight) - 1,
  );
  return {
    firstVisibleIndex: firstVisible,
    lastVisibleIndex: lastVisible,
    firstIndex: Math.max(0, firstVisible - opts.prefetchRows),
    lastIndex: Math.min(opts.totalRows - 1, lastVisible + opts.prefetchRows),
  };
};
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/viewport.ts packages/core/src/grid/viewport.test.ts
git commit -m "feat(core): add fixed-height viewport math with prefetch"
```

### Task 8: Range planner

**Files:**

- Create: `packages/core/src/grid/range-planner.ts`
- Test: `packages/core/src/grid/range-planner.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { selectPlanner, planRanges } from "./range-planner";

describe("selectPlanner", () => {
  it("offset + exact totalCount → random-access", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "exact" })).toBe("random-access");
  });
  it("offset + approximate totalCount → random-access", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "approximate" })).toBe("random-access");
  });
  it("offset + none totalCount → incremental-window", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "none" })).toBe("incremental-window");
  });
  it("cursor → incremental-window regardless of totalCount", () => {
    expect(selectPlanner({ pagination: "cursor", totalCount: "exact" })).toBe("incremental-window");
    expect(selectPlanner({ pagination: "cursor", totalCount: "none" })).toBe("incremental-window");
  });
});

describe("planRanges (random-access)", () => {
  it("requests a single offset range for the visible window", () => {
    const out = planRanges("random-access", {
      visibleRange: { firstIndex: 100, lastIndex: 130, firstVisibleIndex: 100, lastVisibleIndex: 130 },
      maxRowsPerRequest: 100,
      loadedRanges: [],
    });
    expect(out).toEqual([{ kind: "offset", offset: 100, limit: 31 }]);
  });

  it("splits a wide visible window into chunks of maxRowsPerRequest", () => {
    const out = planRanges("random-access", {
      visibleRange: { firstIndex: 0, lastIndex: 249, firstVisibleIndex: 0, lastVisibleIndex: 249 },
      maxRowsPerRequest: 100,
      loadedRanges: [],
    });
    expect(out.length).toBe(3);
    expect(out[0]).toEqual({ kind: "offset", offset: 0, limit: 100 });
    expect(out[2]).toEqual({ kind: "offset", offset: 200, limit: 50 });
  });

  it("skips ranges that are already fully loaded", () => {
    const out = planRanges("random-access", {
      visibleRange: { firstIndex: 0, lastIndex: 99, firstVisibleIndex: 0, lastVisibleIndex: 99 },
      maxRowsPerRequest: 100,
      loadedRanges: [{ offset: 0, length: 100 }],
    });
    expect(out).toEqual([]);
  });
});

describe("planRanges (incremental-window with cursors)", () => {
  it("returns a forward cursor request when scrolling near the end of the loaded window", () => {
    const out = planRanges("incremental-window", {
      pagination: "cursor",
      direction: "next",
      cursor: "tail",
      maxRowsPerRequest: 50,
    });
    expect(out).toEqual([{ kind: "cursor", cursor: "tail", direction: "next", limit: 50 }]);
  });
});

describe("planRanges (incremental-window with synthesized offsets)", () => {
  it("returns synthesized offset requests for offset + totalCount: 'none'", () => {
    // adapter uses offset pagination but cannot report total; planner uses incremental mode
    // and synthesizes the next offset from the loaded window's far edge.
    const out = planRanges("incremental-window", {
      pagination: "offset",
      loadedRowCount: 100,
      maxRowsPerRequest: 50,
    });
    expect(out).toEqual([{ kind: "offset", offset: 100, limit: 50 }]);
  });

  it("emits no request once the terminal end has been observed", () => {
    const out = planRanges("incremental-window", {
      pagination: "offset",
      loadedRowCount: 100,
      maxRowsPerRequest: 50,
      terminalReached: true,
    });
    expect(out).toEqual([]);
  });
});

describe("approximate-total clamp", () => {
  it("computeTotalForScrollExtent uses observedTerminalCount when present", () => {
    const total = computeTotalForScrollExtent({
      precision: "approximate",
      estimatedTotalCount: 10_000,
      observedTerminalCount: 4_321,
    });
    expect(total).toBe(4_321);
  });

  it("computeTotalForScrollExtent falls back to estimatedTotalCount when no terminus observed", () => {
    const total = computeTotalForScrollExtent({
      precision: "approximate",
      estimatedTotalCount: 10_000,
    });
    expect(total).toBe(10_000);
  });

  it("computeTotalForScrollExtent returns undefined when precision is 'none'", () => {
    const total = computeTotalForScrollExtent({ precision: "none" });
    expect(total).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `range-planner.ts`**

```ts
export type PlannerMode = "random-access" | "incremental-window";

export const selectPlanner = (caps: {
  pagination: PaginationMode;
  totalCount: TotalCountPrecision;
}): PlannerMode =>
  caps.pagination === "offset" && caps.totalCount !== "none"
    ? "random-access"
    : "incremental-window";

export interface RandomAccessPlanInput {
  visibleRange: VisibleRange;
  maxRowsPerRequest: number;
  loadedRanges: readonly { offset: number; length: number }[];
}

export type IncrementalPlanInput =
  | {
      pagination: "cursor";
      direction: "next" | "prev";
      cursor?: string;
      maxRowsPerRequest: number;
      terminalReached?: boolean;
    }
  | {
      // offset + totalCount: "none" — incremental mode uses synthesized offsets,
      // continuing from the far edge of the loaded window.
      pagination: "offset";
      loadedRowCount: number;
      maxRowsPerRequest: number;
      terminalReached?: boolean;
    };

export const planRanges = (
  mode: PlannerMode,
  input: RandomAccessPlanInput | IncrementalPlanInput,
): Range[] => { /* ... */ };

/**
 * Scroll-extent total. Honors the clamp-on-reveal rule from ADR-0002:
 * `observedTerminalCount` (if present) wins over `estimatedTotalCount`;
 * precision: "none" returns undefined (the planner uses loaded-window extent).
 */
export const computeTotalForScrollExtent = (input: {
  precision: TotalCountPrecision;
  estimatedTotalCount?: number;
  observedTerminalCount?: number;
}): number | undefined => { /* ... */ };
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/range-planner.ts packages/core/src/grid/range-planner.test.ts
git commit -m "feat(core): add range planner selection and request planning"
```

### Task 9: Column layout derivation

**Files:**

- Create: `packages/core/src/grid/column-layout.ts`
- Test: `packages/core/src/grid/column-layout.test.ts`

Derives the rendered column order from `NormalizedColumn[]` + `GridState.columns`:

- [ ] **Step 1: Write failing tests** covering: overlay-default pin → state override; default width applied when state omits a column; visibility derived from `state.columns.hidden`; order derived from `state.columns.order` falling back to normalized order.

- [ ] **Step 2-4: Implement and verify**

```ts
export interface ColumnLayoutState<TRow> {
  visibleStart: readonly NormalizedColumn<TRow>[];
  visibleMain: readonly NormalizedColumn<TRow>[];
  visibleEnd: readonly NormalizedColumn<TRow>[];
  hidden: readonly NormalizedColumn<TRow>[];
  widths: Readonly<Record<string, number>>;
  totalWidth: number;
}

export const computeColumnLayout = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
  state: GridState<TRow>["columns"],
  defaults: { defaultWidth: number },
): ColumnLayoutState<TRow> => { /* ... */ };
```

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/column-layout.ts packages/core/src/grid/column-layout.test.ts
git commit -m "feat(core): derive column layout from normalization and grid state"
```

### Task 10: Grid state machine

**Files:**

- Create: `packages/core/src/grid/grid-state-machine.ts`
- Test: `packages/core/src/grid/grid-state-machine.test.ts`

Pure-function reducer that maps cache events and view-query changes to `GridQueryState` transitions. No fetching here — that's wired in `create-grid.ts`.

- [ ] **Step 1: Write failing tests for transitions**

```ts
import { describe, expect, it } from "vitest";
import { reduceQueryState, type GridQueryState } from "./grid-state-machine";

const idle: GridQueryState<unknown> = { kind: "idle" };

describe("reduceQueryState", () => {
  it("idle + start-query → loading", () => {
    const next = reduceQueryState(idle, { kind: "start-query", viewQueryKey: "v1" });
    expect(next).toEqual({ kind: "loading", viewQueryKey: "v1" });
  });

  it("loading + visible-range-success → success", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-success",
      viewQueryKey: "v1",
      fetchedAt: 1,
    });
    expect(next).toEqual({ kind: "success", viewQueryKey: "v1", fetchedAt: 1 });
  });

  it("success + start-query (new view) → refreshing with previousViewQueryKey", () => {
    const s: GridQueryState<unknown> = { kind: "success", viewQueryKey: "v1", fetchedAt: 1 };
    const next = reduceQueryState(s, {
      kind: "start-query",
      viewQueryKey: "v2",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    });
    expect(next.kind).toBe("refreshing");
    if (next.kind === "refreshing") {
      expect(next.viewQueryKey).toBe("v2");
      expect(next.previousViewQueryKey).toBe("v1");
    }
  });

  it("success + invalidate → refreshing same view", () => {
    const s: GridQueryState<unknown> = { kind: "success", viewQueryKey: "v1", fetchedAt: 1 };
    const next = reduceQueryState(s, {
      kind: "invalidate",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    });
    expect(next.kind).toBe("refreshing");
    if (next.kind === "refreshing") expect(next.viewQueryKey).toBe("v1");
  });

  it("loading + visible-range-error → error with no lastGood", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-error",
      viewQueryKey: "v1",
      error: { kind: "network", message: "boom" },
    });
    expect(next.kind).toBe("error");
  });

  it("ignores cache events for a superseded view query", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v2" };
    const next = reduceQueryState(s, {
      kind: "visible-range-success",
      viewQueryKey: "v1",
      fetchedAt: 1,
    });
    expect(next).toBe(s);
  });

  it("ignores aborted-kind errors", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-error",
      viewQueryKey: "v1",
      error: { kind: "aborted", message: "superseded" },
    });
    expect(next).toBe(s);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `grid-state-machine.ts`**

Event union:

```ts
type StateEvent<TRow> =
  | { kind: "start-query"; viewQueryKey: string; lastGood?: LastGoodSnapshot<TRow> }
  | { kind: "visible-range-success"; viewQueryKey: string; fetchedAt: number }
  | { kind: "visible-range-error"; viewQueryKey: string; error: GridError }
  | { kind: "invalidate"; lastGood?: LastGoodSnapshot<TRow> }
  | { kind: "destroyed" };
```

Rules — implement exactly the transitions described in ADR-0002 Phase 2 Refinements; ignore events whose `viewQueryKey` does not match the current state's; treat `GridError.kind === "aborted"` as cancellation (no transition).

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/grid-state-machine.ts packages/core/src/grid/grid-state-machine.test.ts
git commit -m "feat(core): add grid query state machine reducer"
```

### Task 11: Highlights store

**Files:**

- Create: `packages/core/src/grid/highlights.ts`
- Test: `packages/core/src/grid/highlights.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { createHighlightStore } from "./highlights";

describe("createHighlightStore", () => {
  it("adds a class to multiple rows", () => {
    const store = createHighlightStore();
    store.add(["r1", "r2"], "paired");
    expect(store.snapshot().get("r1")?.has("paired")).toBe(true);
    expect(store.snapshot().get("r2")?.has("paired")).toBe(true);
  });

  it("clearHighlight(className) removes the class across all rows", () => {
    const store = createHighlightStore();
    store.add(["r1", "r2"], "paired");
    store.add(["r1"], "focus");
    store.clear("paired");
    expect(store.snapshot().get("r1")?.has("paired")).toBe(false);
    expect(store.snapshot().get("r1")?.has("focus")).toBe(true);
    expect(store.snapshot().get("r2")).toBeUndefined();
  });

  it("clearHighlight() with no argument clears everything", () => {
    const store = createHighlightStore();
    store.add(["r1"], "x");
    store.add(["r2"], "y");
    store.clear();
    expect(store.snapshot().size).toBe(0);
  });

  it("emits change only when state actually changes (idempotent)", () => {
    const store = createHighlightStore();
    let changes = 0;
    store.onChange(() => { changes += 1; });
    store.add(["r1"], "x");
    store.add(["r1"], "x");
    expect(changes).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `highlights.ts` with inverse index `Map<className, Set<rowId>>` plus forward `Map<rowId, Set<className>>` so `clear(className)` is O(rows-with-class).**

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/highlights.ts packages/core/src/grid/highlights.test.ts
git commit -m "feat(core): add transient highlight store with inverse index"
```

### Task 12: Patch queue (coalescing rules; defer sparse-cache structural policy)

**Files:**

- Create: `packages/core/src/grid/patch-queue.ts`
- Test: `packages/core/src/grid/patch-queue.test.ts`

This task implements the coalescing rules only; structural-patch sparse-cache application is in Task 13.

- [ ] **Step 1: Write failing tests for coalescing**

```ts
import { describe, expect, it } from "vitest";
import { createPatchQueue } from "./patch-queue";
import { createManualScheduler } from "../testing/manual-scheduler";

interface Row { id: string; amount: number }

describe("createPatchQueue (coalescing within a tick)", () => {
  it("keeps latest cell-update per (rowId, field)", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 2, previousValue: 1 });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]).toMatchObject({ kind: "cell-update", rowId: "r1", field: "amount", value: 2 });
  });

  it("later row-update supersedes earlier cell-updates for the same row", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({
      kind: "row-update",
      rowId: "r1",
      row: { id: "r1", amount: 99 },
      previousRow: { id: "r1", amount: 0 },
    });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]?.kind).toBe("row-update");
  });

  it("row-delete drops queued non-structural patches for the same row", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "row-delete", rowId: "r1", row: { id: "r1", amount: 0 }, index: 0 });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]?.kind).toBe("row-delete");
  });

  it("structural patches preserve emission order; no net-no-op optimization", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    q.enqueue({ kind: "row-insert", rowId: "r1", row: { id: "r1", amount: 1 }, index: 5 });
    q.enqueue({ kind: "row-delete", rowId: "r1", row: { id: "r1", amount: 1 }, index: 5 });
    scheduler.tick();
    expect(flushed.length).toBe(2);
    expect(flushed[0]?.kind).toBe("row-insert");
    expect(flushed[1]?.kind).toBe("row-delete");
  });

  it("structural patches act as ordering barriers — later cell-updates flush after earlier structural changes", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    q.enqueue({
      kind: "row-insert",
      rowId: "r2",
      row: { id: "r2", amount: 5 },
      index: 0,
    });
    q.enqueue({ kind: "cell-update", rowId: "r2", field: "amount", value: 7, previousValue: 5 });
    scheduler.tick();
    expect(flushed.length).toBe(2);
    expect(flushed[0]?.kind).toBe("row-insert");
    expect(flushed[1]?.kind).toBe("cell-update");
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement coalescing in `patch-queue.ts`**

Public shape:

```ts
export interface CreatePatchQueueOptions<TRow> {
  scheduler: Scheduler;
  onFlush: (patches: readonly Patch<TRow>[]) => void;
  onInvalidate?: (reason: string) => void;
  onDiagnostic?: (event: GridDiagnosticEvent) => void;
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

export interface PatchQueue<TRow> {
  enqueue(patch: Patch<TRow>): void;
  enqueueInvalidate(reason: string): void;
  flushNow(): void; // for tests
}
```

Coalescing pipeline (each enqueue). Maintain a single ordered `patches: Patch<TRow>[]` queue; structural patches (`row-insert`, `row-delete`, `row-move` — keyed by `rowId`) act as **barriers** that prevent non-structural patches from coalescing across them. Flush emits the queue in original emission order; reordering is forbidden.

1. If a queued `onInvalidate` exists for this tick, ignore non-invalidate patches.
2. Incoming `cell-update(R, F, v, prev)`:
   - Walk the queue backwards. Stop at the first patch that is a structural patch with `rowId === R` OR a `row-update` with `rowId === R`.
   - If we encounter an earlier `cell-update(R, F, …)` before hitting that barrier, splice it out.
   - Append the incoming `cell-update` to the end of the queue.
3. Incoming `row-update(R, row, prevRow)`:
   - Walk the queue backwards; stop at the first structural patch with `rowId === R`.
   - Splice out every `cell-update(R, *)` and prior `row-update(R)` encountered before that barrier.
   - Append the incoming `row-update`.
4. Incoming `row-delete(R, row, index)`:
   - Walk the queue backwards; stop at the first structural patch with `rowId === R`.
   - Splice out every `cell-update(R, *)` and `row-update(R)` encountered before that barrier.
   - Append the incoming `row-delete` (this entry itself becomes the new structural barrier for `R`).
5. Incoming `row-insert(R, row, index)` or `row-move(R, fromIndex, toIndex)`:
   - Append; never coalesce. Both act as structural barriers for `R`.
6. Increment counters: `rawCount += 1`; if structural, `structuralCount += 1`. After coalescing, snapshot `coalescedCount = patches.length`.

Flush: emit `patches` array as-is. Reset queue, counters, and tick-start timestamp. Schedule the next flush only when new patches arrive.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/patch-queue.ts packages/core/src/grid/patch-queue.test.ts
git commit -m "feat(core): add patch queue with cell/row coalescing"
```

### Task 13: Structural-patch sparse-cache application + backpressure + invalidate co-emit

**Files:**

- Modify: `packages/core/src/grid/patch-queue.ts`
- Modify: `packages/core/src/grid/row-cache.ts` (add `applyStructuralPatch` helper that operates on a single range entry)
- Test: extend `packages/core/src/grid/patch-queue.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("patch queue (structural application against sparse cache)", () => {
  it("applies row-insert inside a cached range; drops tail row to maintain window size", () => {
    /* Use a stub cache with a 100-row entry at offset 0. Enqueue insert at index 50. After flush:
       entry length is still 100; tail row is gone; entries past the range have keys shifted by +1. */
  });
  it("invalidates the affected range on row-delete when boundary row is unknown", () => {
    /* ... */
  });
  it("invalidates touched ranges on row-move when source or destination not fully known", () => {
    /* ... */
  });
});

describe("patch queue (backpressure)", () => {
  it("triggers internal invalidate and emits diagnostic when maxQueueSize is exceeded", () => {
    /* enqueue maxQueueSize + 1 cell updates without ticking; assert onInvalidate called once, diagnostic emitted */
  });
  it("triggers internal invalidate when maxStructuralPerTick is exceeded in one tick", () => {
    /* enqueue maxStructuralPerTick + 1 row-inserts; assert onInvalidate called once */
  });
});

describe("patch queue (invalidate co-emit precedence)", () => {
  it("drops all queued patches in the tick when enqueueInvalidate is called", () => {
    /* enqueue cell updates + structural patches, then enqueueInvalidate, tick; onFlush not called, onInvalidate called once */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

`row-cache.ts`: add

```ts
applyStructuralPatch(viewKey: string, rangeKey: string, patch: Patch<TRow>): {
  applied: boolean;
  invalidatedRanges: readonly string[];
}
```

`patch-queue.ts`: at flush time, walk the structural list and route each patch through `cache.applyStructuralPatch`. If `applied: false`, push the invalidated ranges into a "stale" list. After the loop, mark those ranges as needing refetch (by calling `onInvalidate(<reason>)`).

Backpressure: in `enqueue`, after coalescing, check `rawCount >= maxQueueSize` OR `coalescedCount >= maxQueueSize / 2` OR `structuralCount >= maxStructuralPerTick`. If exceeded: clear all bins, call `onInvalidate("patch-queue-overwhelmed")`, emit one `diagnostic({ kind: "patch-queue-overwhelmed" })`. Use scheduler's `now()` against a tick-start timestamp for `maxQueueAge`.

`enqueueInvalidate(reason)`: drop all bins; set an invalidate marker for this tick. On flush, call `onInvalidate(reason)` once and clear marker.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/patch-queue.ts packages/core/src/grid/row-cache.ts packages/core/src/grid/patch-queue.test.ts packages/core/src/grid/row-cache.test.ts
git commit -m "feat(core): apply structural patches to sparse cache; add backpressure"
```

### Task 14: Events channel + diagnostic types

**Files:**

- Create: `packages/core/src/grid/events.ts`
- Create: `packages/core/src/grid/diagnostic.ts`
- Test: `packages/core/src/grid/events.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it, vi } from "vitest";
import { createChannel } from "./events";

describe("createChannel", () => {
  it("delivers events to all subscribers", () => {
    const ch = createChannel<number>();
    const a = vi.fn();
    const b = vi.fn();
    ch.observable.subscribe(a);
    ch.observable.subscribe(b);
    ch.emit(1);
    expect(a).toHaveBeenCalledWith(1);
    expect(b).toHaveBeenCalledWith(1);
  });

  it("unsubscribe stops further notifications", () => {
    const ch = createChannel<number>();
    const a = vi.fn();
    const unsubscribe = ch.observable.subscribe(a);
    ch.emit(1);
    unsubscribe();
    ch.emit(2);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("hasSubscribers reflects subscriber count", () => {
    const ch = createChannel<number>();
    expect(ch.hasSubscribers()).toBe(false);
    const off = ch.observable.subscribe(() => {});
    expect(ch.hasSubscribers()).toBe(true);
    off();
    expect(ch.hasSubscribers()).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

```ts
// events.ts
export interface Observable<T> {
  subscribe(listener: (event: T) => void): () => void;
}

export interface Channel<T> {
  observable: Observable<T>;
  emit(event: T): void;
  hasSubscribers(): boolean;
}

export const createChannel = <T>(): Channel<T> => {
  const listeners = new Set<(event: T) => void>();
  return {
    observable: {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    emit(event) {
      for (const l of listeners) l(event);
    },
    hasSubscribers() {
      return listeners.size > 0;
    },
  };
};

export interface KeyModifiers {
  shift: boolean; ctrl: boolean; meta: boolean; alt: boolean;
}
export interface RowClickEvent { rowId: string; modifiers: KeyModifiers }
export interface RowFocusEvent<TRow> { rowId: string; source: "keyboard" | "mouse" | "api" }
export interface GridScrollEvent {
  scrollTop: number; scrollLeft: number;
  viewportRows: { firstIndex: number; lastIndex: number };
}
```

```ts
// diagnostic.ts
export type GridDiagnosticEvent =
  | { kind: "patch-queue-overwhelmed"; details: { rawCount: number; coalescedCount: number; structuralCount: number } }
  | { kind: "patch-dropped-unknown-row"; details: { rowId: string; patchKind: string } }
  | { kind: "structural-patch-invalidated-range"; details: { viewKey: string; rangeKey: string; patchKind: string } }
  | { kind: "query-result-dropped-stale"; details: { viewQueryKey: string; rangeKey: string } };
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/events.ts packages/core/src/grid/diagnostic.ts packages/core/src/grid/events.test.ts
git commit -m "feat(core): add observable channels and diagnostic event types"
```

### Task 15: Grid snapshot + subscriptions store

**Files:**

- Create: `packages/core/src/grid/grid-snapshot.ts`
- Create: `packages/core/src/grid/subscriptions.ts`
- Test: `packages/core/src/grid/subscriptions.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it, vi } from "vitest";
import { createSubscriptionsStore } from "./subscriptions";

describe("createSubscriptionsStore", () => {
  it("notifies grid subscribers when snapshot changes", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.update((s) => ({ value: s.value + 1 }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not notify when snapshot is unchanged by identity", () => {
    const store = createSubscriptionsStore<{ value: number }>({ value: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.update((s) => s); // identical reference
    expect(listener).not.toHaveBeenCalled();
  });

  it("notifies per-cell listeners when their cell value changes", () => {
    /* subscribeCell(r1, amount); notifyCell(r1, amount); expect listener called once.
       Notify a different (rowId, columnId) → listener NOT called. */
  });

  it("notifies per-row listeners on any patch affecting the row", () => {
    /* subscribeRow(r1); notifyRow(r1); expect listener called once.
       Two consecutive notifyRow(r1) calls → listener called twice (no coalescing in the store). */
  });

  it("does not notify per-row listeners when other rows change", () => {
    /* subscribeRow(r1); notifyRow(r2); expect listener NOT called. */
  });

  it("does not notify any listener after destroy", () => {
    /* call destroy(); subsequent update / notifyCell / notifyRow / notifyViewport → no listener fires. */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

`grid-snapshot.ts` exports the `GridSnapshot<TRow>` type per the Type Design section.

`subscriptions.ts` exports:

```ts
export interface SubscriptionsStore<TSnapshot> {
  getSnapshot(): TSnapshot;
  subscribe(listener: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /** Fires on any patch affecting `rowId` — `cell-update` for any field, `row-update`, structural. */
  subscribeRow(rowId: string, listener: () => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  update(updater: (prev: TSnapshot) => TSnapshot): void;
  notifyCell(rowId: string, columnId: string): void;
  notifyRow(rowId: string): void;
  notifyViewport(): void;
  destroy(): void;
}

export const createSubscriptionsStore = <TSnapshot>(initial: TSnapshot): SubscriptionsStore<TSnapshot> => { /* ... */ };
```

`notifyCell(rowId, columnId)` and `notifyRow(rowId)` are independent — the patch flush calls **both** for each affected `(rowId, columnId)` pair, so cell-level subscribers (perf path) and row-level subscribers (cross-field path) each see exactly what they need.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/grid-snapshot.ts packages/core/src/grid/subscriptions.ts packages/core/src/grid/subscriptions.test.ts
git commit -m "feat(core): add snapshot store with grid/cell/viewport subscriptions"
```

### Task 16: `createGrid` construction + eager initial fetch

**Files:**

- Create: `packages/core/src/grid/grid-api.ts` (types only)
- Create: `packages/core/src/grid/create-grid.ts` (skeleton: `GridConfigError` class + factory: normalization, snapshot init, initial fetch)
- Test: `packages/core/src/grid/create-grid.lifecycle.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
import { describe, expect, it } from "vitest";
import { createGrid, GridConfigError } from "./create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";

interface Row { id: string; amount: number }
const rows: Row[] = Array.from({ length: 200 }, (_, i) => ({ id: String(i), amount: i }));

const baseAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (r) => r.id,
  });

describe("createGrid (construction + eager fetch)", () => {
  it("eagerly issues the initial fetch and reaches success", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id, scheduler });
    expect(grid.getSnapshot().queryState.kind).toBe("loading");
    scheduler.tick();
    await Promise.resolve();
    scheduler.tick();
    expect(grid.getSnapshot().queryState.kind).toBe("success");
  });

  it("uses options.initialRange for the first request when provided", async () => {
    const scheduler = createManualScheduler();
    const calls: Range[] = [];
    const adapter = baseAdapter();
    const original = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => { calls.push(q.range); return original(q, ctx); };
    createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialRange: { kind: "offset", offset: 0, limit: 25 },
    });
    scheduler.tick();
    await Promise.resolve();
    expect(calls[0]).toEqual({ kind: "offset", offset: 0, limit: 25 });
  });

  it("stays idle when enabled: false and transitions on start()", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: baseAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      enabled: false,
    });
    expect(grid.getSnapshot().queryState.kind).toBe("idle");
    grid.start();
    expect(grid.getSnapshot().queryState.kind).toBe("loading");
  });

  it("throws GridConfigError on normalization failure", () => {
    const adapter = baseAdapter();
    expect(() =>
      createGrid({
        adapter,
        getRowId: (r) => r.id,
        // Overlay illegally overrides schema type.
        columns: [{ id: "amount", /* @ts-expect-error */ type: "currency" }],
      }),
    ).toThrow(GridConfigError);
  });

  it("rejects non-empty groupBy in initialState until Phase 8", () => {
    expect(() =>
      createGrid({
        adapter: baseAdapter(),
        getRowId: (r) => r.id,
        initialState: {
          version: 1,
          columns: { order: [], widths: {}, hidden: [], pinned: {} },
          sort: undefined,
          groupBy: [{ field: "amount" }],
          expandedGroups: [],
          expandedDetail: [],
          selection: { kind: "explicit", rowIds: [] },
        },
      }),
    ).toThrow(GridConfigError);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement minimum to pass**

`grid-api.ts` exports the `GridApi`, `GridSnapshot`, `GridQueryState`, `CreateGridOptions`, etc. types.

`create-grid.ts` exports both the factory and the typed error class:

```ts
export class GridConfigError extends Error {
  override readonly name = "GridConfigError";
  readonly gridError: GridError;
  constructor(gridError: GridError) {
    super(gridError.message);
    this.gridError = gridError;
  }
}
```

`createGrid()` startup sequence:

1. Default each `CreateGridOptions` field (`enabled = true`, `rowHeight = 32`, `prefetchRows = 50`, `maxRowsPerRequest = 500`, `gapPolicy = "skeleton"`, etc.). Pick the `scheduler` (default `createDefaultScheduler()`).
2. Build `extractStateRefs(initialState)`: scan `sort`, `filter`, `groupBy`, `aggregations` for referenced field ids.
3. Reject non-empty `groupBy` / `aggregations` in `initialState` with `gridError("validation", "Grouped rendering is not yet supported (Phase 8).")` wrapped in `GridConfigError`.
4. Run `normalizeColumns({ schema: adapter.columns, overlays: options.columns ?? [], stateRefs })`. On `err`, `throw new GridConfigError(error)`.
5. Compute `plannerMode = selectPlanner(adapter.capabilities)`.
6. Build the initial `GridSnapshot`:
   - `queryState`: `enabled === false` → `{ kind: "idle" }`; else `{ kind: "loading", viewQueryKey }`.
   - `rows`: `[]`, `rowsStartIndex`: `0`, `rowIdByIndex`: `[]`.
   - `viewport`: merge `options.initialViewport` over the documented defaults.
   - `columnLayout`: `computeColumnLayout(normalized, initialState?.columns ?? defaultColumnsState(normalized, overlays), { defaultWidth: 120 })`.
   - `highlights`: empty `Map`.
   - `selection`: when `initialState?.selection` is provided (`GridStateSelection<TRow>`, array-backed), convert via `deserializeSelection(initialState.selection)` to runtime `Selection<TRow>` (Set-backed); else `{ kind: "explicit", rowIds: new Set() }`.
7. Construct shared state: `subscriptionsStore`, `rowCache(plannerMode, ...)`, event channels, `highlights` store, `generation = 0`, `destroyed = false`.
8. **No I/O effects during construction when `enabled === false`.** Construction is allocation + column normalization + initial snapshot only. Both the initial fetch **and** the adapter subscription are gated by `enabled`:
   - If `enabled !== false`: schedule the initial fetch via `scheduler.scheduleFrame(() => issueInitialFetch())`, and call `adapter.subscribe?(observer)` (when defined) to begin live-update reception.
   - If `enabled === false`: skip both. The grid stays `idle` with no in-flight requests and no adapter subscription until `start()` is invoked. `start()` performs the same two actions and is idempotent: a no-op if already started.
   - `issueInitialFetch()`: compute the initial `Range`. If `options.initialRange` is provided, use it. Otherwise branch on **`adapter.capabilities.pagination`** (not the planner mode):
     - `"offset"` → `{ kind: "offset", offset: 0, limit: maxRowsPerRequest }` (works for both `totalCount: "exact" | "approximate" | "none"`).
     - `"cursor"` → `{ kind: "cursor", direction: "next", limit: maxRowsPerRequest }`.
   - Issue the request through a shared `fetchRange` helper that the next task fleshes out.

   Rationale: React's concurrent rendering can discard renders. `useGridApi` calls `createGrid({ enabled: false })` inside `useMemo` and calls `start()` from a `useLayoutEffect`. Discarded renders construct inert grid instances (no fetch, no subscribe, no scheduled work) that get GC'd; only the committed render actually starts I/O.

**`GridApi` grows incrementally.** Task 16 ships a `GridApi<TRow>` interface in `grid-api.ts` that contains *only* the surface this task implements:

```ts
export interface GridApi<TRow> {
  subscribe(listener: () => void): () => void;
  getSnapshot(): GridSnapshot<TRow>;
  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  subscribeRow(rowId: string, listener: () => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  getCellValue(rowId: string, columnId: string): unknown;
  getRow(rowId: string): TRow | undefined;
  getFormattedCellValue(rowId: string, columnId: string): string;
  getState(): GridState<TRow>;
  events: {
    rowClick: Observable<RowClickEvent>;
    rowFocus: Observable<RowFocusEvent<TRow>>;
    scroll: Observable<GridScrollEvent>;
    diagnostic: Observable<GridDiagnosticEvent>;
  };
  start(): AdapterResult<void>;
  destroy(): void;
}
```

`getRow` reads from the row cache (via a rowId → row map maintained alongside `rows` / `rowIdByIndex`); returns `undefined` outside the loaded window. `getFormattedCellValue` resolves `(value, row, column, ctx)` and calls the column's overlay `formatValue` if provided, falling back to `defaultFormatValue` from Task 5. Both must read fresh state at call time so cell-update patches reflect immediately — they MUST NOT close over a snapshot reference.

Subsequent tasks (17–22) edit `grid-api.ts` to **add** their methods (`setFilter`/`setSort` in Task 17, `setViewport` in Task 18, etc.) and edit `create-grid.ts` to implement them. No temporary stubs that return `validation` errors — methods either exist (and work for the tests this task ships) or are not yet declared. The Type Design section above documents the *end-state* `GridApi`; treat it as the target shape after Task 22, not as Task 16's deliverable.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/grid-api.ts packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.lifecycle.test.ts
git commit -m "feat(core): add createGrid construction and eager initial fetch"
```

### Task 17: Query mutators (`setFilter`, `setSort`) with debounce

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `setFilter` and `setSort` to `GridApi<TRow>`)
- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.query.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("createGrid (query mutators)", () => {
  it("setFilter transitions state to refreshing immediately; fetch debounced", () => {
    const scheduler = createManualScheduler();
    let fetchCount = 0;
    const adapter = baseAdapter();
    const original = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => { fetchCount += 1; return original(q, ctx); };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler, filterDebounceMs: 150 });
    scheduler.tick(); // initial fetch
    // drain initial fetch
    return Promise.resolve().then(() => {
      scheduler.tick();
      const before = fetchCount;
      grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: "gt", value: 10 } });
      expect(grid.getSnapshot().queryState.kind).toBe("refreshing");
      scheduler.advance(149);
      expect(fetchCount).toBe(before);
      scheduler.advance(2);
      expect(fetchCount).toBeGreaterThan(before);
    });
  });

  it("coalesces three rapid setFilter calls into one fetch", () => {
    const scheduler = createManualScheduler();
    let fetchCount = 0;
    const adapter = baseAdapter();
    const original = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => { fetchCount += 1; return original(q, ctx); };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler, filterDebounceMs: 100 });
    scheduler.tick();
    return Promise.resolve().then(() => {
      scheduler.tick();
      const before = fetchCount;
      for (let i = 0; i < 3; i += 1) {
        grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: "gt", value: i } });
        scheduler.advance(40);
      }
      scheduler.advance(110);
      expect(fetchCount - before).toBe(1);
    });
  });

  it("setSort with sortDebounceMs: 0 fires the fetch on the next frame", () => { /* … */ });

  it("returns lifecycle error when called after destroy", () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `setFilter` / `setSort`:

```ts
const setViewQueryFromInputs = (next: { filter?: FilterExpr<TRow>; sort?: readonly SortClause<TRow>[]; }) => {
  if (destroyed) return err(gridError("lifecycle", "Grid has been destroyed."));
  const nextViewQuery = { ...currentViewQuery, ...next };
  const keyResult = canonicalizeViewQuery({ ...nextViewQuery, range: snapshot.viewport.rowHeight ? defaultRange : currentRange });
  if (!keyResult.ok) return err(keyResult.error);
  if (keyResult.value === currentViewQueryKey) return ok(undefined);
  const previousKey = currentViewQueryKey;
  currentViewQuery = nextViewQuery;
  currentViewQueryKey = keyResult.value;
  subscriptionsStore.update((s) => ({
    ...s,
    queryState: reduceQueryState(s.queryState, {
      kind: "start-query",
      viewQueryKey: keyResult.value,
      lastGood: buildLastGood(s),
    }),
  }));
  schedulePlanAndFetch();
  return ok(undefined);
};

const schedulePlanAndFetch = () => {
  pendingDebounce?.cancel();
  const delay = currentDebounceMs();
  pendingDebounce = scheduler.scheduleAfter(delay, () => { planAndFetch(); });
};
```

`currentDebounceMs()` returns `filterDebounceMs` for filter changes, `sortDebounceMs` for sort changes (track which mutator triggered the schedule).

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.query.test.ts
git commit -m "feat(core): add setFilter/setSort mutators with debounced fetch"
```

### Task 18: Viewport + range planning + fetch loop

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `setViewport` to `GridApi<TRow>`)
- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.viewport.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("createGrid (viewport + planning)", () => {
  it("setViewport recomputes visible range and fetches uncached ranges", async () => {
    /* construct with 10_000 rows, initial fetch loads [0,500]; scroll to scrollTop=32*5000;
       advance scheduler; assert adapter.getRows called with offset ≈ 5000-prefetchRows */
  });

  it("uses loaded-window extent (not Infinity) for visible-range math in incremental mode", async () => {
    /* construct with an adapter declaring pagination: "offset", totalCount: "none";
       initial fetch loads [0,50]; assert snapshot.viewport visible range respects 50 as the upper
       bound; assert computeVisibleRange was not called with totalRows: Infinity (e.g. by
       observing that scrollTop > 50 * rowHeight produces firstIndex clamped to 49). */
  });

  it("emits one events.scroll per scheduler tick regardless of intra-tick setViewport count", () => { /* … */ });

  it("drops a stale response whose viewQueryKey no longer matches; emits diagnostic", async () => {
    /* slow adapter; setFilter (changes viewQueryKey) while a request is in flight; let the slow
       response arrive; assert queryState was not regressed; assert events.diagnostic emitted
       { kind: "query-result-dropped-stale" } */
  });

  it("aborts in-flight requests when superseded", async () => { /* assert AbortController.aborted */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `setViewport` + `planAndFetch`:

```ts
const planAndFetch = () => {
  if (destroyed) return;
  const localGen = ++generation;
  // Scroll extent depends on planner mode:
  //   - random-access: use computeTotalForScrollExtent (clamps approximate via observedTerminalCount)
  //   - incremental-window: use the loaded-window extent (sum of cached entry lengths for the
  //     current view query). This is the only honest extent when the adapter cannot report a
  //     total; computeVisibleRange must not be called with `Number.POSITIVE_INFINITY` because the
  //     visible range is bounded by what's loaded, not by what *could* exist.
  const totalRows =
    plannerMode === "random-access"
      ? (computeTotalForScrollExtent({
          precision: adapter.capabilities.totalCount,
          estimatedTotalCount: latestEstimatedTotalCount,
          observedTerminalCount: latestObservedTerminalCount,
        }) ?? loadedRowCount)
      : loadedRowCount;
  const visible = computeVisibleRange(snapshot.viewport, {
    totalRows,
    prefetchRows,
  });
  const ranges = planRanges(plannerMode, buildPlanInput(visible));
  for (const range of ranges) {
    const rangeKey = unwrapOk(canonicalizeRange(range));
    if (rowCache.get(currentViewQueryKey, rangeKey)?.state === "success") continue;
    const controller = new AbortController();
    inFlight.set(`${currentViewQueryKey}|${rangeKey}`, controller);
    rowCache.markLoading(currentViewQueryKey, rangeKey, range, deriveStartIndex(range));
    void adapter.getRows({ ...currentViewQuery, range }, { signal: controller.signal }).then((result) => {
      inFlight.delete(`${currentViewQueryKey}|${rangeKey}`);
      if (destroyed || localGen !== generation) {
        diagnosticChannel.emit({ kind: "query-result-dropped-stale", details: { viewQueryKey: currentViewQueryKey, rangeKey } });
        return;
      }
      if (!result.ok) { /* commitError + reduceQueryState visible-range-error */ return; }
      /* commitSuccess + reduceQueryState visible-range-success + project the visible cache entry into
         snapshot.rows / snapshot.rowsStartIndex / snapshot.rowIdByIndex + notify subscribers +
         protect visible range */
    });
  }
};

const setViewport = (partial: Partial<ViewportState>): AdapterResult<void> => {
  if (destroyed) return err(gridError("lifecycle", "Grid has been destroyed."));
  subscriptionsStore.update((s) => ({ ...s, viewport: { ...s.viewport, ...partial } }));
  scheduleScrollEmit();
  scheduler.scheduleFrame(planAndFetch);
  return ok(undefined);
};
```

`scheduleScrollEmit` uses `scheduler.scheduleFrame` to emit at most one `events.scroll` per tick.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.viewport.test.ts
git commit -m "feat(core): wire viewport math, range planning, and abort-on-supersede"
```

### Task 19: Column and state mutators

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `setColumnOverlays`, `setColumnOrder`, `setColumnWidth`, `setColumnVisibility`, `setColumnPinning`, `setSelection`, `applyState` to `GridApi<TRow>`)
- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.columns.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("createGrid (column + state mutators)", () => {
  it("setColumnOverlays re-runs normalization; returns validation error on schema override", () => { /* … */ });
  it("setColumnOrder writes to GridState.columns.order without triggering a refetch", () => { /* … */ });
  it("setColumnWidth writes to GridState.columns.widths", () => { /* … */ });
  it("setColumnVisibility writes to GridState.columns.hidden", () => { /* … */ });
  it("setColumnPinning writes to GridState.columns.pinned", () => { /* … */ });
  it("setSelection stores the runtime Selection on the snapshot", () => { /* runtime Set-backed shape */ });
  it("applyState rejects state that sorts by a view-only column with validation error; previous state retained", () => { /* … */ });
  it("applyState rejects state with non-empty groupBy until Phase 8", () => { /* … */ });
  it("applyState that changes the view query triggers a fetch", () => { /* … */ });
  it("getState round-trips through applyState: applyState(getState()) is a no-op on snapshot identity", () => { /* … */ });
  it("getState returns array-backed selection via serializeSelection", () => { /* assert kind: 'explicit', rowIds is Array */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `setColumnOverlays`, granular `setColumn*` (which only mutate `GridState.columns` + emit snapshot, no refetch), `setSelection(selection: Selection<TRow>)`, `applyState(state, opts?)`, and `getState()`.

`applyState(state)` validates against the *current* normalized column list. If `state.sort` / `state.filter` / `state.groupBy` / `state.aggregations` references an unknown id or a View-only Column, return `err(gridError("validation", ...))` and leave snapshot unchanged. Non-empty `groupBy` / `aggregations` return `err(gridError("validation", "Grouped rendering is not yet supported (Phase 8)."))`. On a successful `applyState`, `state.selection` (array-backed `GridStateSelection<TRow>`) is converted via `deserializeSelection(state.selection)` into the runtime `Selection<TRow>` (Set-backed) before being written to the snapshot.

`getState()` mirrors the inverse: build a `GridState<TRow>` from the current snapshot and convert the runtime `Selection<TRow>` to `GridStateSelection<TRow>` via `serializeSelection(snapshot.selection)`. This keeps the public `GridState` JSON-serializable for Phase 14's URL sync.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.columns.test.ts
git commit -m "feat(core): add column overlay, column state, and applyState mutators"
```

### Task 20: Adapter subscribe + patches + refetch + invalidate

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `refetch` and `invalidate` to `GridApi<TRow>`)
- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.patches.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("createGrid (live updates)", () => {
  it("routes adapter onPatches through the patch queue and updates the row cache", async () => { /* … */ });
  it("routes adapter onInvalidate through gridApi.invalidate; transitions to refreshing", async () => { /* … */ });
  it("invalidate(reason) clears the current view's cache and re-fetches", async () => { /* … */ });
  it("refetch() re-issues fetches for currently-visible ranges only", async () => { /* … */ });
  it("notifyCell fires for each (rowId, columnId) touched by a cell-update flush", async () => { /* … */ });
  it("notifyRow fires once per affected rowId on a cell-update flush (regardless of which fields)", async () => {
    /* subscribeRow(r1) + subscribeCell(r1, amount).
       Flush a cell-update for (r1, amount) → both fire.
       Flush a cell-update for (r1, status) → row listener fires; (r1, amount) cell listener does NOT. */
  });
  it("notifyRow fires on row-update and on structural patches affecting the row", async () => {
    /* row-update(r1): notifyRow(r1) fires.
       row-delete(r1): notifyRow(r1) fires.
       row-move with rowId === r1: notifyRow(r1) fires. */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** adapter subscription, `refetch`, `invalidate`. The patch queue's `onFlush` walks flushed patches in order:

- **`cell-update(rowId, field, value)`**: mutate the cache entry's row at `field`; call `notifyCell(rowId, field)` and `notifyRow(rowId)`.
- **`row-update(rowId, row, previousRow)`**: replace the cache entry's row; call `notifyCell(rowId, field)` for **every** field whose value changed between `previousRow` and `row` (diffed at flush time), then `notifyRow(rowId)` once. Use the precomputed diff to keep cell-level subscribers from over-notifying on unchanged fields.
- **structural patches** (`row-insert` / `row-delete` / `row-move`): call `rowCache.applyStructuralPatch(...)`; on `applied`, call `notifyRow(rowId)` for the affected row (so per-row subscribers in the visible window re-render with the new row identity / removal); on invalidation, call `gridApi.invalidate(reason)` for the range so the renderer re-fetches and rebuilds.
- `onInvalidate` from the queue routes through `gridApi.invalidate(reason)`.

No grid-level snapshot notification is emitted for pure cell-value mutations that preserve the rendered range identity. `subscriptionsStore.update(s => s)` is intentionally a no-op; hot paths use `notifyCell` / `notifyRow` so React only wakes the affected cell wrappers. Structural patches or range replacements that change `snapshot.rows` / `rowsStartIndex` / `rowIdByIndex` still publish a normal snapshot update.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.patches.test.ts
git commit -m "feat(core): wire adapter subscriptions, refetch, and invalidate"
```

### Task 21: Destroy semantics + lifecycle guards

**Files:**

- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.destroy.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
describe("createGrid (destroy)", () => {
  it("destroy() is idempotent", () => { /* call twice; no throw; pending counts both zero */ });
  it("destroy() cancels all scheduled frame and timer tasks", () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id, scheduler });
    grid.setFilter({ kind: "predicate", predicate: { field: "amount", op: "gt", value: 0 } });
    expect(scheduler.pendingTimerCount()).toBeGreaterThan(0);
    grid.destroy();
    expect(scheduler.pendingTimerCount()).toBe(0);
    expect(scheduler.pendingFrameCount()).toBe(0);
  });

  it("destroy() aborts in-flight adapter requests", async () => { /* assert AbortController.signal.aborted */ });

  it("destroy() unsubscribes from adapter live updates", () => { /* assert unsubscribe fn called */ });

  it("public mutators return lifecycle error after destroy", () => {
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id });
    grid.destroy();
    const r = grid.setFilter(undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("lifecycle");
  });

  it("adapter responses arriving after destroy do not mutate state", async () => { /* generation guard */ });

  it("subscriber listeners are not invoked after destroy", () => { /* listener was registered, no calls after destroy */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

```ts
const destroy = () => {
  if (destroyed) return;
  destroyed = true;
  generation += 1;                   // any pending response checks `localGen !== generation`
  pendingDebounce?.cancel();
  pendingScrollEmit?.cancel();
  for (const cancel of frameCancels) cancel();
  for (const cancel of timerCancels) cancel();
  for (const controller of inFlight.values()) controller.abort();
  inFlight.clear();
  adapterUnsubscribe?.();
  patchQueue?.dispose?.();
  subscriptionsStore.destroy();      // no further notifications
};
```

Every public mutator first checks `destroyed`; if true, return `err(gridError("lifecycle", "Grid has been destroyed."))`. `destroy` itself returns `void` (per Q7's decision).

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.destroy.test.ts
git commit -m "feat(core): add destroy lifecycle with generation guard and listener teardown"
```

### Task 22: Imperative commands + multi-grid headless surface

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (add `scrollToRow`, `focusRow`, `highlight`, `clearHighlight`, and the `_notify*` / `_ack*` shell bridges to `GridApi<TRow>`)
- Modify: `packages/core/src/grid/create-grid.ts`
- Test: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write failing tests**

- `scrollToRow(rowId)` returns `ok` and writes `pendingScrollRequest` to snapshot when the row is in the cache; returns `validation` when the row is not loaded.
- `focusRow(rowId)` returns `ok` and writes `pendingFocusRequest` with the first visible field when no `field` is supplied.
- `highlight(["r1","r2"], "paired")` updates `snapshot.highlights`; `clearHighlight("paired")` clears the class across both rows.
- `_notifyRowClick("r1", mods)` emits via `events.rowClick` with the supplied modifiers.
- `_notifyRowFocus("r1", "mouse")` emits via `events.rowFocus`.
- `_ackScrollRequest(id)` clears `pendingScrollRequest` only when ids match.

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** the commands. Bridge methods (`_notify*`, `_ack*`) are prefixed with `_` and excluded from the public-doc generation (Phase 21).

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.ts packages/core/src/grid/create-grid.commands.test.ts
git commit -m "feat(core): add imperative commands and multi-grid headless events"
```

### Task 23: Integration test — `createGrid` + `InMemoryAdapter` end-to-end

**Files:**

- Test: `packages/core/src/grid/create-grid.integration.test.ts`

- [ ] **Step 1: Write a sequence test**

```ts
describe("createGrid + InMemoryAdapter (integration)", () => {
  it("filters, sorts, scrolls, patches, and tears down without violating invariants", async () => {
    // 1. construct grid with 10_000 in-memory rows + ManualScheduler
    // 2. drain initial fetch; assert queryState reaches success
    // 3. setFilter to a predicate matching ~100 rows; tick; advance(filterDebounceMs); drain microtasks;
    //    assert refreshing → success with new viewQueryKey
    // 4. setSort by amount desc; tick; drain; assert success with another viewQueryKey
    // 5. setViewport scrollTop = 32 * 5000; tick; drain; assert visible range loaded
    // 6. dispatch a cell-update via adapter.setData; tick; assert exactly one cell-update applied
    //    and lastGood retained
    // 7. dispatch an onInvalidate co-emit; assert queued cell-update was dropped, state transitioned
    //    to refreshing, then success
    // 8. destroy(); assert mutators return lifecycle error, scheduler pendingCounts are 0
  });
});
```

- [ ] **Step 2-4: Implement, iterate red → green** — the test exists to *find* gaps, so expect to discover small bugs and patch them.

- [ ] **Step 5: Commit**

```sh
git add packages/core/src/grid/create-grid.integration.test.ts
git commit -m "test(core): integration test for createGrid + InMemoryAdapter lifecycle"
```

### Task 24: Public exports + testing subpath

**Files:**

- Modify: `packages/core/src/index.ts`
- Create: `packages/core/src/testing/index.ts`
- Modify: `packages/core/package.json`
- Modify: `tsdown.config.ts`

- [ ] **Step 1: Update `packages/core/src/index.ts`**

Append the new public surface:

```ts
export { createGrid, GridConfigError } from "./grid/create-grid";
export type {
  CreateGridOptions,
  GridApi,
  GridSnapshot,
  GridQueryState,
  LastGoodSnapshot,
  ViewportState,
  ColumnLayoutState,
  ScrollToRowOptions,
} from "./grid/grid-api";
export type { ColumnOverlay, FormatContext, NormalizedColumn } from "./grid/column-overlay";
export { normalizeColumns } from "./grid/column-normalization";
export { defaultFormatValue } from "./grid/default-format-value";
export {
  canonicalizeQuery,
  canonicalizeViewQuery,
  canonicalizeRange,
  validateSerializableValue,
} from "./grid/query-key";
export { createDefaultScheduler } from "./grid/scheduler";
export type { Scheduler } from "./grid/scheduler";
export type { Observable } from "./grid/events";
export type {
  KeyModifiers,
  RowClickEvent,
  RowFocusEvent,
  GridScrollEvent,
} from "./grid/events";
export type { GridDiagnosticEvent } from "./grid/diagnostic";
```

- [ ] **Step 2: Create `packages/core/src/testing/index.ts`**

```ts
export { adapterContract } from "./adapter-contract";
export type { ContractRow, AdapterContractOptions } from "./adapter-contract";
export { createManualScheduler } from "./manual-scheduler";
export type { ManualScheduler } from "./manual-scheduler";
```

- [ ] **Step 3: Update `packages/core/package.json`**

```json
{
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./testing": {
      "types": "./dist/testing/index.d.ts",
      "import": "./dist/testing/index.js"
    }
  },
  "scripts": {
    "build": "tsdown src/index.ts src/testing/index.ts --format esm --platform neutral --dts --clean --out-dir dist --sourcemap"
  }
}
```

- [ ] **Step 4: Update `tsdown.config.ts`** to pass both entries for the core package:

```ts
const entriesFor = (name: string): string[] => {
  const entries = [join("packages", name, "src", "index.ts")];
  const testing = join("packages", name, "src", "testing", "index.ts");
  if (existsSync(testing)) entries.push(testing);
  return entries;
};

export default defineConfig(
  packageNames.map((name) => ({
    entry: entriesFor(name),
    outDir: join("packages", name, "dist"),
    /* unchanged: format, platform, fixedExtension, dts, clean, sourcemap */
  })),
);
```

- [ ] **Step 5: Run `bun run build` and `bun run typecheck`**

Expected: clean build emits `dist/index.js` and `dist/testing/index.js` for `@hbfs-grid/core`; typecheck passes for every package referencing the new exports.

- [ ] **Step 6: Commit**

```sh
git add packages/core/src/index.ts packages/core/src/testing/index.ts packages/core/package.json tsdown.config.ts
git commit -m "feat(core): export grid runtime and testing subpath"
```

### Task 25: Final review

- [ ] **Step 1: Review `src/index.ts` and `src/testing/index.ts`**

No internal helpers leaked. Names match `CONTEXT.md` (Schema Column, Column Overlay, View-only Column, FocusedCell, etc.) and the public-API section above.

- [ ] **Step 2: Lint, typecheck, test, coverage, build**

```sh
bun run lint
bun run typecheck
bun run test
bun run test:coverage
bun run build
```

Expected: lint clean, typecheck clean, all unit and contract tests green, coverage > 90 % on `src/grid/**`, build emits both dist bundles for `@hbfs-grid/core`.

- [ ] **Step 3: Update `docs/plans/INDEX.md`** — flip Phase 2's status row to `⌛ plan written, implementation underway` (or `☑` after merge).

- [ ] **Step 4: Commit**

```sh
git add packages/core docs/plans/INDEX.md
git commit -m "chore(core): finalize phase 2 api"
```

## Exit Criteria

- [ ] `createGrid(options)` returns a `GridApi<TRow>` that reaches `success` when an InMemoryAdapter resolves; transitions are observable via `subscribe + getSnapshot`. Construction throws `GridConfigError` (an `Error` subclass carrying a typed `GridError`) on normalization failure or on non-empty `groupBy`/`aggregations` in `initialState`.
- [ ] `enabled: false` keeps the grid `idle` until `start()` is called: no fetch is scheduled, no `adapter.subscribe` is invoked, no scheduler tasks are queued, no live-patch observer exists. `start()` is idempotent. `destroy()` is idempotent; post-destroy mutators return `lifecycle` error. Construction with `enabled: false` is allocation + normalization only; React's `useMemo` may invoke it for renders that never commit and the unused instance is safe to GC.
- [ ] `gridApi.subscribeRow(rowId, listener)` fires on every patch affecting `rowId` (any `cell-update` for any field of `rowId`, any `row-update`, any structural patch on `rowId`). Used by overlay `formatValue` formatters that may depend on cross-field row state; per-cell subscribers remain available for value-only formatters.
- [ ] Filter, sort, column overlays/order/width/visibility/pinning, viewport, scroll/focus intents, selection, highlights all round-trip through `GridApi` methods. (`setGroupBy` / `setAggregations` are not exposed in Phase 2 — added in Phase 8.)
- [ ] `GridSnapshot` projects visible row identity for renderers: `rows`, `rowsStartIndex`, and `rowIdByIndex` are always aligned (`rowIdByIndex[i]` is the row id for `rows[i]`, and `rowsStartIndex + i` is the absolute materialized index). Phase 3 virtualization depends on this contract.
- [ ] Range planner selection follows `(pagination + totalCount)` per ADR-0002 refinement; the incremental-window planner covers cursor adapters *and* offset adapters whose `totalCount: "none"` (via synthesized offsets). `computeTotalForScrollExtent` clamps on reveal for `approximate` totalCount.
- [ ] Per-range cache entries observe `loading | success | error`; grid-level `queryState` synthesizes `idle | loading | success | refreshing | error`; `lastGood` preserved on `error`/`refreshing`; aborted-by-supersession transitions are not surfaced.
- [ ] During `refreshing` and `error`, `snapshot.rows` / `snapshot.rowsStartIndex` / `snapshot.rowIdByIndex` continue to reflect the previously rendered range until a new range's `commitSuccess` replaces them. Renderers read those three fields uniformly regardless of `queryState.kind`; `lastGood` is metadata, not a parallel render source.
- [ ] `gridApi.getRow(rowId)` returns the row from the row cache (or `undefined` when not loaded); `gridApi.getFormattedCellValue(rowId, columnId)` resolves overlay `formatValue` (or `defaultFormatValue` for the schema type) and reads fresh state at call time so cell-update patches reflect immediately. Both are first-class Phase 2 methods.
- [ ] `defaultFormatValue` is exported from `@hbfs-grid/core` with per-`ColumnType` defaults (Intl-cached number/currency/date, enum labels, boolean labels). The React shell imports it; core consumers (Phase 4 copy-as-TSV, Phase 15 Excel display mode, future non-React shells) reuse it.
- [ ] Patch queue coalesces cell/row patches correctly; structural patches preserve order; sparse-cache structural application either applies-locally or invalidates the affected range; backpressure triggers `onInvalidate` + diagnostic.
- [ ] `onInvalidate` co-emitted with patches discards the patches and transitions to `refreshing`.
- [ ] Multi-grid headless events (`events.rowClick`/`rowFocus`/`scroll`/`diagnostic`) deliver per-channel; `scrollToRow`/`focusRow` write intent to snapshot and respect strict "row must be loaded" semantics; `highlight`/`clearHighlight` round-trip through `snapshot.highlights`.
- [ ] Query canonicalization is pure, rejects empty `and`/`or`, sorts+dedupes `in`/`notIn` arrays, preserves `between` order, encodes `Date`/`NaN`/`Infinity`, validates serializable values.
- [ ] Column normalization rejects schema overrides, view-only `field` references, the three duplicate-id cases, and saved-state references to View-only Columns.
- [ ] `@hbfs-grid/core/testing` exports `createManualScheduler` and the existing `adapterContract`; both packages build cleanly.
- [ ] Coverage > 90 % on `packages/core/src/grid/**`.
- [ ] No DOM, React, or browser globals at module load (test by importing `@hbfs-grid/core` in a `node --experimental-vm-modules` script in CI; covered by Vitest's `node` environment).

## Risks And Mitigations

- **GridApi surface bloat.** Mitigation: keep mutators returning `AdapterResult<void>` so unhappy paths don't leak into the call signature; document each method in the JSDoc with one-line semantics.
- **Subscriber notification storms.** Mitigation: snapshot updates that don't change reference (`updater returns prev`) do not notify; per-cell channels only fire when the value at `(rowId, columnId)` actually changes. Asserted in subscriptions tests.
- **Phase 3 renderer contract drift.** Mitigation: `GridSnapshot.rowsStartIndex` and `GridSnapshot.rowIdByIndex` are part of the Phase 2 public snapshot contract, projected from `RowCacheEntry.startIndex` / `rowIdByIndex` alongside `rows`. Phase 3 row virtualization must not infer row ids or absolute indexes from array position alone.
- **Sparse-cache structural bookkeeping mistakes.** Mitigation: every structural patch routes through `row-cache.applyStructuralPatch` whose unit tests enumerate the locally-exact vs invalidate cases; Task 13's tests are the failure-mode net.
- **Scheduler leakage.** Mitigation: every `scheduleFrame`/`scheduleAfter` call captures the cancel handle in a registry that `destroy()` walks; tests assert `manualScheduler.pendingFrameCount()` and `pendingTimerCount()` are 0 after `destroy()`.
- **Adapter response arrival after destroy.** Mitigation: each `getRows` call tags the in-flight `AbortController` with the current `generation` integer; on destroy, generation is bumped and any response with a stale generation is dropped without state mutation.
- **`viewQueryKey` drift between cache and state machine.** Mitigation: only `setViewQuery` recomputes `viewQueryKey`; the state machine receives the key as an event payload, so reducer purity is preserved.
- **Backpressure misfires.** Mitigation: thresholds are configurable per-grid; default thresholds (10000 raw, 1000 structural, 1000 ms age) are documented as pessimistic Phase 2 starting points to be tuned in Phase 13.
- **InMemoryAdapter assumptions leaking.** Mitigation: integration test uses `InMemoryAdapter` but every behavioral assertion is framed against capability-declared semantics; future REST/DevExtreme adapters reuse the same integration test surface in Phase 16/17.

## Implementation Notes

> Reserved for post-implementation insertion (mirroring Phase 1's pattern). Capture refinements that emerge during execution so Phase 3+ does not re-litigate.
