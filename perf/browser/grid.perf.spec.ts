/**
 * bmesh vs other-grid browser perf scenarios (Chromium, CDP CPU throttle 4×, built bundles).
 *
 * For each host page (bmesh.html, othergrid.html when built) it records:
 *  - mount → first rows painted (1k / 100k / 1M flat, grouped 10k × 500), median of 5 (PF-MOUNT);
 *  - vertical scroll (1 row/frame and 10 rows/frame) and horizontal scroll: per-frame main-thread
 *    busy time from a CDP trace (p50/p95/p99), long tasks, React commits per frame;
 *  - interaction latency to next paint: arrow focus move, row selection, select all, group toggle,
 *    column resize drag, sort and filter change (median of 5);
 *  - JS heap after scrolling 5,000 rows and listener/node counts after unmount;
 *  - live cell patches (PF-PATCH, T-PF-06): script per frame while 1,000 a second arrive, and one burst
 *    of 1,000 in a frame, to the paint; requests during a 1,000-row scroll at 100 ms latency.
 * Results: perf/results/browser-<host>.json. The report generator turns them into a table.
 *
 * Timing runs on the PRODUCTION React build (phase v2-02 §4). Mount is a `performance.measure` from
 * the grid api's construction to the paint after the first data-row commit ("per grid, visible
 * rows, production build, marks"). React commit counts come from a second pass over the same page
 * built with the profiling React (`/profiling/bmesh.html`), written to
 * perf/results/browser-<host>-commits.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, type CDPSession, type Page } from "@playwright/test";
import { frameStats, median, percentile, scriptPerFrame, startTrace } from "./cdp";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const HOSTS = (process.env.PERF_HOSTS ?? "bmesh,othergrid").split(",");
const RESULTS_DIR = resolve(process.cwd(), process.env.PERF_RESULTS_DIR ?? "perf/results");
const ROW_PX = 28;
/** `PERF_ONLY=mount` or `patches`: that section alone, written to browser-<host>-<section>.json instead. */
const ONLY = process.env.PERF_ONLY;
/** PF-MOUNT is the median of 5 (master plan §10.2, council v2-budgets r2). */
const MOUNT_RUNS = 5;

type PerfApi = {
  reactBuild: "production" | "profiling";
  lastMount(): { ms: number; commitMs: number; preStartMs: number } | undefined;
  mount(options: unknown): Promise<number>;
  unmount(): Promise<void>;
  scrollRun(axis: "x" | "y", steps: number, delta: number): Promise<number[]>;
  scrollTo(axis: "x" | "y", value: number): Promise<void>;
  interact(
    name: string,
    repeats?: number,
    arg?: number,
    prepare?: boolean,
  ): Promise<{ medianMs: number; commitsPerAction: number } | null>;
  patchThroughput(perBatch: number, batches: number): Promise<number | null>;
  /** Missing in pages of builds before PF-PATCH was measured as a stream. */
  patchStream?(
    perSecond: number,
    ms: number,
  ): Promise<{ patches: number; frames: number; perSecond: number; requests: number } | null>;
  openFirstGroup(): Promise<void>;
  resetCommits(): void;
  commits(): number;
  requests(): number;
};

const perf = <T>(
  page: Page,
  fn: (api: PerfApi, arg: unknown) => T | Promise<T>,
  arg?: unknown,
): Promise<T> =>
  page.evaluate(
    ([source, value]) => {
      const api = (window as unknown as { __perf: PerfApi }).__perf;
      // eslint-disable-next-line no-new-func
      return new Function("api", "arg", `return (${source})(api, arg);`)(api, value) as T;
    },
    [fn.toString(), arg] as const,
  );

const gcAndHeap = async (
  cdp: CDPSession,
): Promise<{ heapMB: number; listeners: number; nodes: number }> => {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
  const counters = (await cdp.send("Memory.getDOMCounters")) as {
    jsEventListeners: number;
    nodes: number;
  };
  return {
    heapMB: Math.round((heap.usedSize / 1024 / 1024) * 100) / 100,
    listeners: counters.jsEventListeners,
    nodes: counters.nodes,
  };
};

/** Interactions with a budget for script time (PF-FOCUS, PF-SELECT). */
const SCRIPTED: readonly string[] = ["focusMove", "toggleRowSelection", "selectAll"];
const SCRIPT_RUNS = 20;
/** Script time of the page so far (ms), layout and style left out. */
const scriptTime = async (cdp: CDPSession): Promise<number> => {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  return (metrics.find((metric) => metric.name === "ScriptDuration")?.value ?? Number.NaN) * 1_000;
};

