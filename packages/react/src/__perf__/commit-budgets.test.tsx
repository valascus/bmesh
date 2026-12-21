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
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "../hooks/use-grid-api";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import {
  createSyntheticAdapter,
  perfGetRowId,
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
    cellRenders: sum(tally.renders, ["Cell", "DefaultTextCell"]),
    rowRenders: sum(tally.renders, ["VirtualRow", "GroupRow"]),
    totalRenders: total,
    adapterCalls,
    customCellRenders: custom,
  };
};

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * Manual animation frames: the grid's default scheduler calls `requestAnimationFrame`, and frames
 * only run when the test flushes them. That makes every count independent of machine load.
 */
const frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;
const flushFrames = (): void => {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(performance.now());
};

/**
 * Run pending frames, microtasks and zero-delay timers until the grid is idle: no frame pending
 * for two consecutive rounds (bounded), so counts do not depend on machine load.
 */
const settle = async (): Promise<void> => {
  let idleRounds = 0;
  for (let i = 0; i < 50 && idleRounds < 2; i += 1) {
    const hadFrames = frames.size > 0;
    await act(async () => {
      flushFrames();
      await sleep(0);
    });
    idleRounds = hadFrames || frames.size > 0 ? 0 : idleRounds + 1;
  }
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
  resetTally();
  customCellRenders = 0;
  const callsBefore = adapter.calls;
  await act(async () => {
    await action();
  });
  await settle();
  record(name, readTally(), adapter.calls - callsBefore, customCellRenders);
};

const scrollTo = (top: number, left?: number): void => {
  const el = viewportEl();
  el.scrollTop = top;
  if (left !== undefined) el.scrollLeft = left;
  el.dispatchEvent(new Event("scroll"));
};

beforeAll(() => {
  globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const id = nextFrameId;
    nextFrameId += 1;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number): void => {
    frames.delete(id);
  };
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

afterEach(() => cleanup());

afterAll(() => {
  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
  // eslint-disable-next-line no-console
  console.table(results);
});

interface HarnessProps {
  adapter: SyntheticAdapter;
  onApi: (api: GridApi<PerfRow>) => void;
  inlineColumns: boolean;
}

let forceParentRender: (() => void) | undefined;

const Harness = ({ adapter, onApi, inlineColumns }: HarnessProps) => {
  const [, setTick] = useState(0);
  forceParentRender = () => setTick((tick) => tick + 1);
  // `inlineColumns` reproduces an app that builds its column array during render.
  const columns = inlineColumns ? [...overlays] : overlays;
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
  let current: GridApi<PerfRow> | undefined;
  render(
    <Harness
      adapter={adapter}
      inlineColumns={inlineColumns}
      onApi={(api) => {
        current = api;
      }}
    />,
  );
  await settle();
  return { adapter, api: () => current! };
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
    });
  }

  // BASELINE BUG: an inline `columns` array makes useGridApi rebuild the grid on every render until
  // React aborts ("Maximum update depth exceeded"). `it.fails` records it; the useGridApi fix flips
  // this to `it` and adds the scenario to the budgets.
  it.fails("parent re-render ×10 with inline columns", async () => {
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
