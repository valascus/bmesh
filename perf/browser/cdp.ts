/** CDP trace helpers shared by the browser perf specs. */
import type { CDPSession } from "@playwright/test";

export interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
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

export const startTrace = async (cdp: CDPSession): Promise<() => Promise<TraceEvent[]>> => {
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
