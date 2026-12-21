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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createGrid, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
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
): Promise<void> => {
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
  record(name, readTally(), adapter.calls - callsBefore, customCellRenders);
  results[name]!.mountedRows = document.querySelectorAll("[data-bmesh-row-id]").length;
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
    adapter,
    getRowId: perfGetRowId,
    columns: overlays,
    rowHeight: ROW_HEIGHT,
    scheduler,
    enabled: false,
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
 * P2 gates measured here (phase v2-02 §4, master plan §10.2), asserted as ≤ budget:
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

// Phase v2-02 Step 0 placeholders (allowed by PENDING_TODO_IDS in scripts/lint/check-invariants.ts).
describe("P2 render layer gates (pending)", () => {
  it.todo(
    "T-RN-01 a 1-row scroll renders only entered rows, ≤ visible columns each; mounted ≤ visible + 20 + retained",
  );
  it.todo("T-RN-02 drag-select commits ≤ 1 per frame; a same-window scroll commits 0");
  it.todo("T-RN-03 the header and chrome never re-render on vertical scroll");
  it.todo("T-RN-04 horizontal scroll inside the column window renders 0 rows and 0 cells");
  it.todo("T-RN-05 a focus move re-renders ≤ 2 cells");
  it.todo("T-RN-07 live patches re-render only the patched cells");
  it.todo("T-RN-09 row styling through the composer leaves no recycle leaks");
  it.todo("T-RN-10 pinned columns render one row element per row");
  it.todo("T-RN-11 custom cell renderers do not remount on parent identity changes");
});
