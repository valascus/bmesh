/**
 * P2 Step 0 trace breakdown (phase v2-02 §4, D-31 evidence). Opt-in: `PERF_TRACE=1`.
 *
 *   bun --cwd apps/examples x vite build --config vite.perf.config.ts
 *   PERF_TRACE=1 bun x playwright test --config playwright.perf.config.ts trace-breakdown
 *
 * For mount (flat 100k), vertical scroll (1 row/frame) and horizontal scroll (12 px/frame) on the
 * bmesh perf page at the harness CPU throttle, it records a CDP trace plus a V8 CPU profile and
 * reports where main-thread time goes: scripting vs style/layout vs paint/composite vs GC vs other,
 * the remaining wall time (vsync wait / idle), and the top self-time JS functions.
 * Writes perf/results/trace-breakdown.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, type CDPSession, type Page } from "@playwright/test";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const ROW_PX = 28;

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: { name?: string };
}

const BUCKETS: Record<string, string> = {
  FunctionCall: "scripting",
  EvaluateScript: "scripting",
  "v8.compile": "scripting",
  "v8.compileModule": "scripting",
  "v8.evaluateModule": "scripting",
  "V8.Execute": "scripting",
  TimerFire: "scripting",
  EventDispatch: "scripting",
  FireAnimationFrame: "scripting",
  RunMicrotasks: "scripting",
  "v8.callFunction": "scripting",
  RunAllPromiseCallbacks: "scripting",
  ParseHTML: "scripting",
  UpdateLayoutTree: "style",
  RecalculateStyles: "style",
  ParseAuthorStyleSheet: "style",
  Layout: "layout",
  UpdateLayerTree: "layout",
  HitTest: "layout",
  PrePaint: "paint",
  Paint: "paint",
  PaintImage: "paint",
  Layerize: "paint",
  CompositeLayers: "paint",
  Commit: "paint",
  MinorGC: "gc",
  MajorGC: "gc",
  "V8.GC_SCAVENGER": "gc",
  BlinkGC: "gc",
};

/** Self time per bucket on the renderer main thread, inside [from, to] (µs). */
const breakdown = (events: readonly TraceEvent[], from: number, to: number) => {
  const main = events.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain");
  if (!main) return undefined;
  const spans = events
    .filter(
      (e) =>
        e.pid === main.pid &&
        e.tid === main.tid &&
        e.ph === "X" &&
        e.dur !== undefined &&
        e.ts >= from &&
        e.ts <= to,
    )
    .sort((a, b) => a.ts - b.ts || b.dur! - a.dur!);
  const self = new Map<string, number>();
  const stack: { end: number; bucket: string; childTime: number; dur: number }[] = [];
  const close = (until: number) => {
    while (stack.length > 0 && stack[stack.length - 1]!.end <= until) {
      const top = stack.pop()!;
      self.set(top.bucket, (self.get(top.bucket) ?? 0) + top.dur - top.childTime);
    }
  };
  let busy = 0;
  for (const e of spans) {
    close(e.ts);
    const parent = stack[stack.length - 1];
    if (parent) parent.childTime += e.dur!;
    else busy += e.dur!;
    const bucket =
      BUCKETS[e.name] ??
      (parent && parent.bucket !== "task" ? parent.bucket : parent ? `other:${e.name}` : "task");
    stack.push({ end: e.ts + e.dur!, bucket, childTime: 0, dur: e.dur! });
  }
  close(Number.POSITIVE_INFINITY);
  const ms = (us: number) => Math.round(us / 10) / 100;
  const wall = to - from;
  return {
    wallMs: ms(wall),
    mainThreadBusyMs: ms(busy),
    idleOrVsyncWaitMs: ms(Math.max(0, wall - busy)),
    byBucketMs: Object.fromEntries(
      [...self.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, ms(v)]),
    ),
  };
};

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
}
interface Profile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

