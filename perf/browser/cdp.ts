/** CDP trace helpers shared by the browser perf specs. */
import type { CDPSession } from "@playwright/test";

export interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  /** CPU time of the thread (µs). */
  tdur?: number;
  pid: number;
  tid: number;
  cat: string;
  args?: { name?: string };
}

export const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)]! * 100) / 100;
};
export const median = (values: readonly number[]): number => percentile(values, 50);

export const startTrace = async (
  cdp: CDPSession,
  /** More categories, for example `blink.user_timing` (the marks of the page). */
  more: readonly string[] = [],
): Promise<() => Promise<TraceEvent[]>> => {
  const events: TraceEvent[] = [];
  cdp.on("Tracing.dataCollected", (payload: { value: TraceEvent[] }) => {
    events.push(...payload.value);
  });
  await cdp.send("Tracing.start", {
    categories: [
      "devtools.timeline,disabled-by-default-devtools.timeline.frame,toplevel",
      ...more,
    ].join(),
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

/**
 * The renderer main thread that did the most work in the trace. A trace taken through one tab's CDP
 * session still carries every renderer of the browser; with two perf pages open (PF-VS) the first
 * `CrRendererMain` may be the idle one, so pick the busiest.
 */
const busiestMainThread = (events: readonly TraceEvent[]): TraceEvent | undefined => {
  const threads = events.filter(
    (event) => event.name === "thread_name" && event.args?.name === "CrRendererMain",
  );
  if (threads.length <= 1) return threads[0];
  const work = (thread: TraceEvent): number =>
    events
      .filter(
        (event) =>
          event.pid === thread.pid &&
          event.tid === thread.tid &&
          event.ph === "X" &&
          (event.name === "RunTask" || event.name === "ThreadControllerImpl::RunTask"),
      )
      .reduce((total, event) => total + (event.dur ?? 0), 0);
  return threads.reduce((best, thread) => (work(thread) > work(best) ? thread : best));
};

/** Per-frame main-thread busy time (ms) between BeginMainThreadFrame markers. */
export const frameStats = (events: readonly TraceEvent[], busiestOnly = false) => {
  const mainThread = busiestOnly
    ? busiestMainThread(events)
    : events.find((event) => event.name === "thread_name" && event.args?.name === "CrRendererMain");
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

/** Events that run script of the page. Microtasks and garbage collection inside them are part of them. */
const SCRIPT_EVENTS = new Set([
  "FireAnimationFrame",
  "FireIdleCallback",
  "FunctionCall",
  "EvaluateScript",
  "EventDispatch",
  "TimerFire",
  "RunMicrotasks",
  "HandlePostMessage",
]);
const LAYOUT_EVENTS = new Set(["Layout", "UpdateLayoutTree"]);

/**
 * Script time of the page per frame between two marks (ms), layout and paint left out. A layout that
 * the script itself forces is inside: it is counted, and `forcedLayouts` says how many there were.
 * `cpu` is the same in CPU time of the thread, times the throttle (which suspends the thread), as in
 * `scroll-trace.mjs`: what other programs take is not in it.
 */
export const scriptPerFrame = (
  events: readonly TraceEvent[],
  fromMark: string,
  toMark: string,
  throttle: number,
) => {
  const main = busiestMainThread(events);
  const markAt = (name: string): number =>
    events.findLast((event) => event.name === name && event.pid === main?.pid)?.ts ?? Number.NaN;
  const [from, to] = [markAt(fromMark), markAt(toMark)];
  const own = events
    .filter(
      (event) =>
        event.pid === main?.pid && event.tid === main.tid && event.ts >= from && event.ts <= to,
    )
    .sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const frames: number[] = [];
  const cpu: number[] = [];
  let end = 0;
  let forcedLayouts = 0;
  for (const event of own) {
    if (event.name === "BeginMainThreadFrame") {
      frames.push(0);
      cpu.push(0);
    }
    if (event.ph !== "X" || event.dur === undefined) continue;
    if (LAYOUT_EVENTS.has(event.name) && event.ts < end) forcedLayouts += 1;
    if (!SCRIPT_EVENTS.has(event.name) || event.ts < end) continue; // inside the last one
    end = event.ts + event.dur;
    if (frames.length === 0) continue;
    frames[frames.length - 1]! += event.dur / 1000;
    cpu[cpu.length - 1]! += ((event.tdur ?? 0) * throttle) / 1000;
  }
  frames.pop(); // cut off by the mark
  cpu.pop();
  return {
    frames: frames.length,
    p50: percentile(frames, 50),
    p95: percentile(frames, 95),
    p99: percentile(frames, 99),
    cpuP50: percentile(cpu, 50),
    cpuP95: percentile(cpu, 95),
    forcedLayouts,
  };
};

/** Main-thread busy ms (RunTask durations on CrRendererMain) between two trace timestamps (µs). */
export const busyMs = (events: readonly TraceEvent[], fromTs = 0, toTs = Infinity): number => {
  const mainThread = events.find(
    (event) => event.name === "thread_name" && event.args?.name === "CrRendererMain",
  );
  if (!mainThread) return Number.NaN;
  let total = 0;
  for (const event of events) {
    if (event.pid !== mainThread.pid || event.tid !== mainThread.tid || event.ph !== "X") continue;
    if (event.name !== "RunTask" && event.name !== "ThreadControllerImpl::RunTask") continue;
    if (event.ts < fromTs || event.ts > toTs) continue;
    total += event.dur ?? 0;
  }
  return Math.round(total / 10) / 100;
};
