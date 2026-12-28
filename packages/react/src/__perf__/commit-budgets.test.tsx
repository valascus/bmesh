// @vitest-environment happy-dom
/**
 * Deterministic render-count gates (PF-COMMITS, PF-CELLS, PF-FOCUS, PF-SELECT, PF-HSCROLL, INV-9).
 *
 * Mounts the real <BMesh> over the synthetic 100k-row adapter (perf/fixtures) in happy-dom with a
 * stubbed 1440×900 viewport, drives each interaction, and counts React commits and component
 * renders with the DevTools-hook tally (./test-profiler). The counts are written to
 * perf/results/commit-counts.json and must not exceed perf/commit-budgets.json (a ratchet: each
 * optimisation lowers the budget in the same commit).
 */
import { readTally, resetTally, type RenderTally } from "./test-profiler";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { act, cleanup, render } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import { Sel, createGrid, scopedSelection, interactionOf, type GridApi } from "@bmesh/core";
import { columnGroups } from "../columns/column-groups";
import { BMesh } from "../components/bmesh";
import { columnBudgetFor, mainPrefixOf, visibleColumnRange } from "../components/horizontal-window";
import { useGridApi } from "../hooks/use-grid-api";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import {
  createManualScheduler,
  createSyntheticAdapter,
  perfGetRowId,
  type ManualScheduler,
  type PerfRow,
  type SyntheticAdapter,
} from "@bmesh/core/testing";

const ROOT = resolve(__dirname, "../../../..");
const RESULTS = resolve(ROOT, "perf/results/commit-counts.json");
const BUDGETS = resolve(ROOT, "perf/commit-budgets.json");
const VIEWPORT_HEIGHT = 900;
const VIEWPORT_WIDTH = 1440;
const ROW_HEIGHT = 32;

type Scenario = {
  commits: number;
  cellRenders: number;
  rowRenders: number;
  totalRenders: number;
  adapterCalls: number;
  customCellRenders: number;
  /** Data rows mounted after the scenario (PF-OVERSCAN). */
  mountedRows?: number;
  /** Frames the scenario spanned, when it is per-frame (PF-DRAG). */
  frames?: number;
  /** Set when the scenario threw (e.g. the viewport unmounted mid-scroll). */
  failed?: string;
};
const results: Record<string, Scenario> = {};

let customCellRenders = 0;
/** Two app cell renderers, as an app has: they count every app-renderer invocation. */
const overlays: readonly ReactColumnOverlay<PerfRow>[] = [
  {
    id: "status",
    renderCell: ({ value }) => {
      customCellRenders += 1;
      return <span>{String(value)}</span>;
    },
  },
  {
    id: "c06",
    renderCell: ({ value }) => {
      customCellRenders += 1;
      return <b>{String(value)}</b>;
    },
  },
];

const sum = (record: Record<string, number>, names: readonly string[]): number =>
  names.reduce((total, name) => total + (record[name] ?? 0), 0);

const record = (name: string, tally: RenderTally, adapterCalls: number, custom: number): void => {
  const total = Object.values(tally.renders).reduce((a, b) => a + b, 0);
  results[name] = {
    commits: tally.commits,
    cellRenders: sum(tally.renders, ["Cell", "DefaultTextCell", "CustomCell"]),
    rowRenders: sum(tally.renders, ["VirtualRow", "GroupRow"]),
    totalRenders: total,
    adapterCalls,
    customCellRenders: custom,
  };
};

/**
 * Determinism (DV-00-8): no wall clock anywhere. The grid runs on a manual scheduler (frames and
 * grid timers run only when `settle()` drains them) and every other timer — setTimeout,
 * setInterval, requestAnimationFrame (the announcer, the React shell) — is a Vitest fake timer.
 * Counts therefore do not depend on machine load.
 */
let scheduler: ManualScheduler = createManualScheduler();

/** A macrotask turn (not a timed sleep): drains every queued microtask (adapter promises). */
const drainMicrotasks = (): Promise<void> =>
  new Promise<void>((resolveTurn) => {
    setImmediate(resolveTurn);
  });

const pendingWork = (): { frames: number; timers: number; fakeTimers: number } => ({
  frames: scheduler.pendingFrameCount(),
  timers: scheduler.pendingTimerCount(),
  fakeTimers: vi.getTimerCount(),
});
const isIdle = (): boolean => {
  const pending = pendingWork();
  return pending.frames === 0 && pending.timers === 0 && pending.fakeTimers === 0;
};

/** Grid timers (debounces) advance in 50 ms virtual steps, one step per settle round. */
const TIMER_STEP_MS = 50;

/**
 * Drain manual frames, grid timers, fake timers and microtasks until two consecutive rounds find
 * nothing pending (bounded). Never sleeps in real time.
 */
const settle = async (): Promise<void> => {
  let idleRounds = 0;
  for (let i = 0; i < 200 && idleRounds < 2; i += 1) {
    const wasIdle = isIdle();
    await act(async () => {
      scheduler.tick();
      if (scheduler.pendingTimerCount() > 0) scheduler.advance(TIMER_STEP_MS);
      vi.runOnlyPendingTimers();
      await drainMicrotasks();
    });
    idleRounds = wasIdle && isIdle() ? idleRounds + 1 : 0;
  }
};

/** Nothing may be pending at the edges of a measurement window. */
const expectIdle = (where: string): void => {
  expect(pendingWork(), `${where}: pending frames/timers`).toEqual({
    frames: 0,
    timers: 0,
    fakeTimers: 0,
  });
};

const viewportEl = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>(".bmesh-viewport");
  if (!el) throw new Error("viewport not mounted");
  return el;
};

const measure = async (
  name: string,
  adapter: SyntheticAdapter,
  action: () => void | Promise<void>,
): Promise<RenderTally> => {
  await settle();
  expectIdle(`${name} (before)`);
  resetTally();
  customCellRenders = 0;
  const callsBefore = adapter.calls;
  await act(async () => {
    await action();
  });
  await settle();
  expectIdle(`${name} (after)`);
  const tally = readTally();
  record(name, tally, adapter.calls - callsBefore, customCellRenders);
  results[name]!.mountedRows = document.querySelectorAll("[data-bmesh-row-id]").length;
  return tally;
};

const scrollTo = (top: number, left?: number): void => {
  const el = viewportEl();
  el.scrollTop = top;
  if (left !== undefined) el.scrollLeft = left;
  el.dispatchEvent(new Event("scroll"));
};

beforeAll(() => {
  const isViewport = (el: Element): boolean => el.classList?.contains("bmesh-viewport") ?? false;
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? VIEWPORT_HEIGHT : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? VIEWPORT_WIDTH : 0;
    },
  });
});

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  scheduler = createManualScheduler();
});

afterEach(async () => {
  cleanup();
  // Run the deferred destroy and any timer the unmount scheduled, then return to real timers.
  await settle();
  vi.useRealTimers();
});

afterAll(() => {
  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
  // eslint-disable-next-line no-console
  console.table(results);
});

let forceParentRender: (() => void) | undefined;

/** Builds the grid on the manual scheduler and hands it to `<BMesh api>`. */
const Harness = ({ api }: { api: GridApi<PerfRow> }) => {
  const [, setTick] = useState(0);
  forceParentRender = () => setTick((tick) => tick + 1);
  // Started after the first commit, as useGridApi does (the viewport is measured first).
  useLayoutEffect(() => {
    api.start();
    return () => api.destroy();
  }, [api]);
  return <BMesh api={api} />;
};

/**
 * `useGridApi` harness for the inline-columns regression: it exercises the hook itself, so it runs
 * on the default scheduler, whose rAF/setTimeout are the fake timers `settle()` drains.
 */