const SCROLL_SCENARIOS = [
  ["vertical 1 row/frame", "y", 120, ROW_PX],
  ["vertical 10 rows/frame", "y", 60, ROW_PX * 10],
  ["horizontal 12 px/frame", "x", 100, 12],
] as const;
const INTERACTIONS = [
  "focusMove",
  "toggleRowSelection",
  "selectAll",
  "resizeColumn",
  "sortChange",
  "filterChange",
] as const;

/** PF-PATCH: cell patches a second on visible rows, and for how long after the warm-up. */
const PATCHES_PER_SECOND = 1_000;
const PATCH_STREAM_MS = 4_000;
/** The first is judged; the other two are reported. */
const PATCH_VIEWS = [
  ["flat", { rows: 100_000 }],
  ["deferredApply", { rows: 100_000, live: "apply" }],
  ["grouped", { rows: 0, grouped: { groups: 10_000, rowsPerGroup: 500 }, keepsPatches: true }],
] as const;
/** Mounts a view and sends the stream; null when the page or the grid cannot. */
const streamPatches = async (page: Page, options: (typeof PATCH_VIEWS)[number][1]) => {
  if (!(await perf(page, (api) => api.patchStream !== undefined))) return null;
  await perf(page, (api, o) => api.mount(o), options);
  if ("grouped" in options) await perf(page, (api) => api.openFirstGroup());
  return perf(
    page,
    (api, a) => {
      const [perSecond, ms] = a as [number, number];
      return api.patchStream!(perSecond, ms);
    },
    [PATCHES_PER_SECOND, PATCH_STREAM_MS],
  );
};

// React commit counts need <Profiler>, which only reports in the profiling build: a second, untimed
// pass over the same page built with `react-dom/profiling`.
test("perf commit counts: bmesh (profiling React)", async ({ page }) => {
  test.skip(!HOSTS.includes("bmesh"), "bmesh not selected");
  const response = await page.goto("/profiling/bmesh.html");
  test.skip(!response?.ok(), "profiling page not built (PERF_REACT=profiling)");
  await page.waitForFunction(() => "__perf" in window);
  const out: Record<string, unknown> = { host: "bmesh", reactBuild: "profiling" };
  const mount = (options: unknown) => perf(page, (api, o) => api.mount(o), options);
  const mountCommits: Record<string, number> = {};
  await mount({ rows: 100_000 });
  mountCommits["flat 100k"] = await perf(page, (api) => api.commits());
  out.mountCommits = mountCommits;
  const scroll: Record<string, unknown> = {};
  for (const [label, axis, steps, delta] of SCROLL_SCENARIOS) {
    await mount({ rows: 100_000 });
    if (axis === "y") await perf(page, (api) => api.scrollTo("y", 200 * 28));
    await perf(page, (api) => api.resetCommits());
    await perf(
      page,
      (api, a) => {
        const [ax, s, d] = a as ["x" | "y", number, number];
        return api.scrollRun(ax, s, d);
      },
      [axis, steps, delta],
    );
    const commits = await perf(page, (api) => api.commits());
    scroll[label] = { commitsPerFrame: Math.round((commits / steps) * 100) / 100 };
  }
  out.scroll = scroll;
  const interactions: Record<string, unknown> = {};
  for (const name of INTERACTIONS) {
    await mount({ rows: 100_000 });
    const result = await perf(page, (api, n) => api.interact(n as string, 5), name);
    interactions[name] = { commitsPerAction: result?.commitsPerAction ?? null };
  }
  out.interactions = interactions;
  const patchStream: Record<string, unknown> = {};
  for (const [label, options] of PATCH_VIEWS) {
    // Every render of the grid is part of a commit that <Profiler> reports: 0 commits are 0 renders.
    const run = await streamPatches(page, options);
    if (run) patchStream[label] = { ...run, commits: await perf(page, (api) => api.commits()) };
  }
  out.patchStream = patchStream;
  await perf(page, (api) => api.unmount());
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(
    resolve(RESULTS_DIR, "browser-bmesh-commits.json"),
    `${JSON.stringify(out, null, 2)}\n`,
  );
});

