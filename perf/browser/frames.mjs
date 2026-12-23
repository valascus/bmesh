/**
 * What the trace tools share (scroll-trace.mjs, items-trace.mjs): serving a built page, taking a trace, and
 * the CPU time of its frames by kind of work.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
/** `fileOf`: the file of a path that is not in `dir`. */
export const serve = (dir, fileOf = () => undefined) =>
  new Promise((done) => {
    const server = createServer(async (request, response) => {
      try {
        const { pathname } = new URL(request.url, "http://x");
        const path = fileOf(pathname) ?? join(resolve(dir), pathname);
        const body = await readFile(path);
        response.writeHead(200, { "content-type": TYPES[extname(path)] ?? "text/plain" });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    server.listen(0, "127.0.0.1", () => done(server));
  });

const BUCKETS = {
  FunctionCall: "script",
  EvaluateScript: "script",
  TimerFire: "script",
  EventDispatch: "script",
  FireAnimationFrame: "script",
  FireIdleCallback: "script",
  RunMicrotasks: "script",
  "v8.callFunction": "script",
  UpdateLayoutTree: "style",
  Layout: "layout",
  UpdateLayerTree: "prepaint",
  PrePaint: "prepaint",
  Paint: "paint",
  Layerize: "layerize",
  Commit: "commit",
  HitTest: "other",
  MinorGC: "gc",
  MajorGC: "gc",
  BlinkGC: "gc",
};
const bucketOf = (event) =>
  BUCKETS[event.name] ??
  (/GC|Scaveng/i.test(event.name) && event.cat.includes("gc") ? "gc" : undefined);

export const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
};
export const round = (value) => Math.round(value * 100) / 100;

/** `throttle` is that of the pages; `stacks` notes the code that forced a layout, which costs time. */
export const createTracer = ({ throttle, stacks = false }) => {
  /**
   * CPU time (µs) of the thread inside the event, times the throttle. The throttle suspends the thread,
   * so its CPU time is the work alone; time taken by other programs is not in it. `dur` (wall) is what
   * the budget is written in: both are reported. Events of less than a microsecond carry no `tdur`.
   */
  const cpuOf = (event) => (event.tdur ?? 0) * throttle;

  /**
   * Frames of a trace: self time per kind of work between two BeginMainThreadFrame events. `byStep`: between
   * two `step:` marks of the page instead, for work that takes more than one frame (a click, a mount).
   */
  const framesOf = (events, byStep = false) => {
    // The main thread that ran the scroll: other renderers are in the trace too.
    const threads = new Map();
    for (const e of events) {
      if (e.name === "thread_name" && e.args?.name === "CrRendererMain") {
        threads.set(`${e.pid}:${e.tid}`, []);
      }
    }
    for (const e of events) threads.get(`${e.pid}:${e.tid}`)?.push(e);
    const isStep = (e) => e.name.startsWith("step:");
    const main = [...threads.values()].find((list) => list.some(isStep)) ?? [];
    const starts = main
      .filter(byStep ? isStep : (e) => e.name === "BeginMainThreadFrame")
      .map((e) => e.ts)
      .sort((a, b) => a - b);
    const marks = main.filter(isStep).sort((a, b) => a.ts - b.ts);
    // The write of the harness itself needs a layout when something changed before it in the frame (with
    // the floor always). A user who scrolls writes nothing, so such a layout is not one the grid forces.
    const wrote = main.filter((e) => e.name === "wrote").map((e) => e.ts);
    const byHarness = (ts) =>
      marks.some((mark) => mark.ts <= ts && ts <= (wrote.find((end) => end >= mark.ts) ?? 0));
    const spans = main
      .filter((e) => e.ph === "X" && e.dur !== undefined)
      .sort((a, b) => a.ts - b.ts || b.dur - a.dur);
    const frames = starts.slice(0, -1).map((ts, i) => ({
      ts,
      end: starts[i + 1],
      busy: 0,
      cpu: 0,
      layouts: [],
      kinds: {},
      forced: 0,
      readers: [],
      step: undefined,
    }));
    for (const mark of marks) {
      const frame = frames.find((f) => mark.ts >= f.ts && mark.ts < f.end);
      if (frame && frame.step === undefined) frame.step = Number(mark.name.slice(5));
    }
    let at = 0;
    let frame;
    const stack = [];
    const close = (until) => {
      while (stack.length > 0 && stack.at(-1).end <= until) {
        const top = stack.pop();
        if (top.frame) {
          const { kinds } = top.frame;
          kinds[top.kind] = (kinds[top.kind] ?? 0) + (top.dur - top.child) / 1000;
        }
      }
    };
    for (const e of spans) {
      close(e.ts);
      if (stack.length === 0) {
        while (at < frames.length && frames[at].end <= e.ts) at += 1;
        frame = at < frames.length && e.ts >= frames[at].ts ? frames[at] : undefined;
        if (frame) {
          frame.busy += e.dur / 1000;
          frame.cpu += cpuOf(e) / 1000;
        }
      }
      if (e.name === "Layout" && frame) {
        const { dirtyObjects, totalObjects } = e.args?.beginData ?? {};
        frame.layouts.push([dirtyObjects, totalObjects]);
      }
      const parent = stack.at(-1);
      if (parent) parent.child += cpuOf(e);
      const kind = bucketOf(e) ?? parent?.kind ?? "other";
      const nested = (kind === "style" || kind === "layout") && parent?.kind === "script";
      if (nested && frame && !byHarness(e.ts)) {
        frame.forced += 1;
        const calls = e.args?.beginData?.stackTrace ?? [];
        const names = calls.slice(0, 4).map((call) => `${call.functionName}:${call.lineNumber}`);
        if (stacks) frame.readers.push(`${e.name} in ${names.join(" < ")}`);
      }
      stack.push({ end: e.ts + e.dur, dur: cpuOf(e), child: 0, kind, frame });
    }
    close(Infinity);
    return frames.filter((f) => f.step !== undefined);
  };

  const trace = async (cdp, run) => {
    const events = [];
    const onData = ({ value }) => events.push(...value);
    cdp.on("Tracing.dataCollected", onData);
    await cdp.send("Tracing.start", {
      categories:
        "devtools.timeline,disabled-by-default-devtools.timeline.frame,toplevel,v8,blink.user_timing,disabled-by-default-v8.gc" +
        (stacks ? ",disabled-by-default-devtools.timeline.stack" : ""),
      transferMode: "ReportEvents",
    });
    await run();
    const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
    await cdp.send("Tracing.end");
    await done;
    cdp.off("Tracing.dataCollected", onData);
    return events;
  };
  return { framesOf, trace, cpuOf };
};
