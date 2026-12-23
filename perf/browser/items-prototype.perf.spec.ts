/**
 * The variant `items-prototype-4500` (master plan §10.1, exit of P9): the reference page "Items" with
 * every option on, production React, CDP CPU throttle 4×. Writes perf/results/browser-items-prototype.json:
 *  - mount: median of 5, over a server that answers at once ("in memory") and one that takes 120 ms;
 *  - scroll: main-thread time per frame, one row per frame down and 12 px per frame sideways;
 *  - select: script time of ticking a row and of select all, the bulk bar of the page included;
 *  - DOM nodes of the grid.
 * The limits of §10.2 for time bind on a quiet computer (council r6, W5): here they are printed next to
 * the numbers. What does not depend on the computer is asserted.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type CDPSession, type Page } from "@playwright/test";
import type { ItemsPerfApi } from "../../apps/examples/perf/items-prototype-host";
import { frameStats, median, startTrace } from "./cdp";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const RESULTS_DIR = resolve(process.cwd(), process.env.PERF_RESULTS_DIR ?? "perf/results");
const HOSTS = (process.env.PERF_HOSTS ?? "bmesh,othergrid").split(",");
type Host = Window & { __perfItems: ItemsPerfApi };

const scriptMs = async (cdp: CDPSession): Promise<number> => {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  return metrics.find(({ name }) => name === "ScriptDuration")!.value * 1_000;
};
const mount = (page: Page, latencyMs: number) =>
  page.evaluate((ms) => (window as unknown as Host).__perfItems.mount(ms), latencyMs);

test("perf scenarios: items-prototype-4500 (the reference page)", async ({ page }) => {
  test.skip(!HOSTS.includes("bmesh"), "bmesh not selected");
  const response = await page.goto("/items-prototype.html");
  test.skip(!response?.ok(), "items-prototype page not built");
  await page.waitForFunction(() => "__perfItems" in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });

  const mounts: Record<string, { commitMs: number; paintMs: number }> = {};
  for (const [name, latency] of [
    ["server120ms", 120],
    ["inMemory", 0],
  ] as const) {
    const runs: { commitMs: number; paintMs: number }[] = [];
    await mount(page, latency); // the first one compiles
    for (let i = 0; i < 5; i += 1) runs.push(await mount(page, latency));
    mounts[name] = {
      commitMs: median(runs.map((run) => run.commitMs)),
      paintMs: median(runs.map((run) => run.paintMs)),
    };
  }
  await page.waitForTimeout(500);

  const scroll: Record<string, ReturnType<typeof frameStats>> = {};
  for (const [name, axis, steps, delta] of [
    ["vertical1Row", "y", 120, 36],
    ["horizontal12px", "x", 28, 12],
  ] as const) {
    const stop = await startTrace(cdp);
    await page.evaluate(([a, s, d]) => (window as unknown as Host).__perfItems.scrollRun(a, s, d), [
      axis,
      steps,
      delta,
    ] as const);
    scroll[name] = frameStats(await stop());
    await page.waitForTimeout(300);
  }

  const select: Record<string, number> = {};
  for (const what of ["row", "all"] as const) {
    const runs: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const before = await scriptMs(cdp);
      await page.evaluate((w) => (window as unknown as Host).__perfItems.select(w), what);
      runs.push((await scriptMs(cdp)) - before);
      await page.waitForTimeout(50);
    }
    select[what] = median(runs.slice(2));
  }
  const { domNodes, shownRows } = await page.evaluate(() => {
    const perf = (window as unknown as Host).__perfItems;
    return { domNodes: perf.domNodes(), shownRows: perf.shownRows() };
  });
  await page.evaluate(() => (window as unknown as Host).__perfItems.unmount());

  const out = {
    host: "items-prototype",
    rows: 4_532,
    cpuThrottle: THROTTLE,
    date: new Date().toISOString(),
    reactBuild: "production",
    mount: mounts,
    scroll,
    selectScriptMs: select,
    domNodes,
    shownRows,
    limits: {
      "PF-MOUNT (first rows, one grid)": "commit 60 ms, paint 100 ms",
      "PF-SCROLL (reported target)": "p95 12 ms, no long task",
      "PF-HSCROLL": "p95 10 ms",
      "PF-SELECT (script)": "4 ms",
      "PF-DOM": "2,500 nodes",
    },
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    resolve(RESULTS_DIR, "browser-items-prototype.json"),
    `${JSON.stringify(out, null, 2)}\n`,
  );
  console.log(JSON.stringify(out, null, 2));
  expect(domNodes, "PF-DOM").toBeLessThanOrEqual(2_500);
  expect(scroll.vertical1Row!.longTasks, "PF-SCROLL").toBe(0);
  expect(scroll.horizontal12px!.longTasks, "PF-HSCROLL").toBe(0);
});
