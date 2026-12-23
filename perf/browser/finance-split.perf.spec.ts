/**
 * Master plan §10.1 reference workload (`perf-finance-split`): two grids, 200k server rows each,
 * 120 ms ± 40 ms seeded latency, 5 custom-renderer columns, production React, CDP CPU throttle 4×.
 *
 * Records (perf/results/browser-finance-split.json):
 *  - mount: wall ms from root.render to both grids painted (includes the network latency) and the
 *    main-thread busy ms in that window (network excluded; per grid ≈ busy / 2);
 *  - DOM nodes per grid (PF-DOM: body + header + footer);
 *  - vertical scroll 1 row/frame and horizontal 12 px/frame on the left grid: per-frame busy p50/p95.
 * Median of 3 mounts per run; run 5 times and take `perf/median.ts` for gates.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { busyMs, frameStats, median, startTrace } from "./cdp";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const RESULTS_DIR = resolve(process.cwd(), process.env.PERF_RESULTS_DIR ?? "perf/results");
const HOSTS = (process.env.PERF_HOSTS ?? "bmesh,othergrid").split(",");

interface GroupSample {
  kind: "expand" | "collapse" | "floor";
  rows: number;
  cells: number;
  scriptMs: number;
  workMs: number;
  paintMs: number;
}

type SplitApi = {
  mount(grouped?: boolean): Promise<number>;
  toggleGroup(level?: number): Promise<GroupSample>;
  insertReadyRows(): Promise<GroupSample>;
  expandAll(): Promise<{
    stateMs: number;
    maxInFlight: number;
    requestsPerGrid: number[];
    placeholders: number[];
  }>;
  unmount(): Promise<void>;
  domNodesPerGrid(): number[];
  scrollRun(axis: "x" | "y", steps: number, delta: number): Promise<void>;
  settle(): Promise<void>;
};

const split = <T>(page: Page, fn: (api: SplitApi, arg: unknown) => T | Promise<T>, arg?: unknown) =>
  page.evaluate(
    ([source, value]) => {
      const api = (window as unknown as { __perfSplit: SplitApi }).__perfSplit;
      // eslint-disable-next-line no-new-func
      return new Function("api", "arg", `return (${source})(api, arg);`)(api, value) as T;
    },
    [fn.toString(), arg] as const,
  );

test("perf scenarios: finance-split (2 grids, 200k rows, latency)", async ({ page }) => {
  test.skip(!HOSTS.includes("bmesh"), "bmesh not selected");
  const response = await page.goto("/finance-split.html");
  test.skip(!response?.ok(), "finance-split page not built");
  await page.waitForFunction(() => "__perfSplit" in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });

  const wall: number[] = [];
  const busy: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    await split(page, (api) => api.unmount());
    const stop = await startTrace(cdp);
    wall.push(await split(page, (api) => api.mount()));
    busy.push(busyMs(await stop()));
  }
  const domNodesPerGrid = await split(page, (api) => api.domNodesPerGrid());

  const scroll: Record<string, unknown> = {};
  for (const [label, axis, steps, delta] of [
    ["vertical 1 row/frame", "y", 120, 28],
    ["horizontal 12 px/frame", "x", 100, 12],
  ] as const) {
    await split(page, (api) => api.settle());
    const stop = await startTrace(cdp);
    await split(
      page,
      (api, a) => {
        const [ax, s, d] = a as ["x" | "y", number, number];
        return api.scrollRun(ax, s, d);
      },
      [axis, steps, delta],
    );
    scroll[label] = frameStats(await stop());
  }
  await split(page, (api) => api.unmount());

  const busyMedian = median(busy);
  const out = {
    host: "finance-split",
    cpuThrottle: THROTTLE,
    date: new Date().toISOString(),
    reactBuild: "production",
    mount: {
      wallMs: median(wall),
      mainThreadBusyMs: busyMedian,
      perGridBusyMs: Math.round((busyMedian / 2) * 10) / 10,
    },
    domNodesPerGrid,
    scroll,
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    resolve(RESULTS_DIR, "browser-finance-split.json"),
    `${JSON.stringify(out, null, 2)}\n`,
  );
  console.log(JSON.stringify(out, null, 2));
});

// T-PF-09 on the grouped variant (`perf-finance-split-grouped`): PF-GROUP and PF-EXPANDALL.
test("perf scenarios: finance-split grouped (3 levels, shared scheduler)", async ({ page }) => {
  test.skip(!HOSTS.includes("bmesh"), "bmesh not selected");
  const response = await page.goto("/finance-split.html");
  test.skip(!response?.ok(), "finance-split page not built");
  await page.waitForFunction(() => "__perfSplit" in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });

  await split(page, (api) => api.mount(true));
  // The first expand of a level loads the children; the toggles after it run from the cache. Level 1
  // shows 4 child groups, level 3 shows a window of data rows.
  const toggle = (level: number) => split(page, (api, l) => api.toggleGroup(l as number), level);
  const run = async (level: number) => {
    await toggle(level);
    await page.waitForTimeout(400);
    const samples: GroupSample[] = [];
    // The group is open: every round is a collapse, an expand and, with data rows, the floor.
    for (let i = 0; i < 11; i += 1) {
      samples.push(await toggle(level), await toggle(level));
      await page.waitForTimeout(150); // the fill of the expand is over
      if (level === 3) samples.push(await split(page, (api) => api.insertReadyRows()));
    }
    const of = (kind: GroupSample["kind"]) => {
      const mine = samples.filter((sample) => sample.kind === kind);
      const mid = (key: "rows" | "cells" | "scriptMs" | "workMs" | "paintMs") =>
        median(mine.map((sample) => sample[key]));
      return {
        rows: mid("rows"),
        cells: mid("cells"),
        scriptMs: mid("scriptMs"),
        workMs: mid("workMs"),
        paintMs: mid("paintMs"),
      };
    };
    return {
      expand: of("expand"),
      collapse: of("collapse"),
      ...(level === 3 ? { floor: of("floor") } : {}),
    };
  };
  const groupsOfGroups = await run(1);
  await toggle(2);
  await page.waitForTimeout(400);
  const groupsOfRows = await run(3);
  await split(page, (api) => api.mount(true));
  const expandAll = await split(page, (api) => api.expandAll());
  await split(page, (api) => api.unmount());

  const out = {
    host: "finance-split-grouped",
    cpuThrottle: THROTTLE,
    date: new Date().toISOString(),
    group: { groupsOfGroups, groupsOfRows },
    expandAll,
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    resolve(RESULTS_DIR, "browser-finance-split-grouped.json"),
    `${JSON.stringify(out, null, 2)}\n`,
  );
  console.log(JSON.stringify(out, null, 2));
  // PF-EXPANDALL is a count: exact on any machine.
  expect(expandAll.maxInFlight).toBeLessThanOrEqual(5);
  expect(expandAll.placeholders).toEqual([0, 0]);
  for (const requests of expandAll.requestsPerGrid) expect(requests).toBeLessThanOrEqual(12);
});