for (const host of HOSTS) {
  test(`perf scenarios: ${host}`, async ({ page }) => {
    const response = await page.goto(`/${host}.html`);
    test.skip(!response?.ok(), `${host} page not built`);
    await page.waitForFunction(() => "__perf" in window);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    const out: Record<string, unknown> = {
      host,
      cpuThrottle: THROTTLE,
      date: new Date().toISOString(),
      reactBuild: await perf(page, (api) => api.reactBuild ?? "profiling"),
    };

    const write = (suffix: string, result: unknown): void => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      const text = JSON.stringify(result, null, 2);
      writeFileSync(resolve(RESULTS_DIR, `browser-${host}${suffix}.json`), `${text}\n`);
      console.log(text);
    };

    // Each section remounts, so one broken scenario cannot poison the next; failures are recorded.
    const attempt = async <T>(
      label: string,
      run: () => Promise<T>,
    ): Promise<T | { error: string }> => {
      try {
        return await run();
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0]! : String(error);
        console.log(`[${host}] ${label} failed: ${message}`);
        return { error: message };
      }
    };
    const mount = (options: unknown) => perf(page, (api, o) => api.mount(o), options);

    // --- PF-PATCH: a stream of cell patches ---
    // Each view in a page of its own, as scroll-trace.mjs does: the sections here mount a million rows
    // and send bursts, and what they leave behind (garbage, compiled code) is not the cost of a patch.
    const patchStreams = async (): Promise<Record<string, unknown>> => {
      const views: Record<string, unknown> = {};
      for (const [label, options] of PATCH_VIEWS) {
        views[label] = await attempt(`patch stream ${label}`, async () => {
          const own = await page.context().newPage();
          try {
            await own.goto(`/${host}.html`);
            await own.waitForFunction(() => "__perf" in window);
            const ownCdp = await own.context().newCDPSession(own);
            await ownCdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
            const stop = await startTrace(ownCdp, ["blink.user_timing"]);
            const run = await streamPatches(own, options);
            const events = await stop();
            return (
              run && {
                ...run,
                script: scriptPerFrame(
                  events,
                  "bmesh:patches:start",
                  "bmesh:patches:end",
                  THROTTLE,
                ),
              }
            );
          } finally {
            await own.close();
          }
        });
      }
      return views;
    };
    if (ONLY === "patches") {
      out.patchStream = await patchStreams();
      write("-patches", out);
      return;
    }

    // --- Load ---
    const mounts: Record<string, unknown> = {};
    const mountDetail: Record<string, unknown> = {};
    for (const [label, options] of [
      ["flat 1k", { rows: 1_000 }],
      ["flat 100k", { rows: 100_000 }],
      ["flat 1M", { rows: 1_000_000 }],
      ["grouped 10k x 500", { rows: 0, grouped: { groups: 10_000, rowsPerGroup: 500 } }],
    ] as const) {
      mounts[label] = await attempt(`mount ${label}`, async () => {
        const samples: number[] = [];
        const commitSamples: number[] = [];
        for (let i = 0; i < MOUNT_RUNS; i += 1) {
          samples.push(await mount(options));
          const detail = await perf(page, (api) => api.lastMount());
          if (detail) commitSamples.push(detail.commitMs);
        }
        mountDetail[label] = { toFirstRowsCommitMs: Math.round(median(commitSamples) * 10) / 10 };
        return Math.round(median(samples) * 10) / 10;
      });
    }
    out.mountMs = mounts;
    out.mountDetail = mountDetail;
    out.viewport = page.viewportSize();
    if (ONLY === "mount") {
      write("-mount", out);
      return;
    }
    await perf(page, (api) => api.unmount());
    const baseline = await gcAndHeap(cdp);

    // --- Scroll (100k flat) ---
    const scroll: Record<string, unknown> = {};
    for (const [label, axis, steps, delta] of SCROLL_SCENARIOS) {
      scroll[label] = await attempt(`scroll ${label}`, async () => {
        await mount({ rows: 100_000 });
        if (axis === "y") await perf(page, (api) => api.scrollTo("y", 200 * 28));
        await perf(page, (api) => api.resetCommits());
        const stop = await startTrace(cdp);
        let rafDeltas: number[] = [];
        let failure: unknown;
        try {
          rafDeltas = await perf(
            page,
            (api, a) => {
              const [ax, s, d] = a as ["x" | "y", number, number];
              return api.scrollRun(ax, s, d);
            },
            [axis, steps, delta],
          );
        } catch (error) {
          failure = error;
        }
        const events = await stop();
        if (failure) throw failure;
        const commits = await perf(page, (api) => api.commits());
        return {
          ...frameStats(events),
          rafP95: percentile(rafDeltas, 95),
          // Production React reports no <Profiler> commits: counts come from the profiling pass.
          ...(out.reactBuild === "profiling"
            ? { commitsPerFrame: Math.round((commits / steps) * 100) / 100 }
            : {}),
        };
      });
    }
    out.scroll = scroll;

    // --- Interactions (100k flat; group toggle on grouped) ---
    const interactions: Record<string, unknown> = {};
    for (const name of INTERACTIONS) {
      interactions[name] = await attempt(name, async () => {
        await mount({ rows: 100_000 });
        const timed = await perf(page, (api, n) => api.interact(n as string, 5), name);
        if (timed === null || !SCRIPTED.includes(name)) return timed;
        // One action at a time, up to its paint, next to the same loop without an action (what the
        // harness costs). Medians: work the page does on its own falls into a few samples only.
        const samples: Record<string, number[]> = { [name]: [], none: [] };
        for (let i = 0; i < SCRIPT_RUNS; i += 1) {
          for (const action of [name, "none"]) {
            const before = await scriptTime(cdp);
            await perf(page, (api, n) => api.interact(n as string, 1, undefined, false), action);
            samples[action]!.push((await scriptTime(cdp)) - before);
          }
        }
        // Toggles alternate (select, clear): the slower of the two is the one that is reported.
        const slower = Math.max(
          ...[0, 1].map((turn) => median(samples[name]!.filter((_, i) => i % 2 === turn))),
        );
        const scriptMs = slower - median(samples.none!);
        return { ...timed, scriptMs: Math.round(scriptMs * 100) / 100 };
      });
    }
    interactions.toggleGroup = await attempt("toggleGroup", async () => {
      await mount({ rows: 0, grouped: { groups: 10_000, rowsPerGroup: 500 } });
      return perf(page, (api) => api.interact("toggleGroup", 6));
    });
    out.interactions = interactions;
    out.patchMsPerBurst = await attempt("patches", async () => {
      await mount({ rows: 100_000 });
      return perf(page, (api) => api.patchThroughput(1_000, 30));
    });
    out.patchStream = await patchStreams();

    // --- Memory: heap after scrolling ~5,000 rows (unthrottled), leaks after unmount ---
    out.memory = await attempt("memory", async () => {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      try {
        await mount({ rows: 100_000 });
        for (let i = 1; i <= 50; i += 1) {
          await perf(page, (api, top) => api.scrollTo("y", top as number), i * 100 * ROW_PX);
        }
        const loaded = await gcAndHeap(cdp);
        // PF-DOM is per grid: nodes under the grid's root (header + body + footer), not the page.
        const domNodesPerGrid = await page.evaluate(() => {
          const root = document.querySelector(".bmesh-root");
          return root ? root.querySelectorAll("*").length + 1 : -1;
        });
        await perf(page, (api) => api.unmount());
        const after = await gcAndHeap(cdp);
        return {
          heapDeltaMB: Math.round((loaded.heapMB - baseline.heapMB) * 100) / 100,
          heapAfterUnmountDeltaMB: Math.round((after.heapMB - baseline.heapMB) * 100) / 100,
          listenersBefore: baseline.listeners,
          listenersLoaded: loaded.listeners,
          listenersAfterUnmount: after.listeners,
          nodesLoaded: loaded.nodes,
          domNodesPerGrid,
          nodesAfterUnmount: after.nodes,
        };
      } finally {
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
      }
    });

    // --- Server-like latency: requests during a ~1,000-row scroll at 100 ms per request ---
    out.latency100ms = await attempt("latency", async () => {
      await mount({ rows: 100_000, latencyMs: 100 });
      const before = await perf(page, (api) => api.requests());
      for (let i = 1; i <= 25; i += 1) {
        await perf(page, (api, top) => api.scrollTo("y", top as number), i * 40 * ROW_PX);
      }
      await page.waitForTimeout(1_000);
      const requests = (await perf(page, (api) => api.requests())) - before;
      return { requestsFor1000RowScroll: requests };
    });
    await perf(page, (api) => api.unmount());

    write("", out);
  });
}
