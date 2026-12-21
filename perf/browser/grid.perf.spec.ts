/**
 * bmesh vs other-grid browser perf scenarios (Chromium, CDP CPU throttle 4×, built bundles).
 *
 * For each host page (bmesh.html, othergrid.html when built) it records:
 *  - mount → first rows painted (1k / 100k / 1M flat, grouped 10k × 500), median of 3;
 *  - vertical scroll (1 row/frame and 10 rows/frame) and horizontal scroll: per-frame main-thread
 *    busy time from a CDP trace (p50/p95/p99), long tasks, React commits per frame;
 *  - interaction latency to next paint: arrow focus move, row selection, select all, group toggle,
 *    column resize drag, sort and filter change (median of 5);
 *  - JS heap after scrolling 5,000 rows and listener/node counts after unmount;
 *  - live cell patch throughput; requests during a 1,000-row scroll at 100 ms latency.
 * Results: perf/results/browser-<host>.json. The report generator turns them into a table.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test, type CDPSession, type Page } from "@playwright/test";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const HOSTS = (process.env.PERF_HOSTS ?? "bmesh,othergrid").split(",");
const RESULTS_DIR = resolve(process.cwd(), "perf/results");
const ROW_PX = 28;

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  cat: string;
  args?: { name?: string };
}

const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)]! * 100) / 100;
};
const median = (values: readonly number[]): number => percentile(values, 50);

const startTrace = async (cdp: CDPSession): Promise<() => Promise<TraceEvent[]>> => {
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", (payload: { value: TraceEvent[] }) => {
    events.push(...payload.value);
  });
  await cdp.send("Tracing.start", {
    categories: "devtools.timeline,disabled-by-default-devtools.timeline.frame,toplevel",
    transferMode: "ReportEvents",
  });
  return async () => {
    const done = new Promise<void>((resolveDone) =>
      cdp.once("Tracing.tracingComplete", () => resolveDone()),
    );
    await cdp.send("Tracing.end");
    await done;
    return events;
  };
};

/** Per-frame main-thread busy time (ms) between BeginMainThreadFrame markers. */
const frameStats = (events: readonly TraceEvent[]) => {
  const mainThread = events.find(
    (event) => event.name === "thread_name" && event.args?.name === "CrRendererMain",
  );
  if (!mainThread) return { frames: 0, p50: NaN, p95: NaN, p99: NaN, longTasks: 0 };
  const onMain = (event: TraceEvent) =>
    event.pid === mainThread.pid && event.tid === mainThread.tid;
  const frameStarts = events
    .filter((event) => onMain(event) && event.name === "BeginMainThreadFrame")
    .map((event) => event.ts)
    .sort((a, b) => a - b);
  const tasks = events
    .filter(
      (event) =>
        onMain(event) &&
        event.ph === "X" &&
        (event.name === "RunTask" || event.name === "ThreadControllerImpl::RunTask") &&
        event.dur,
    )
    .sort((a, b) => a.ts - b.ts);
  const busy: number[] = [];
  let t = 0;
  for (let f = 0; f + 1 < frameStarts.length; f += 1) {
    const start = frameStarts[f]!;
    const end = frameStarts[f + 1]!;
    let total = 0;
    while (t < tasks.length && tasks[t]!.ts < end) {
      if (tasks[t]!.ts >= start) total += tasks[t]!.dur!;
      t += 1;
    }
    busy.push(total / 1000);
  }
  const longTasks = tasks.filter((task) => task.dur! > 50_000).length;
  return {
    frames: busy.length,
    p50: percentile(busy, 50),
    p95: percentile(busy, 95),
    p99: percentile(busy, 99),
    longTasks,
  };
};

type PerfApi = {
  mount(options: unknown): Promise<number>;
  unmount(): Promise<void>;
  scrollRun(axis: "x" | "y", steps: number, delta: number): Promise<number[]>;
  scrollTo(axis: "x" | "y", value: number): Promise<void>;
  interact(
    name: string,
    repeats?: number,
    arg?: number,
  ): Promise<{ medianMs: number; commitsPerAction: number } | null>;
  patchThroughput(perBatch: number, batches: number): Promise<number | null>;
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

for (const host of HOSTS) {
  test(`perf scenarios: ${host}`, async ({ page }) => {
    const response = await page.goto(`/${host}.html`);
    test.skip(!response?.ok(), `${host} page not built`);
    await page.waitForFunction(() => "__perf" in window);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    const out: Record<string, unknown> = {
      host,
      cpuThrottle: THROTTLE,
      date: new Date().toISOString(),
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

    // --- Load ---
    const mounts: Record<string, unknown> = {};
    for (const [label, options] of [
      ["flat 1k", { rows: 1_000 }],
      ["flat 100k", { rows: 100_000 }],
      ["flat 1M", { rows: 1_000_000 }],
      ["grouped 10k x 500", { rows: 0, grouped: { groups: 10_000, rowsPerGroup: 500 } }],
    ] as const) {
      mounts[label] = await attempt(`mount ${label}`, async () => {
        const samples: number[] = [];
        for (let i = 0; i < 3; i += 1) samples.push(await mount(options));
        return Math.round(median(samples) * 10) / 10;
      });
    }
    out.mountMs = mounts;
    await perf(page, (api) => api.unmount());
    const baseline = await gcAndHeap(cdp);

    // --- Scroll (100k flat) ---
    const scroll: Record<string, unknown> = {};
    for (const [label, axis, steps, delta] of [
      ["vertical 1 row/frame", "y", 120, ROW_PX],
      ["vertical 10 rows/frame", "y", 60, ROW_PX * 10],
      ["horizontal 12 px/frame", "x", 100, 12],
    ] as const) {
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
          commitsPerFrame: Math.round((commits / steps) * 100) / 100,
        };
      });
    }
    out.scroll = scroll;

    // --- Interactions (100k flat; group toggle on grouped) ---
    const interactions: Record<string, unknown> = {};
    for (const name of [
      "focusMove",
      "toggleRowSelection",
      "selectAll",
      "resizeColumn",
      "sortChange",
      "filterChange",
    ]) {
      interactions[name] = await attempt(name, async () => {
        await mount({ rows: 100_000 });
        return perf(page, (api, n) => api.interact(n as string, 5), name);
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

    // --- Memory: heap after scrolling ~5,000 rows (unthrottled), leaks after unmount ---
    out.memory = await attempt("memory", async () => {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
      try {
        await mount({ rows: 100_000 });
        for (let i = 1; i <= 50; i += 1) {
          await perf(page, (api, top) => api.scrollTo("y", top as number), i * 100 * ROW_PX);
        }
        const loaded = await gcAndHeap(cdp);
        await perf(page, (api) => api.unmount());
        const after = await gcAndHeap(cdp);
        return {
          heapDeltaMB: Math.round((loaded.heapMB - baseline.heapMB) * 100) / 100,
          heapAfterUnmountDeltaMB: Math.round((after.heapMB - baseline.heapMB) * 100) / 100,
          listenersBefore: baseline.listeners,
          listenersLoaded: loaded.listeners,
          listenersAfterUnmount: after.listeners,
          nodesLoaded: loaded.nodes,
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

    mkdirSync(RESULTS_DIR, { recursive: true });
    const file = resolve(RESULTS_DIR, `browser-${host}.json`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    console.log(JSON.stringify(out, null, 2));
  });
}