const HookHarness = ({
  adapter,
  onApi,
}: {
  adapter: SyntheticAdapter;
  onApi: (api: GridApi<PerfRow>) => void;
}) => {
  const [, setTick] = useState(0);
  forceParentRender = () => setTick((tick) => tick + 1);
  // An app that builds its column array during render.
  const columns = [...overlays];
  const api = useGridApi<PerfRow>({
    adapter,
    getRowId: perfGetRowId,
    columns,
    rowHeight: ROW_HEIGHT,
  });
  onApi(api);
  return <BMesh api={api} />;
};

const mount = async (
  inlineColumns = false,
  options: Partial<Parameters<typeof createGrid<PerfRow>>[0]> = {},
): Promise<{ adapter: SyntheticAdapter; api: () => GridApi<PerfRow> }> => {
  const adapter = createSyntheticAdapter({ rowCount: 100_000 });
  if (inlineColumns) {
    let current: GridApi<PerfRow> | undefined;
    render(
      <HookHarness
        adapter={adapter}
        onApi={(api) => {
          current = api;
        }}
      />,
    );
    await settle();
    return { adapter, api: () => current! };
  }
  const api = createGrid<PerfRow>({
    selection: scopedSelection(),
    adapter,
    getRowId: perfGetRowId,
    columns: overlays,
    rowHeight: ROW_HEIGHT,
    scheduler,
    enabled: false,
    ...options,
  });
  render(<Harness api={api} />);
  await settle();
  return { adapter, api: () => api };
};

interface ScenarioSpec {
  name: string;
  /**
   * BASELINE BUG: the scenario is known to break before the fix that owns it (`it.fails`).
   * The fixing commit removes the flag.
   */
  baselineBug?: string;
  /** Runs after mount, before counting. */
  prepare?: (ctx: MountedGrid) => Promise<void> | void;
  action: (ctx: MountedGrid) => Promise<void> | void;
}

type MountedGrid = { adapter: SyntheticAdapter; api: () => GridApi<PerfRow> };

const focusRowId = (ctx: MountedGrid): string => ctx.api().getSnapshot().rows[10]?.rowId ?? "r10";

const cellOf = (rowId: string, columnId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  );
const pointer = (type: string, target: HTMLElement | null): void => {
  target?.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      pointerId: 1,
    }),
  );
};
/** PF-DRAG: frames of a drag-select; 3 pointermoves per frame, each onto the next row. */
const DRAG_FRAMES = 5;

const scenarios: readonly ScenarioSpec[] = [
  { name: "vertical scroll: 1 row", action: () => scrollTo(ROW_HEIGHT * 20) },
  {
    name: "vertical scroll: 10 steps of 1 row",
    // Was a baseline bug (exact-gap planning + FIFO eviction emptied the window and the loading
    // overlay unmounted the viewport). The viewport now stays mounted while the window refills;
    // the request count (adapterCalls) is P3's block-cache work.
    prepare: async () => {
      scrollTo(ROW_HEIGHT * 20);
      await settle();
    },
    action: async () => {
      for (let i = 1; i <= 10; i += 1) {
        scrollTo(ROW_HEIGHT * (20 + i));
        await settle();
      }
    },
  },
  {
    name: "vertical scroll: 5 px (same rows)",
    prepare: async () => {
      scrollTo(ROW_HEIGHT * 20);
      await settle();
    },
    action: () => scrollTo(ROW_HEIGHT * 20 + 5),
  },
  { name: "horizontal scroll: 40 px", action: () => scrollTo(0, 40) },
  {
    name: "focus move: ArrowDown",
    prepare: async (ctx) => {
      await act(async () => {
        ctx.api().focusCell(focusRowId(ctx), "amount");
      });
    },
    action: () => {
      viewportEl().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    },
  },
  {
    name: "selection toggle: ctrl+click row",
    action: (ctx) => {
      const row = document.querySelector<HTMLElement>(`[data-bmesh-row-id="${focusRowId(ctx)}"]`);
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    },
  },
  {
    name: "drag-select: 5 frames x 3 pointermoves",
    action: async (ctx) => {
      const ids = ctx
        .api()
        .getSnapshot()
        .rows.map((row) => row.rowId);
      pointer("pointerdown", cellOf(ids[2]!, "amount"));
      let row = 3;
      for (let frame = 0; frame < DRAG_FRAMES; frame += 1) {
        for (let i = 0; i < 3; i += 1) {
          pointer("pointermove", cellOf(ids[row]!, "amount"));
          row += 1;
        }
        await settle();
      }
      pointer("pointerup", cellOf(ids[row - 1]!, "amount"));
    },
  },
  {
    name: "select all: Ctrl+A",
    action: () => {
      viewportEl().dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    },
  },
  {
    name: "column resize: setColumnWidth",
    action: (ctx) => void ctx.api().setColumnWidth("amount", 140),
  },
  {
    name: "sort change: amount desc",
    action: (ctx) => void ctx.api().setSort([{ field: "amount", direction: "desc" }]),
  },
  {
    name: "live: 500 cell patches on visible rows",
    action: (ctx) => {
      const ids = ctx
        .api()
        .getSnapshot()
        .rows.map((row) => row.rowId);
      ctx.adapter.emit(
        Array.from({ length: 500 }, (_, i) => ({
          kind: "cell-update" as const,
          rowId: ids[i % ids.length]!,
          field: "amount" as const,
          value: i,
          previousValue: i - 1,
        })),
      );
    },
  },
  {
    name: "parent re-render ×10 (stable props)",
    action: async () => {
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          forceParentRender?.();
        });
        await settle();
      }
    },
  },
];

describe("render budgets (deterministic, happy-dom)", () => {
  it("mount (100k rows)", async () => {
    resetTally();
    customCellRenders = 0;
    const { adapter } = await mount();
    record("mount (100k rows)", readTally(), adapter.calls, customCellRenders);
    expect(document.querySelectorAll("[data-bmesh-row-id]").length).toBeGreaterThan(0);
  });

  for (const scenario of scenarios) {
    (scenario.baselineBug ? it.fails : it)(scenario.name, async () => {
      const ctx = await mount();
      await scenario.prepare?.(ctx);
      try {
        await measure(scenario.name, ctx.adapter, () => scenario.action(ctx));
      } catch (error) {
        // Record a broken scenario (e.g. the viewport unmounting mid-scroll) instead of hiding it.
        results[scenario.name] = {
          ...(results[scenario.name] ?? {
            commits: -1,
            cellRenders: -1,
            rowRenders: -1,
            totalRenders: -1,
            adapterCalls: -1,
            customCellRenders: -1,
          }),
          failed: String(error instanceof Error ? error.message : error),
        };
      }
      expect(
        document.querySelector(".bmesh-viewport"),
        `${scenario.name}: viewport kept`,
      ).not.toBeNull();
      expect(results[scenario.name]?.failed, `${scenario.name}: scenario threw`).toBeUndefined();
    });
  }

  // Fixed by the P0 useGridApi rewrite (gridKey lifecycle, columns applied in place): an inline
  // `columns` array used to rebuild the grid on every render until React aborted ("Maximum update
  // depth exceeded").
  it("parent re-render ×10 with inline columns", async () => {
    const { adapter } = await mount(true);
    await measure("parent re-render ×10 (inline columns)", adapter, async () => {
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          forceParentRender?.();
        });
        await settle();
      }
    });
  }, 60_000);

  it("stays within the committed budgets", () => {
    let budgets: Record<string, Partial<Scenario>> = {};
    try {
      budgets = JSON.parse(readFileSync(BUDGETS, "utf8")) as Record<string, Partial<Scenario>>;
    } catch {
      return; // No budget file yet (first baseline run).
    }
    for (const [scenario, limits] of Object.entries(budgets)) {
      const actual = results[scenario];
      if (!actual) continue;
      for (const [metric, limit] of Object.entries(limits)) {
        expect
          .soft(actual[metric as keyof Scenario] as number, `${scenario} / ${metric}`)
          .toBeLessThanOrEqual(limit as number);
      }
    }
  });
});