const topFunctions = (profile: Profile, limit = 12) => {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map<string, number>();
  profile.samples.forEach((id, i) => {
    const node = byId.get(id);
    if (!node) return;
    const { functionName, url, lineNumber } = node.callFrame;
    const file = url.split("/").pop() ?? "";
    const key = `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0));
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return [...self.entries()]
    .filter(([key]) => !key.startsWith("(idle)") && !key.startsWith("(program)"))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([fn, us]) => ({
      fn,
      selfMs: Math.round(us / 10) / 100,
      pct: Math.round((us / total) * 1000) / 10,
    }));
};

const record = async <T>(cdp: CDPSession, run: () => Promise<T>, withProfiler: boolean) => {
  const events: TraceEvent[] = [];
  const onData = (payload: { value: TraceEvent[] }) => events.push(...payload.value);
  cdp.on("Tracing.dataCollected", onData);
  if (withProfiler) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  }
  await cdp.send("Tracing.start", {
    categories:
      "devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,toplevel,v8",
    transferMode: "ReportEvents",
  });
  if (withProfiler) await cdp.send("Profiler.start");
  const result = await run();
  const profile = withProfiler
    ? ((await cdp.send("Profiler.stop")) as { profile: Profile }).profile
    : undefined;
  const done = new Promise<void>((r) => cdp.once("Tracing.tracingComplete", () => r()));
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", onData);
  return { events, profile, result };
};

/** Trace window: first to last complete event on the renderer main thread. */
const windowOf = (events: readonly TraceEvent[]) => {
  const main = events.find((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain");
  const xs = events.filter(
    (e) => e.ph === "X" && e.dur !== undefined && e.pid === main?.pid && e.tid === main?.tid,
  );
  const from = Math.min(...xs.map((e) => e.ts));
  const to = Math.max(...xs.map((e) => e.ts + e.dur!));
  return { from, to };
};

type Perf = (page: Page, source: string, arg?: unknown) => Promise<unknown>;
const perf: Perf = (page, source, arg) =>
  page.evaluate(
    ([src, value]) =>
      // eslint-disable-next-line no-new-func
      new Function("api", "arg", `return (${src})(api, arg);`)(
        (window as unknown as { __perf: unknown }).__perf,
        value,
      ),
    [source, arg] as const,
  );

test("trace breakdown: mount, scroll, h-scroll (bmesh)", async ({ page }) => {
  test.skip(process.env.PERF_TRACE !== "1", "opt-in: PERF_TRACE=1");
  const response = await page.goto("/bmesh.html");
  test.skip(!response?.ok(), "bmesh perf page not built");
  await page.waitForFunction(() => "__perf" in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  const out: Record<string, unknown> = { cpuThrottle: THROTTLE, date: new Date().toISOString() };

  // Warm the JIT and caches like the harness does (it takes the median of 3).
  for (let i = 0; i < 2; i += 1) await perf(page, "(api) => api.mount({ rows: 100000 })");

  // Each scenario runs twice: a plain trace for the time buckets (no sampling overhead), then
  // with the V8 sampling profiler for the top self-time functions.
  const scenario = async <T>(prepare: () => Promise<unknown>, run: () => Promise<T>) => {
    await prepare();
    const plain = await record(cdp, run, false);
    await prepare();
    const sampled = await record(cdp, run, true);
    const w = windowOf(plain.events);
    return {
      result: plain.result,
      breakdown: breakdown(plain.events, w.from, w.to),
      topFunctions: sampled.profile ? topFunctions(sampled.profile) : [],
    };
  };

  // The driver's mount() unmounts first; unmount outside the trace so only the mount is measured.
  const mount = await scenario(
    () => perf(page, "(api) => api.unmount()"),
    () => perf(page, "(api) => api.mount({ rows: 100000 })") as Promise<number>,
  );
  out.mount = { driverMs: mount.result, ...mount.breakdown, topFunctions: mount.topFunctions };

  for (const [label, axis, steps, delta] of [
    ["vertical 1 row/frame", "y", 120, ROW_PX],
    ["horizontal 12 px/frame", "x", 100, 12],
  ] as const) {
    const run = await scenario(
      async () => {
        await perf(page, "(api) => api.mount({ rows: 100000 })");
        if (axis === "y") await perf(page, "(api) => api.scrollTo('y', 200 * 28)");
      },
      () =>
        perf(page, "(api, a) => api.scrollRun(a[0], a[1], a[2])", [axis, steps, delta]) as Promise<
          number[]
        >,
    );
    const deltas = [...run.result].sort((a, b) => a - b);
    const p = (q: number) => deltas[Math.min(deltas.length - 1, Math.ceil(q * deltas.length) - 1)];
    const b = run.breakdown;
    out[label] = {
      frames: steps,
      rafIntervalP50: p(0.5),
      rafIntervalP95: p(0.95),
      ...b,
      perFrameBusyMs: b ? Math.round((b.mainThreadBusyMs / steps) * 100) / 100 : undefined,
      topFunctions: run.topFunctions,
    };
  }
  await perf(page, "(api) => api.unmount()");

  const file = resolve(process.cwd(), "perf/results/trace-breakdown.json");
  mkdirSync(resolve(process.cwd(), "perf/results"), { recursive: true });
  writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out, null, 2));
});