/**
 * P2 gates measured here (phase P2 §4, master plan §10.2), asserted as ≤ budget:
 * - PF-FOCUS: an arrow-key focus move re-renders ≤ 2 cells.
 * - PF-SELECT: a row toggle re-renders no row and only the toggled row's component cells; select
 *   all re-renders only the mounted rows' component cells (≤ affected rows × app renderers).
 * - PF-DRAG: a drag-select commits ≤ 1 per frame.
 * - PF-CELLS / PF-OVERSCAN: a 1-row scroll renders ≤ visible columns per entered row and keeps
 *   mounted ≤ visible + 20 + retained.
 */
describe("P2 render gates (PF-FOCUS, PF-SELECT, PF-DRAG, PF-CELLS, PF-OVERSCAN)", () => {
  const visibleRows = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT);
  it("PF-FOCUS: a focus move re-renders <= 2 cells", () => {
    const focus = results["focus move: ArrowDown"];
    expect(focus).toBeDefined();
    expect(focus!.cellRenders).toBeLessThanOrEqual(2);
  });
  it("PF-SELECT: re-renders <= affected visible rows' cells, no row re-render", () => {
    const toggle = results["selection toggle: ctrl+click row"];
    const all = results["select all: Ctrl+A"];
    expect(toggle).toBeDefined();
    expect(all).toBeDefined();
    expect(toggle!.rowRenders).toBe(0);
    expect(toggle!.cellRenders).toBeLessThanOrEqual(1 * overlays.length);
    expect(all!.rowRenders).toBe(0);
    // Affected rows for select-all are every MOUNTED row (visible + overscan): overscan rows must
    // show the new state when they scroll in, without a render.
    expect(all!.cellRenders).toBeLessThanOrEqual((all!.mountedRows ?? 0) * overlays.length);
  });
  it("PF-DRAG: a drag-select commits <= 1 per frame", () => {
    const drag = results["drag-select: 5 frames x 3 pointermoves"];
    expect(drag).toBeDefined();
    drag!.frames = DRAG_FRAMES;
    expect(drag!.commits / DRAG_FRAMES).toBeLessThanOrEqual(1);
  });
  it("PF-CELLS / PF-OVERSCAN: a 1-row scroll stays in budget", () => {
    const scroll = results["vertical scroll: 1 row"];
    expect(scroll).toBeDefined();
    const entered = Math.max(1, scroll!.rowRenders);
    // Host cells: only app-renderer (component) cells render, never more than the visible columns.
    expect(scroll!.cellRenders / entered).toBeLessThanOrEqual(overlays.length);
    expect(scroll!.mountedRows ?? Infinity).toBeLessThanOrEqual(visibleRows + 20 + 1);
  });
});

// ── Phase P2 acceptance tests: INV-9 render budgets (T-RN-01..05, 07, 09..11) ──────────────

/** Row elements of the Body (header and state rows excluded), in DOM order. */
const bodyRows = (): HTMLElement[] =>
  Array.from(
    document.querySelectorAll<HTMLElement>(".bmesh-viewport [role='row'][data-bmesh-row-id]"),
  );
const idOf = (row: HTMLElement): string => row.getAttribute("data-bmesh-row-id") ?? "";
const mountedIds = (): string[] => bodyRows().map(idOf);
const rowEl = (rowId: string): HTMLElement => {
  const el = bodyRows().find((row) => idOf(row) === rowId);
  if (!el) throw new Error(`row ${rowId} is not mounted`);
  return el;
};
const cellEl = (rowId: string, columnId: string): HTMLElement => {
  const el = rowEl(rowId).querySelector<HTMLElement>(`[data-bmesh-column-id="${columnId}"]`);
  if (!el) throw new Error(`cell ${rowId}/${columnId} is not mounted`);
  return el;
};

const VISIBLE_ROWS = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT);
const PREFETCH_COLUMNS = 3;
const CUSTOM_COLUMNS = overlays.length;

/** Columns visible at `scrollLeft` (pinned panes + the main columns that intersect the viewport). */
const visibleColumnCount = (api: GridApi<PerfRow>, scrollLeft = 0): number => {
  const { columnLayout } = api.getSnapshot();
  const [first, last] = visibleColumnRange(mainPrefixOf(columnLayout), scrollLeft, VIEWPORT_WIDTH);
  return columnLayout.visibleStart.length + columnLayout.visibleEnd.length + (last - first + 1);
};

describe("P2 render layer gates (INV-9)", () => {
  it("T-RN-01 a 1-row scroll renders only entered rows, ≤ visible columns each; mounted ≤ visible + 20 + retained", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const totalColumns = api.getSnapshot().columnLayout.visibleMain.length;
    // Adaptive column window (amended D-5): every column while they fit floor(1,400 / mounted
    // rows); this 32-column fixture fits, so a row mounts all of its columns and h-scroll never
    // re-windows. Wider grids mount the visible columns plus the prefetch on each side.
    const { viewport, columnLayout } = api.getSnapshot();
    const columnBudget = columnBudgetFor(viewport.containerHeight, viewport.rowHeight);
    expect(totalColumns).toBeLessThanOrEqual(columnBudget);
    const pinnedCount = columnLayout.visibleStart.length + columnLayout.visibleEnd.length;
    const cellBudget =
      totalColumns <= columnBudget
        ? pinnedCount + totalColumns
        : visibleColumnCount(api) + 2 * PREFETCH_COLUMNS;

    // PF-OVERSCAN: visible + 10 rows each side (+ retained: none yet).
    const bound = VISIBLE_ROWS + 20;
    expect(mountedIds().length).toBeGreaterThan(VISIBLE_ROWS);
    expect(mountedIds().length).toBeLessThanOrEqual(bound);

    const before = new Set(mountedIds());
    const tally = await measure("T-RN-01 scroll 1 row", ctx.adapter, () => scrollTo(ROW_HEIGHT));
    const entered = mountedIds().filter((id) => !before.has(id));
    expect(entered.length).toBe(1);
    expect(mountedIds().length).toBeLessThanOrEqual(bound);

    // PF-CELLS: only the entered row renders; rows that stay render 0 times.
    expect(tally.renders.VirtualRow ?? 0).toBe(entered.length);
    expect(tally.mounts.VirtualRow ?? 0).toBe(entered.length);
    expect(customCellRenders).toBeLessThanOrEqual(entered.length * CUSTOM_COLUMNS);
    expect(tally.renders.CustomCell ?? 0).toBeLessThanOrEqual(entered.length * CUSTOM_COLUMNS);
    for (const id of entered) {
      const cells = rowEl(id).querySelectorAll("[role='gridcell']").length;
      expect(cells, `cells of ${id}`).toBeLessThanOrEqual(cellBudget);
    }

    // Ten more single-row steps: the bound holds at every step and each step enters one row.
    for (let step = 2; step <= 11; step += 1) {
      const seen = new Set(mountedIds());
      resetTally();
      await act(async () => scrollTo(ROW_HEIGHT * step));
      await settle();
      expect(mountedIds().length, `step ${step}`).toBeLessThanOrEqual(bound);
      const fresh = mountedIds().filter((id) => !seen.has(id));
      expect(readTally().renders.VirtualRow ?? 0, `step ${step}`).toBe(fresh.length);
    }
  });

  it("T-RN-01 the focused row is retained outside the window and counts toward the bound", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const focusedId = api.getSnapshot().rows[0]!.rowId;
    await act(async () => {
      api.focusCell(focusedId, "amount");
    });
    await settle();
    await act(async () => scrollTo(ROW_HEIGHT * 5_000));
    await settle();
    const ids = mountedIds();
    expect(ids).toContain(focusedId); // E-31: retained
    const retained = 1;
    expect(ids.length).toBeLessThanOrEqual(VISIBLE_ROWS + 20 + retained);
  });

  it("T-RN-02 a same-window scroll commits 0; a window change commits ≤ 1 per frame", async () => {
    const ctx = await mount();
    await act(async () => scrollTo(ROW_HEIGHT * 20));
    await settle();

    // Same row window: 0 commits, 0 renders.
    const same = await measure("T-RN-02 same window", ctx.adapter, () =>
      scrollTo(ROW_HEIGHT * 20 + 5),
    );
    expect(same.commits).toBe(0);
    expect(same.renders.VirtualRow ?? 0).toBe(0);

    // One row per frame, and a wheel tick (100 px) per frame: ≤ 1 commit each.
    let top = ROW_HEIGHT * 20;
    for (const delta of [ROW_HEIGHT, ROW_HEIGHT, 100, 100, 100, ROW_HEIGHT]) {
      top += delta;
      resetTally();
      await act(async () => scrollTo(top));
      await settle();
      expect(readTally().commits, `scroll to ${top}`).toBeLessThanOrEqual(1);
    }

    // Several scroll events inside one frame coalesce into one publication.
    await settle();
    resetTally();
    await act(async () => {
      for (let i = 1; i <= 5; i += 1) scrollTo(top + ROW_HEIGHT * i);
    });
    await settle();
    expect(readTally().commits).toBeLessThanOrEqual(1);
  });

  it("T-RN-02 drag-select commits ≤ 1 per frame", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const [a, b, c] = api
      .getSnapshot()
      .rows.slice(3, 6)
      .map((row) => row.rowId) as [string, string, string];
    const fire = (type: string, el: Element, x: number, y: number): void => {
      el.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          pointerType: "mouse",
        }),
      );
    };
    await act(async () => fire("pointerdown", cellEl(a, "account"), 100, 100));
    await settle();

    // Frame 1..4: three pointermoves per frame (over different cells), one commit at most.
    const targets = [cellEl(b, "account"), cellEl(c, "account"), cellEl(b, "amount")];
    for (let frame = 1; frame <= 4; frame += 1) {
      resetTally();
      await act(async () => {
        targets.forEach((target, i) => fire("pointermove", target, 100 + frame * 10 + i, 120 + i));
      });
      await settle();
      expect(readTally().commits, `drag frame ${frame}`).toBeLessThanOrEqual(1);
    }
    // The drag did select a multi-cell range (the test is not vacuous).
    expect(api.getSnapshot().cellRanges?.length ?? 0).toBeGreaterThan(0);
    await act(async () => fire("pointerup", cellEl(c, "account"), 150, 130));
    await settle();
  });

  it("T-RN-03 the header and chrome never re-render on vertical scroll", async () => {
    const adapter = createSyntheticAdapter({ rowCount: 100_000 });
    const api = createGrid<PerfRow>({
      selection: scopedSelection(),
      adapter,
      getRowId: perfGetRowId,
      columns: overlays,
      rowHeight: ROW_HEIGHT,
      scheduler,
      enabled: false,
    });
    let toolbarRenders = 0;
    let bannerRenders = 0;
    const Toolbar = () => {
      toolbarRenders += 1;
      return (
        <div role="toolbar" aria-label="Tools">
          <button type="button">Add</button>
        </div>
      );
    };
    const Chrome = () => {
      useLayoutEffect(() => {
        api.start();
        return () => api.destroy();
      }, []);
      return (
        <BMesh
          api={api}
          aria-label="Items"
          toolbar={<Toolbar />}
          footer="count"
          overlay={<span>bulk</span>}
          renderBanner={() => {
            bannerRenders += 1;
            return <span>stale</span>;
          }}
        />
      );
    };
    render(<Chrome />);
    await settle();
    expect(document.querySelector("[role='columnheader']")).not.toBeNull();
    expect(document.querySelector(".bmesh-footer")).not.toBeNull();

    toolbarRenders = 0;
    bannerRenders = 0;
    const headerEl = document.querySelector(".bmesh-header");
    const tally = await measure("T-RN-03 scroll 20 rows", adapter, () => scrollTo(ROW_HEIGHT * 20));
    // The body did re-render (the scroll was real) ...
    expect(tally.renders.VirtualRow ?? 0).toBeGreaterThan(0);
    // ... and nothing outside it did: no header, header cell, footer, toolbar, overlay or banner.
    const bodyComponents = new Set([
      "VirtualRow",
      "CustomCell",
      "BodyRows",
      "RetainedRows",
      "GroupRow",
      "GroupRowItem",
      "DetailRow",
      "PinnedColumnPane",
      "Viewport",
      "BMeshBody",
      "Body",
    ]);
    const chrome = Object.keys(tally.renders).filter((name) => !bodyComponents.has(name));
    expect(chrome, `components re-rendered on scroll: ${chrome.join(", ")}`).toEqual([]);
    expect(toolbarRenders).toBe(0);
    expect(bannerRenders).toBe(0);
    expect(document.querySelector(".bmesh-header")).toBe(headerEl); // same element, never remounted
  });

  it("T-RN-04 a horizontal scroll inside the column window renders 0 rows and 0 cells", async () => {
    const ctx = await mount();
    const firstRow = bodyRows()[0]!;
    const cellsBefore = Array.from(firstRow.querySelectorAll("[role='gridcell']"));
    const pane = document.querySelector<HTMLElement>(".bmesh-viewport-spacer")!;
    const styleOf = (element: Element): string => element.getAttribute("style") ?? "";
    const rowStyles = () =>
      bodyRows().map((row) => styleOf(row.querySelector(".bmesh-row-inner")!));
    const stripStylesBefore = rowStyles();

    for (const left of [40, 120, 200]) {
      const tally = await measure(`T-RN-04 h-scroll ${left}px`, ctx.adapter, () =>
        scrollTo(0, left),
      );
      expect(tally.commits, `scrollLeft ${left}`).toBe(0);
      expect(tally.renders.VirtualRow ?? 0).toBe(0);
      expect(tally.renders.CustomCell ?? 0).toBe(0);
      // Native Body x-scroll (amended D-5): no script writes a style on a body row, strip or
      // cell, and no inherited custom property over row content.
      expect(pane.style.getPropertyValue("--bmesh-scroll-x")).toBe("");
      expect(rowStyles()).toEqual(stripStylesBefore);
    }
    // The very same cell elements are still mounted.
    expect(Array.from(firstRow.querySelectorAll("[role='gridcell']"))).toEqual(cellsBefore);

    // A grid past the cell budget virtualises its columns: a tall viewport (more mounted rows)
    // shrinks the budget below this fixture's column count. Crossing the window edge then does
    // re-window the columns (the test is not vacuous), within the column window.
    await act(async () => ctx.api().setViewport({ containerHeight: 4_000 }));
    await settle();
    const tall = ctx.api().getSnapshot().viewport;
    expect(columnBudgetFor(tall.containerHeight, tall.rowHeight)).toBeLessThan(
      ctx.api().getSnapshot().columnLayout.visibleMain.length,
    );
    const crossing = await measure("T-RN-04 h-scroll across the window", ctx.adapter, () =>
      scrollTo(0, 1_500),
    );
    expect(crossing.renders.VirtualRow ?? 0).toBeGreaterThan(0);
    const budget = visibleColumnCount(ctx.api(), 1_500) + 2 * PREFETCH_COLUMNS;
    expect(firstRow.querySelectorAll("[role='gridcell']").length).toBeLessThanOrEqual(budget);
  });

  it("column groups: no commit in a vertical scroll, and none of theirs in a sideways one (ADR-0029)", async () => {
    /** The commits of the same scrolls, inside of the column window and across it. */
    const scrolls = async (name: string, options: Parameters<typeof mount>[1]) => {
      const ctx = await mount(false, options);
      await act(async () => ctx.api().setViewport({ containerHeight: 4_000 }));
      await settle();
      const tallies: RenderTally[] = [];
      const down = ROW_HEIGHT * 20 + 8;
      const steps = [[down, 0], [down + 8, 0], ...[40, 900, 1_500].map((x) => [down + 8, x])];
      for (const [top, left] of steps) {
        const step = `${name}: scroll to ${top}, ${left}`;
        tallies.push(await measure(step, ctx.adapter, () => scrollTo(top!, left)));
      }
      const labels = document.querySelectorAll(".bmesh-header-group").length;
      cleanup();
      await settle();
      return { commits: tallies.map(({ commits }) => commits), tallies, labels };
    };
    const ids = createSyntheticAdapter({ rowCount: 1 }).columns.map(({ id }) => id);
    const groups = Array.from({ length: Math.ceil(ids.length / 3) }, (_, i) => ({
      id: `g${i}`,
      columns: ids.slice(i * 3, i * 3 + 3),
    }));
    const without = await scrolls("no groups", {});
    const withGroups = await scrolls("column groups", { columnGroups: columnGroups(groups) });
    expect(without.labels).toBe(0);
    expect(withGroups.labels).toBe(groups.length);
    expect(withGroups.commits).toEqual(without.commits);
    expect(withGroups.commits[1]).toBe(0); // the same rows
    expect(Math.max(...withGroups.commits)).toBeGreaterThan(0); // the test is not vacuous
    for (const { renders } of withGroups.tallies) {
      expect(renders.GroupRowImpl ?? 0).toBe(0);
      expect(renders.RunCell ?? 0).toBe(0);
    }
  });

  it("T-RN-12 visible-first: a cold commit mounts visible columns; an h-scroll fills them first", async () => {
    const ctx = await mount();
    const cellsOf = (row: HTMLElement): number =>
      row.querySelectorAll(".bmesh-row-inner > [role='gridcell']").length;
    const full = cellsOf(bodyRows()[0]!);
    const mountedBefore = bodyRows().length;
    // A sort enters every row at once (cold): run the scheduler, but not the fill's timer.
    await act(async () => {
      ctx.api().setSort([{ field: "amount", direction: "desc" }]);
    });
    for (let i = 0; i < 20; i += 1) {
      await act(async () => {
        scheduler.tick();
        await drainMicrotasks();
      });
    }
    const cold = bodyRows();
    expect(cold.length).toBeGreaterThan(0);
    // Visible rows only (overscan waits for the fill), visible columns only.
    expect(cold.length).toBeLessThan(mountedBefore);
    for (const row of cold) expect(cellsOf(row)).toBeLessThan(full);

    // The first horizontal scroll fills every mounted row before the frame paints (no missing
    // column). The overscan rows are outside the viewport: they wait until the scroll is over.
    await act(async () => {
      scrollTo(viewportEl().scrollTop, 900);
      await drainMicrotasks();
    });
    expect(bodyRows().length).toBe(cold.length);
    for (const row of bodyRows()) expect(cellsOf(row)).toBe(full);
    await settle();
    for (const row of bodyRows()) expect(cellsOf(row)).toBe(full);
    expect(bodyRows().length).toBe(mountedBefore);
  });

  it("T-RN-12 the fill after a mount waits for no timer: it runs when the browser is idle", async () => {
    const idle: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
    vi.stubGlobal("cancelIdleCallback", (handle: number) => (idle[handle - 1] = () => {}));
    // The clock stands still: after a second without a pause the fill stops waiting for idle time,
    // and a busy machine takes that long here.
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    onTestFinished(() => clock.mockRestore());
    const ctx = await mount();
    const columns = ctx.api().getSnapshot().columnLayout.visibleMain.length;
    const cellCounts = (): number[] =>
      bodyRows().map((row) => row.querySelector(".bmesh-row-inner")!.childElementCount);
    const mounted = bodyRows().length;
    // The header, then a few rows per idle period: no slice is the whole fill.
    for (let i = 0; i < idle.length; i += 1) {
      const before = cellCounts();
      await act(async () => idle[i]!());
      const after = cellCounts();
      const grown = after.filter((count, row) => count !== (before[row] ?? 0)).length;
      expect(grown).toBeLessThanOrEqual(3);
      // Column indexes are exact in filled and in partly filled rows.
      for (const row of bodyRows()) {
        const indexes = [...row.querySelectorAll("[role='gridcell']")].map((cell) =>
          Number(cell.getAttribute("aria-colindex")),
        );
        const { visibleStart } = ctx.api().getSnapshot().columnLayout;
        expect(indexes.slice(0, visibleStart.length + 3)).toEqual(
          Array.from({ length: visibleStart.length + 3 }, (_, column) => column + 1),
        );
      }
      await settle();
    }
    expect(idle.length).toBeGreaterThan(10);
    expect(bodyRows().length).toBeGreaterThan(mounted); // the overscan rows
    for (const row of bodyRows()) {
      expect(row.querySelector(".bmesh-row-inner")!.childElementCount).toBe(columns);
    }
    expect(idle.length).toBeGreaterThan(0);
    await act(async () => cleanup());
    vi.unstubAllGlobals();
  });

  it("T-RN-12 partly filled rows: selection, focus and row format are complete, a query change restarts", async () => {
    const idle: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
    vi.stubGlobal("cancelIdleCallback", (handle: number) => (idle[handle - 1] = () => {}));
    // The clock stands still: after a second without a pause the fill stops waiting for idle time,
    // and a busy machine takes that long here.
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    onTestFinished(() => clock.mockRestore());
    let ran = 0;
    const slices = async (count: number): Promise<void> => {
      for (let i = 0; i < count && ran < idle.length; i += 1) {
        await act(async () => idle[ran]!());
        ran += 1;
        await settle();
      }
    };
    const ctx = await mount(false, { rowClassName: () => "formatted" });
    const api = ctx.api();
    const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
    const all = visibleStart.length + visibleMain.length + visibleEnd.length;
    const counts = (): number[] =>
      bodyRows().map((row) => row.querySelectorAll("[role='gridcell']").length);
    await slices(4);
    expect(counts()[0]).toBe(all);
    expect(counts().at(-1)).toBeLessThan(all);

    // On filled and partly filled rows alike; the cells that come later join in.
    const formatted = (): boolean =>
      bodyRows().every((row) => row.matches(".formatted[data-bmesh-row-format]"));
    expect(formatted()).toBe(true);
    const target = bodyRows()[20]!;
    expect(target.querySelectorAll("[role='gridcell']").length).toBeLessThan(all);
    const cell = target.querySelector<HTMLElement>("[data-bmesh-column-id='amount']")!;
    await act(async () => {
      api.focusCell(idOf(target), "amount");
      api.setSelection(Sel.fromIds(Array.from({ length: 80 }, (_, index) => `r${index}`)));
    });
    await settle();
    cell.focus();
    await slices(100);
    expect(cell.isConnected).toBe(true);
    expect(document.activeElement).toBe(cell);
    expect(cell.getAttribute("data-bmesh-focused")).toBe("true");
    for (const row of bodyRows()) {
      const cells = [...row.querySelectorAll("[role='gridcell']")];
      expect(cells.map((element) => Number(element.getAttribute("aria-colindex")))).toEqual(
        Array.from({ length: all }, (_, index) => index + 1),
      );
      expect(row.getAttribute("aria-selected")).toBe("true");
    }
    // Of the cells of a selected row only the focused one says so too (a screen reader is there).
    expect(cell.getAttribute("aria-selected")).toBe("true");

    expect(formatted()).toBe(true);

    // A sort in the middle of the next fill: its rows start over, none stays partly filled.
    await act(async () => void api.setSort([{ field: "amount", direction: "desc" }]));
    await settle();
    await slices(2);
    expect(counts().some((count) => count < all)).toBe(true);
    await act(async () => void api.setSort([]));
    await settle();
    await slices(100);
    expect(bodyRows().map(idOf).slice(0, 3)).toEqual(["r0", "r1", "r2"]);
    expect(counts().every((count) => count === all)).toBe(true);
    for (const row of bodyRows()) {
      expect(row.getAttribute("aria-selected")).toBe("true");
    }
    await act(async () => cleanup());
    vi.unstubAllGlobals();
  });

  it("T-RN-12 a vertical jump before the mount's fill does not fill inside the scroll", async () => {
    const idle: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
    vi.stubGlobal("cancelIdleCallback", (handle: number) => (idle[handle - 1] = () => {}));
    // The clock stands still: after a second without a pause the fill stops waiting for idle time,
    // and a busy machine takes that long here.
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    onTestFinished(() => clock.mockRestore());
    const ctx = await mount();
    await act(async () => {
      scrollTo(5_600, 0);
      await drainMicrotasks();
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        scheduler.tick();
        await drainMicrotasks();
      });
    }
    expect(bodyRows().map(idOf)).toContain("r200");
    await act(async () => idle.forEach((run) => run()));
    const { length } = ctx.api().getSnapshot().columnLayout.visibleMain;
    for (const row of bodyRows()) {
      expect(row.querySelector(".bmesh-row-inner")!.childElementCount).toBeLessThan(length);
    }
    await act(async () => cleanup());
    vi.unstubAllGlobals();
  });

  it("T-RN-12 visible-first header: columns beyond the window come with the fill or the first h-scroll", async () => {
    const headers = (): number =>
      document.querySelectorAll(".bmesh-header-inner > [role='columnheader']").length;
    for (const comesFirst of ["fill", "h-scroll"]) {
      const idle: (() => void)[] = [];
      vi.stubGlobal("requestIdleCallback", (callback: () => void) => idle.push(callback));
      vi.stubGlobal("cancelIdleCallback", (handle: number) => (idle[handle - 1] = () => {}));
      vi.stubGlobal("innerWidth", 600);
      const ctx = await mount();
      const { visibleMain, widths } = ctx.api().getSnapshot().columnLayout;
      let offset = 0;
      const inside = visibleMain.filter((column) => {
        const start = offset;
        offset += widths[column.id] ?? 0;
        return start <= 600;
      });
      expect(inside.length).toBeLessThan(visibleMain.length);
      expect(headers()).toBe(inside.length);
      const header = document.querySelector(".bmesh-header")!;
      expect(header.hasAttribute("data-bmesh-settling")).toBe(true);
      await act(async () => {
        if (comesFirst === "fill") for (const run of idle) run();
        else scrollTo(0, 40);
        await drainMicrotasks();
      });
      expect(headers(), comesFirst).toBe(visibleMain.length);
      expect(header.hasAttribute("data-bmesh-settling")).toBe(false);
      await act(async () => cleanup());
      vi.unstubAllGlobals();
    }
  });

  it("T-RN-05 a focus move re-renders ≤ 2 cells", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const [r0, r1, r2] = api.getSnapshot().rows.map((row) => row.rowId) as [string, string, string];
    const down = (): void => {
      viewportEl().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    };
    // A host (default text) column, then an app-renderer column: both stay within the budget.
    for (const columnId of ["amount", "status"]) {
      await act(async () => {
        api.focusCell(r0, columnId);
      });
      const tally = await measure(`T-RN-05 focus ${columnId}`, ctx.adapter, down);
      const cellRenders = (tally.renders.CustomCell ?? 0) + (tally.renders.DefaultTextCell ?? 0);
      expect(cellRenders, columnId).toBeLessThanOrEqual(2);
      expect(tally.renders.VirtualRow ?? 0, columnId).toBeLessThanOrEqual(2);
      expect(api.getSnapshot().focusedCell).toEqual({ rowId: r1, columnId });
      expect(cellEl(r1, columnId).getAttribute("data-bmesh-focused")).toBe("true");
      expect(cellEl(r0, columnId).hasAttribute("data-bmesh-focused")).toBe(false);
      // Nothing else was touched: the row below the new focus kept its markers.
      expect(cellEl(r2, columnId).hasAttribute("data-bmesh-focused")).toBe(false);
    }
  });

  /** Inside a `focus()` call of {@link costOf}. */
  let focusing = false;
  /**
   * What one action costs besides React renders: commits, attribute writes in the Body, whole-grid
   * queries, and calls that make the browser compute style or layout inside the script.
   */
  const costOf = async (
    name: string,
    ctx: MountedGrid,
    action: () => void,
  ): Promise<{
    commits: number;
    writes: { element: HTMLElement; name: string }[];
    gridQueries: string[];
    calls: string[];
  }> => {
    await settle();
    const calls: string[] = [];
    const gridQueries: string[] = [];
    const grid = document.querySelector<HTMLElement>("[data-bmesh-root]")!;
    const { focus, scrollIntoView } = HTMLElement.prototype;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      calls.push(options?.preventScroll ? "focus" : "focus (scrolls)");
      focusing = true;
      focus.call(this, options);
      focusing = false;
    };
    HTMLElement.prototype.scrollIntoView = () => void calls.push("scrollIntoView");
    const queryAll = grid.querySelectorAll.bind(grid) as (selector: string) => NodeListOf<Element>;
    grid.querySelectorAll = ((selector: string) => {
      gridQueries.push(selector);
      return queryAll(selector);
    }) as typeof grid.querySelectorAll;
    const observer = new MutationObserver(() => {});
    observer.observe(document.querySelector(".bmesh-viewport")!, {
      attributes: true,
      subtree: true,
    });
    const records: MutationRecord[] = [];
    try {
      const tally = await measure(name, ctx.adapter, () => {
        action();
        records.push(...observer.takeRecords());
      });
      records.push(...observer.takeRecords());
      return {
        commits: tally.commits,
        writes: records.map((record) => ({
          element: record.target as HTMLElement,
          name: record.attributeName!,
        })),
        gridQueries,
        calls,
      };
    } finally {
      observer.disconnect();
      HTMLElement.prototype.focus = focus;
      HTMLElement.prototype.scrollIntoView = scrollIntoView;
      delete (grid as Partial<HTMLElement>).querySelectorAll;
    }
  };

  it("PF-SCROLL a scroll frame writes the row that enters alone, and asks the whole grid nothing", async () => {
    const ctx = await mount();
    await act(async () => scrollTo(ROW_HEIGHT * 200));
    await settle();
    const grid = document.querySelector<HTMLElement>("[data-bmesh-root]")!;
    const queries: string[] = [];
    const queryAll = grid.querySelectorAll.bind(grid) as (selector: string) => NodeListOf<Element>;
    grid.querySelectorAll = ((selector: string) => {
      queries.push(selector);
      return queryAll(selector);
    }) as typeof grid.querySelectorAll;
    const observer = new MutationObserver(() => {});
    observer.observe(viewportEl(), { attributes: true, subtree: true });
    onTestFinished(() => {
      observer.disconnect();
      delete (grid as Partial<HTMLElement>).querySelectorAll;
    });
    // A control in a row that stays becomes focusable by itself: no node is added.
    const late = cellEl("r205", "c06").querySelector("b")!;
    const STEPS = 5;
    for (let i = 1; i <= STEPS; i += 1) {
      const before = new Set(bodyRows());
      await act(async () => {
        scrollTo(ROW_HEIGHT * (200 + i));
        scheduler.tick();
        vi.advanceTimersByTime(16);
        await drainMicrotasks();
      });
      if (i === 2) late.tabIndex = 0;
      const entered = bodyRows().filter((row) => !before.has(row));
      expect(entered).toHaveLength(1);
      const writes = observer
        .takeRecords()
        .filter(({ target }) => target !== late)
        .map(({ target, attributeName }) => ({ target, attributeName }));
      // Rows that stay or leave are not touched.
      expect(writes.filter(({ target }) => target !== entered[0])).toEqual([]);
      expect(writes.length).toBeLessThanOrEqual(2); // index and parity
    }
    expect(queries).toEqual([]);
    // At rest the grid is one tab stop again, after one look at all of it.
    await settle();
    expect(late.tabIndex).toBe(-1);
    expect(queries).toHaveLength(1);
    expect(document.querySelectorAll("[data-bmesh-root] [tabindex='0']")).toHaveLength(1);
    expect(ctx.api().getSnapshot().rowsStartIndex).toBeGreaterThan(190);
  });

  it("PF-SELECT select-all and a row toggle write the rows, never their cells", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const isCell = ({ element }: { element: HTMLElement }) => element.matches("[role='gridcell']");
    // The first publication after cells were mounted looks for tab stops in them, once.
    await act(async () => api.highlight([], "none"));
    const all = await costOf("select-all writes", ctx, () => {
      viewportEl().dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect(bodyRows().every((row) => row.matches(".bmesh-row-selected[aria-selected]"))).toBe(true);
    expect(all.writes.filter(isCell).length).toBe(0);
    // The class, `aria-selected` and the clip marker.
    expect(all.writes.length).toBeLessThanOrEqual(3 * bodyRows().length);
    expect(all.gridQueries).toEqual([]);

    const clear = await costOf("clear writes", ctx, () => {
      api.clearSelection();
    });
    expect(clear.writes.filter(isCell).length).toBe(0);

    const toggle = await costOf("toggle writes", ctx, () => {
      rowEl("r3").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
    expect(toggle.writes.length).toBeLessThanOrEqual(3);
    expect(toggle.writes.every(({ element }) => element === rowEl("r3"))).toBe(true);
  });

  it("PF-FOCUS a move inside the window: no commit, one focus call, two rows and two cells written", async () => {
    const ctx = await mount();
    const api = ctx.api();
    await act(async () => void api.focusCell("r3", "amount"));
    await settle();
    let publications = 0;
    let inFocusCall = 0;
    const off = api.subscribe(() => {
      publications += 1;
      if (focusing) inFocusCall += 1;
    });
    let framesAfter: number | undefined;
    const getState = vi.spyOn(api, "getState");
    const move = await costOf("focus move", ctx, () => {
      cellEl("r3", "amount").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
      framesAfter = pendingWork().frames;
    });
    off();
    // Nothing is left for the next frame, and the selection is not written out for a key.
    expect(framesAfter).toBe(0);
    expect(getState).not.toHaveBeenCalled();
    getState.mockRestore();
    const next = cellEl("r4", "amount");
    expect(document.activeElement).toBe(next);
    expect(next.tabIndex).toBe(0);
    expect(move.commits).toBe(0);
    expect(publications).toBe(1);
    // Inside the call the browser would compute the style of what the publication writes.
    expect(inFocusCall).toBe(0);
    expect(api.getSnapshot().pendingFocusRequest).toBeUndefined();
    // After the scroll, so nothing asks for a layout that the focus has just made stale.
    expect(move.calls).toEqual(["scrollIntoView", "focus"]);
    expect(move.gridQueries).toEqual([]);
    const written = new Set(move.writes.map(({ element }) => element));
    expect(written).toEqual(new Set([cellEl("r3", "amount"), next, rowEl("r3"), rowEl("r4")]));
    expect(move.writes.length).toBeLessThanOrEqual(8);
  });

  it("PF-FOCUS an app listener that moves the focus on from inside a move has the last word", async () => {
    const ctx = await mount();
    const api = ctx.api();
    await act(async () => void api.focusCell("r3", "amount"));
    await settle();
    const down = (target: Element) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const skip = ({ target }: Event) => {
      if (target === cellEl("r4", "amount")) down(target as Element);
    };
    document.addEventListener("focusin", skip);
    onTestFinished(() => document.removeEventListener("focusin", skip));
    await act(async () => void down(cellEl("r3", "amount")));
    await settle();
    expect(document.activeElement).toBe(cellEl("r5", "amount"));
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "r5", columnId: "amount" });
    expect(document.querySelectorAll(".bmesh-viewport [tabindex='0']")).toHaveLength(1);
    expect(document.querySelectorAll("[data-bmesh-focused], .bmesh-cell-focused")).toHaveLength(1);
  });

  /** Pushes `frames` pushes of patches, one per frame, and returns the cells whose text each frame wrote. */
  const streamPatches = async (
    ctx: MountedGrid,
    frames: number,
    patchesOf: (frame: number) => Parameters<SyntheticAdapter["emit"]>[0],
  ): Promise<{ written: string[][]; tally: RenderTally; calls: number }> => {
    await settle();
    const written: string[][] = [];
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((delivered) => void records.push(...delivered));
    observer.observe(viewportEl(), { characterData: true, childList: true, subtree: true });
    const callsBefore = ctx.adapter.calls;
    resetTally();
    for (let frame = 0; frame < frames; frame += 1) {
      const patches = patchesOf(frame);
      await act(async () => {
        // Two pushes in one frame, as two messages of a server.
        ctx.adapter.emit(patches.slice(0, 5));
        ctx.adapter.emit(patches.slice(5));
        await drainMicrotasks();
        expect(records, "nothing is written before the frame").toEqual([]);
        scheduler.tick();
        await drainMicrotasks();
      });
      written.push(
        records.splice(0).map(({ target, type }) => {
          const cell = target.parentElement!.closest("[data-bmesh-column-id]");
          const row = target.parentElement!.closest("[data-bmesh-row-id]");
          expect(type).toBe("characterData");
          return `${row!.getAttribute("data-bmesh-row-id")}.${cell!.getAttribute("data-bmesh-column-id")}`;
        }),
      );
    }
    const result = { written, tally: readTally(), calls: ctx.adapter.calls - callsBefore };
    observer.disconnect();
    return result;
  };
  const cellPatch = (rowId: string, field: "amount" | "qty", value: number) => ({
    kind: "cell-update" as const,
    rowId,
    field,
    value,
    previousValue: value - 1,
  });

  it("T-PF-06 a sustained stream of cell patches renders nothing and writes each patched cell once per frame", async () => {
    // Default text cells only. 17 patches per frame are 1,000 a second at 60 Hz; here for a second.
    const ctx = await mount(false, { columns: [] });
    const ids = Array.from({ length: 20 }, (_, i) => `r${i}`);
    let sent = 0;
    const expected: string[][] = [];
    const { written, tally, calls } = await streamPatches(ctx, 60, (frame) => {
      const patches = Array.from({ length: 16 }, () => {
        sent += 1;
        const field = Math.floor(sent / ids.length) % 2 === 0 ? "amount" : "qty";
        return cellPatch(ids[sent % ids.length]!, field, 1_000_000 + sent);
      });
      expected.push(patches.map(({ rowId, field }) => `${rowId}.${field}`).sort());
      // The first cell once more in the same frame: the last value is written, once.
      return [...patches, { ...patches[0]!, value: 2_000_000 + frame }];
    });
    expect(written.map((cells) => [...cells].sort())).toEqual(expected);
    expect(tally).toEqual({ commits: 0, renders: {}, mounts: {} });
    expect(calls).toBe(0);
  });

  it("T-PF-06 a column that computes its text from the row is written with the patched cell", async () => {
    const ctx = await mount(false, {
      columns: [
        { id: "status", formatValue: (value, row) => `${String(value)} ${row.amount}` },
        {
          id: "double",
          pinned: "start",
          type: "custom",
          valueGetter: (row) => row.amount * 2,
          formatValue: String,
        },
      ],
    });
    const { written, tally } = await streamPatches(ctx, 1, () => [
      cellPatch("r3", "amount", 7_001),
    ]);
    expect(cellEl("r3", "status").textContent).toMatch(/ 7001$/);
    expect(cellEl("r3", "double").textContent).toBe("14002");
    expect([...written[0]!].sort()).toEqual(["r3.amount", "r3.double", "r3.status"]);
    expect(tally.commits).toBe(0);
  });

  it("T-RN-07 an open-row change re-renders only the old and new rows", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const ids = api.getSnapshot().rows.map((row) => row.rowId);
    const [oldId, newId] = [ids[4]!, ids[9]!];
    const host = interactionOf(api);
    const touched = new Set<string>();
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const row = (record.target as Element).closest?.("[data-bmesh-row-id]");
        if (row) touched.add(idOf(row as HTMLElement));
      }
    });
    observer.observe(document.querySelector(".bmesh-viewport")!, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });

    const open = async (name: string, rowId: string): Promise<RenderTally> => {
      touched.clear();
      const tally = await measure(name, ctx.adapter, () => host.setOpenRow(rowId, "api"));
      for (const record of observer.takeRecords()) {
        const row = (record.target as Element).closest?.("[data-bmesh-row-id]");
        if (row) touched.add(idOf(row as HTMLElement));
      }
      return tally;
    };

    const first = await open("T-RN-07 open row 1", oldId);
    expect(first.renders.VirtualRow ?? 0).toBeLessThanOrEqual(1);
    expect([...touched]).toEqual([oldId]);
    expect(rowEl(oldId).getAttribute("aria-current")).toBe("true");
    expect(rowEl(oldId).classList.contains("bmesh-row-open")).toBe(true);

    const second = await open("T-RN-07 open row 2", newId);
    expect(second.renders.VirtualRow ?? 0).toBeLessThanOrEqual(2);
    expect(second.renders.CustomCell ?? 0).toBeLessThanOrEqual(2 * CUSTOM_COLUMNS);
    expect([...touched].sort()).toEqual([newId, oldId].sort());
    expect(rowEl(newId).getAttribute("aria-current")).toBe("true");
    expect(rowEl(oldId).hasAttribute("aria-current")).toBe(false);
    expect(rowEl(oldId).classList.contains("bmesh-row-open")).toBe(false);
    // Exactly one open row in the whole DOM.
    expect(document.querySelectorAll("[aria-current='true']")).toHaveLength(1);
    observer.disconnect();
  });

  it("T-RN-09 row styling through the composer leaves no recycle leaks", async () => {
    const ctx = await mount();
    const api = ctx.api();
    const ids = api.getSnapshot().rows.map((row) => row.rowId);
    const styled = ids[3]!;
    await act(async () => {
      api.setSelection(Sel.fromIds([styled]));
      api.highlight([styled], "side-token");
      interactionOf(api).setOpenRow(styled, "api");
    });
    await settle();
    const row = rowEl(styled);
    expect(row.classList.contains("bmesh-row-selected")).toBe(true);
    expect(row.classList.contains("bmesh-row-open")).toBe(true);
    expect(row.classList.contains("side-token")).toBe(true);

    // Scroll the styled row out of the window and back: it is remounted from scratch, and no
    // other row (new ones included) carries its styling.
    await act(async () => scrollTo(ROW_HEIGHT * 60_000));
    await settle();
    expect(mountedIds()).not.toContain(styled);
    const leaked = (): string[] =>
      bodyRows()
        .filter(
          (el) =>
            idOf(el) !== styled &&
            (el.classList.contains("bmesh-row-selected") ||
              el.classList.contains("bmesh-row-open") ||
              el.classList.contains("side-token") ||
              el.hasAttribute("aria-selected") ||
              el.hasAttribute("aria-current")),
        )
        .map(idOf);
    expect(leaked()).toEqual([]);
    await act(async () => scrollTo(0));
    await settle();
    expect(rowEl(styled).classList.contains("bmesh-row-selected")).toBe(true);
    expect(leaked()).toEqual([]);

    // Clearing every facet removes every owned class and attribute from the live row.
    await act(async () => {
      api.setSelection(Sel.fromIds([]));
      api.clearHighlight("side-token");
      interactionOf(api).setOpenRow(undefined, "api");
    });
    await settle();
    for (const el of bodyRows()) {
      expect(el.classList.contains("bmesh-row-selected"), idOf(el)).toBe(false);
      expect(el.classList.contains("bmesh-row-open"), idOf(el)).toBe(false);
      expect(el.classList.contains("side-token"), idOf(el)).toBe(false);
      expect(el.hasAttribute("aria-current"), idOf(el)).toBe(false);
      expect(el.hasAttribute("aria-selected"), idOf(el)).toBe(false);
    }

    // A re-sort moves row ids to other positions: every row's aria-rowindex follows its position.
    await act(async () => {
      api.setSort([{ field: "amount", direction: "desc" }]);
    });
    await settle();
    const indices = bodyRows().map((el) => Number(el.getAttribute("aria-rowindex")));
    expect(indices.length).toBeGreaterThan(0);
    expect(new Set(indices).size).toBe(indices.length); // no two rows share an index
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it("T-RN-10 pinned columns render one row element per row", async () => {
    const ctx = await mount();
    const api = ctx.api();
    await act(async () => {
      expect(api.setColumnPinning("account", "start").ok).toBe(true);
      expect(api.setColumnPinning("status", "end").ok).toBe(true);
    });
    await settle();
    const ids = mountedIds();
    expect(ids.length).toBeGreaterThan(VISIBLE_ROWS);
    expect(new Set(ids).size).toBe(ids.length);
    // No duplicate row element for any id anywhere in the document (not one per pane).
    for (const id of ids) {
      expect(document.querySelectorAll(`[data-bmesh-row-id="${id}"]`), id).toHaveLength(1);
    }
    expect(document.querySelectorAll(".bmesh-viewport [role='row']")).toHaveLength(ids.length);
    // The single row element holds its start pane, main strip and end pane, one cell per column.
    const row = rowEl(ids[0]!);
    expect(
      row.querySelector("[data-pinned-pane='start'] [data-bmesh-column-id='account']"),
    ).not.toBeNull();
    expect(
      row.querySelector("[data-pinned-pane='end'] [data-bmesh-column-id='status']"),
    ).not.toBeNull();
    expect(row.querySelectorAll("[data-bmesh-column-id='account']")).toHaveLength(1);
    expect(row.querySelectorAll("[data-bmesh-column-id='status']")).toHaveLength(1);
  });

  it("T-RN-11 custom cell renderers do not remount on parent identity changes", async () => {
    let mounts = 0;
    let unmounts = 0;
    const Probe = ({ value }: { value: unknown }) => {
      useLayoutEffect(() => {
        mounts += 1;
        return () => {
          unmounts += 1;
        };
      }, []);
      return <span data-probe="">{String(value)}</span>;
    };
    const adapter = createSyntheticAdapter({ rowCount: 100_000 });
    let api: GridApi<PerfRow> | undefined;
    const Host = () => {
      const [, setTick] = useState(0);
      forceParentRender = () => setTick((tick) => tick + 1);
      // Fresh overlay objects with fresh renderer closures on every render.
      const columns: ReactColumnOverlay<PerfRow>[] = [
        { id: "status", renderCell: ({ value }) => <Probe value={value} /> },
        { id: "c06", renderCell: ({ value }) => <Probe value={value} /> },
      ];
      api = useGridApi<PerfRow>({
        adapter,
        getRowId: perfGetRowId,
        columns,
        rowHeight: ROW_HEIGHT,
      });
      return <BMesh api={api} aria-label="Items" />;
    };
    render(<Host />);
    await settle();
    const mountedBefore = mounts;
    expect(mountedBefore).toBeGreaterThan(0);
    const probes = Array.from(document.querySelectorAll("[data-probe]"));
    expect(probes.length).toBe(mountedBefore);

    resetTally();
    for (let i = 0; i < 10; i += 1) {
      await act(async () => {
        forceParentRender?.();
      });
      await settle();
    }
    expect(mounts).toBe(mountedBefore);
    expect(unmounts).toBe(0);
    expect(readTally().mounts.CustomCell ?? 0).toBe(0);
    // The very same DOM nodes: the cells were never replaced.
    expect(Array.from(document.querySelectorAll("[data-probe]"))).toEqual(probes);
  }, 30_000);
});
