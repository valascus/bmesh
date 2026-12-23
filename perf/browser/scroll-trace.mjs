/**
 * Where a vertical scroll frame goes, next to a floor (PF-SCROLL evidence, docs/benchmarks/v-scroll-trace.md).
 *
 *   cd apps/examples && OTHER_GRID_ROOT=none bun x vite build --config vite.perf.config.ts --minify false
 *   node perf/browser/scroll-trace.mjs --dirs new=apps/examples/dist-perf[,base=<other build>] \
 *     [--rounds 5] [--turn 1] [--profile] [--counts] [--forced] [--out file.json] [--gate file.json --judge new]
 *
 * `--gate` writes what PF-SCROLL is judged by (council v2-budgets r7, X4): all CPU time of a frame over
 * the run's own median of style, layout, pre-paint, paint and layerize, as a multiple of the same of the
 * floor. A normal production build will do for it; `--minify false` is for `--profile`. With more than one
 * build `--judge` has to name the one that the file is about; `builds` in it has them all.
 *
 * `with=apps/examples/dist-perf?boxes` opens the page of that build with a query (bmesh-host.tsx). Every
 * query has a floor of its own, made from the judged build if that has the query, else from the first.
 * `--turn` is the number of the first round: even rounds go backwards.
 * `--forced` prints the code that read the layout, for each forced one. It selects a row as the run begins, so
 * that the grid writes and clears an announcement during it. Both cost time: not with `--gate`.
 *
 * Rounds alternate between the builds and the floor in one browser. The floor is a copy of the grid's
 * own document (same elements, attributes and styles) whose rows were made before the run: each frame
 * inserts the next one and removes the oldest with plain DOM calls. "clone" is the same with rows
 * cloned from their template in the frame.
 */
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at < 0 ? fallback : (argv[at + 1] ?? "");
};
const builds = opt("dirs", "new=apps/examples/dist-perf")
  .split(",")
  .map((pair) => pair.split(/=(.*)/s).slice(0, 2))
  .map(([label, dir]) => [label, ...dir.split("?")]);
const gateFile = opt("gate", "");
if (gateFile && argv.includes("--forced")) {
  console.error("--forced changes the times: not with --gate");
  process.exit(2);
}
const JUDGED = opt("judge", builds.length === 1 ? builds[0][0] : "");
if (gateFile && !builds.some(([label]) => label === JUDGED)) {
  const names = builds.map(([label]) => label).join(", ");
  console.error(`--gate judges one build: name it with --judge (${names})`);
  process.exit(2);
}
const TURN = Number(opt("turn", 1));
const ROUNDS = Number(opt("rounds", 5));
const STEPS = Number(opt("steps", 120));
const THROTTLE = Number(opt("throttle", 4));
const STACKS = argv.includes("--forced");
const FLOORS = opt("floors", "floor,clone").split(",").filter(Boolean);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const serve = (dir) =>
  new Promise((done) => {
    const server = createServer(async (request, response) => {
      try {
        const path = join(resolve(dir), new URL(request.url, "http://x").pathname);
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

/**
 * CPU time (µs) of the thread inside the event, times the throttle. The throttle suspends the thread,
 * so its CPU time is the work alone; time taken by other programs is not in it. `dur` (wall) is what
 * the budget is written in: both are reported. Events of less than a microsecond carry no `tdur`.
 */
const cpuOf = (event) => (event.tdur ?? 0) * THROTTLE;

const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
};
const round = (value) => Math.round(value * 100) / 100;

/** Frames of a trace: self time per kind of work between two BeginMainThreadFrame events. */
const framesOf = (events) => {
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
    .filter((e) => e.name === "BeginMainThreadFrame")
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
      if (STACKS) frame.readers.push(`${e.name} in ${names.join(" < ")}`);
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
      (STACKS ? ",disabled-by-default-devtools.timeline.stack" : ""),
    transferMode: "ReportEvents",
  });
  await run();
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", onData);
  return events;
};

/** In the page: helpers for the runs. */
const install = () => {
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const settle = (ms) => new Promise((r) => setTimeout(r, ms));
  const scroller = () => document.querySelector(".bmesh-viewport");
  const positioners = () => [...scroller().querySelectorAll(".bmesh-row-positioner")];
  // Data rows have their place in `top`; builds before 2026-12-23 in `transform`.
  const topOf = (row) =>
    parseFloat(row.style.top || /translateY\((.*?)px\)/.exec(row.style.transform)[1]);
  const nodesOf = (row) => {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_ALL);
    let count = 1;
    while (walker.nextNode()) count += 1;
    return count;
  };
  let made;
  /**
   * At least `ms`, and until the fill of the jump is over; otherwise the first step has to lay out its rows.
   * The grid fills after a timer (at most 240 ms), a frame and an idle callback, and a page at rest may get
   * no idle time until its next frame. A round goes the same way, behind the grid, and the last round saw
   * no element come in. Text that changes (the live region) is not waited for: `--forced`
   * has an announcement in the run.
   */
  const atRest = async (ms) => {
    let came = false;
    const isElement = (node) => node.nodeType === Node.ELEMENT_NODE;
    const observer = new MutationObserver((records) => {
      came ||= records.some((r) => [...r.addedNodes].some(isElement));
    });
    observer.observe(document.body, { subtree: true, childList: true });
    await settle(ms);
    do {
      came = false;
      await settle(250);
      await frame();
      await new Promise((r) => requestIdleCallback(r));
      await settle(50);
    } while (came);
    observer.disconnect();
  };
  window.__v = {
    async prepare(settled) {
      await window.__perf.mount({ rows: 100000 });
      await window.__perf.scrollTo("y", 200 * 28);
      // A page that does not know its query would be measured as if it did.
      const isPinned = [...document.querySelectorAll(".bmesh-row .bmesh-pane")].some(
        (pane) => pane.firstElementChild !== null,
      );
      if (location.search && !isPinned) throw new Error(`no pinned column: ${location.search}`);
      if (settled) await atRest(settled);
    },
    async scroll(steps, onStep) {
      const el = scroller();
      let offset = el.scrollTop;
      await frame();
      for (let i = 0; i < steps; i += 1) {
        performance.mark(`step:${i}`);
        offset += 28;
        el.scrollTop = offset;
        performance.mark("wrote");
        await frame();
        onStep?.(i);
      }
      await frame();
      await frame();
    },
    /** Scrolls the grid once and keeps a copy of each row as it entered; then freezes a copy of the grid. */
    async makeFloor(steps, settled) {
      await window.__v.prepare(settled);
      const root = document.querySelector(".bmesh-root");
      const byTop = () => positioners().sort((a, b) => topOf(a) - topOf(b));
      const start = scroller().scrollTop;
      const shell = root.cloneNode(true);
      const seen = new Set(positioners());
      const rows = [];
      await window.__v.scroll(steps, () => {
        for (const row of byTop()) {
          if (seen.has(row)) continue;
          seen.add(row);
          rows.push(row.cloneNode(true));
        }
      });
      made = { shell, rows, start };
      return {
        html: { shell: shell.outerHTML, rows: rows.map((row) => row.outerHTML), start },
        rows: rows.length,
        cells: rows.map((row) => row.querySelectorAll("[role=gridcell]").length),
        nodes: rows.map(nodesOf),
      };
    },
    /** The most elements and texts that a mounted row has. */
    nodesPerRow: () => Math.max(...positioners().map(nodesOf)),
    async loadFloor({ shell, rows, start }) {
      const parse = (html) => {
        const template = document.createElement("template");
        template.innerHTML = html;
        return document.importNode(template.content.firstElementChild, true);
      };
      // The styles come with the grid's module, which the page has loaded.
      made = { shell: parse(shell), rows: rows.map(parse), start };
    },
    async floor(steps, variant) {
      await window.__perf.unmount();
      const clone = variant === "clone";
      const css = document.createElement("style");
      css.textContent =
        {
          top: ".bmesh-row-positioner{transform:none!important}",
          noclip: ".bmesh-row-positioner .bmesh-row-main{overflow:visible}",
          size: ".bmesh-row-positioner{contain:size layout style}",
          nocontain: ".bmesh-row-positioner{contain:none}",
          both: ".bmesh-row-positioner{transform:none!important}.bmesh-row-positioner .bmesh-row-main{overflow:visible}",
          nopane: ".bmesh-row-positioner .bmesh-pane{display:none}",
        }[variant] ?? "";
      document.head.append(css);
      const { shell, rows, start } = made;
      const host = document.getElementById("root");
      const root = shell.cloneNode(true);
      host.replaceChildren(root);
      const el = scroller();
      el.scrollTop = start;
      const live = positioners().sort((a, b) => topOf(a) - topOf(b));
      const next = clone ? rows : rows.map((row) => row.cloneNode(true));
      if (variant === "top" || variant === "both") {
        for (const row of [...live, ...next]) row.style.top = `${topOf(row)}px`;
      }
      let at = 0;
      el.addEventListener(
        "scroll",
        () => {
          const ready = next[at++];
          if (ready === undefined) return;
          const row = clone ? ready.cloneNode(true) : ready;
          live.at(-1).after(row);
          live.push(row);
          live.shift().remove();
        },
        { passive: true },
      );
      await settle(150);
      await window.__v.scroll(steps);
      host.replaceChildren();
      css.remove();
    },
    /** Counts what a frame does. Not timed. */
    async counts(steps, settled) {
      await window.__v.prepare(settled);
      const all = Element.prototype.querySelectorAll;
      const now = {};
      const bump = (name, by = 1) => (now[name] = (now[name] ?? 0) + by);
      const undo = [];
      const wrap = (target, name, label) => {
        const original = target[name];
        target[name] = function (...args) {
          bump(label);
          return original.apply(this, args);
        };
        undo.push(() => (target[name] = original));
      };
      wrap(Document.prototype, "createElement", "createElement");
      wrap(Node.prototype, "cloneNode", "cloneNode");
      wrap(Element.prototype, "setAttribute", "setAttribute");
      wrap(Element.prototype, "removeAttribute", "removeAttribute");
      wrap(Element.prototype, "querySelectorAll", "querySelectorAll");
      wrap(Element.prototype, "querySelector", "querySelector");
      wrap(Element.prototype, "getBoundingClientRect", "forcedRects");
      wrap(window, "getComputedStyle", "getComputedStyle");
      wrap(window, "requestIdleCallback", "requestIdleCallback");
      wrap(window, "setTimeout", "setTimeout");
      wrap(window, "queueMicrotask", "queueMicrotask");
      const reads = (proto, name) => {
        const own = Object.getOwnPropertyDescriptor(proto, name);
        Object.defineProperty(proto, name, {
          ...own,
          get() {
            bump(`read ${name}`);
            return own.get.call(this);
          },
        });
        undo.push(() => Object.defineProperty(proto, name, own));
      };
      for (const name of [
        "scrollTop",
        "scrollLeft",
        "clientHeight",
        "clientWidth",
        "scrollHeight",
      ]) {
        reads(Element.prototype, name);
      }
      for (const name of ["offsetHeight", "offsetWidth"]) reads(HTMLElement.prototype, name);
      const observer = new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === "attributes")
            bump(`attr ${r.attributeName} on ${r.target.className || r.target.tagName}`);
          if (r.type === "characterData") bump("text writes in the document");
          for (const n of r.addedNodes) {
            bump("nodes inserted", 1 + (n.nodeType === 1 ? all.call(n, "*").length : 0));
            if (n.classList?.contains("bmesh-row-positioner")) bump("rows in");
            else bump("inserted into live rows");
          }
          for (const n of r.removedNodes)
            if (n.classList?.contains("bmesh-row-positioner")) bump("rows out");
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const list = [];
      let requests = window.__perf.requests();
      const el = scroller();
      let offset = el.scrollTop;
      await frame();
      for (let i = 0; i < steps; i += 1) {
        offset += 28;
        el.scrollTop = offset;
        await frame();
        await new Promise((r) => {
          const c = new MessageChannel();
          c.port1.onmessage = r;
          c.port2.postMessage(0);
        });
        const asked = window.__perf.requests();
        if (asked !== requests) bump("requests", asked - requests);
        requests = asked;
        list.push({ ...now, mounted: positioners().length });
        for (const key of Object.keys(now)) delete now[key];
      }
      observer.disconnect();
      undo.forEach((f) => f());
      return list;
    },
  };
};

const servers = await Promise.all(builds.map(([, dir]) => serve(dir)));
const browser = await chromium.launch();
const out = {
  date: new Date().toISOString(),
  throttle: THROTTLE,
  steps: STEPS,
  runs: {},
  nodesPerRow: {},
};
/** The floor that a page with this query is compared with. */
const floorOf = (query, run = "floor") => (query ? `${run}?${query}` : run);
try {
  // A page of its own for every run: which core its process gets differs, and stays as it was.
  const open = async (label, index) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => console.error(label, error.message));
    await page.goto(
      `http://127.0.0.1:${servers[index].address().port}/bmesh.html?${builds[index][2] ?? ""}`,
    );
    await page.waitForFunction(() => "__perf" in window);
    await page.evaluate(install);
    const cdp = await context.newCDPSession(page);
    return { label, page, cdp, close: () => context.close() };
  };
  const settled = Number(opt("settle", 600));
  if (argv.includes("--counts")) {
    for (const [i, [label]] of builds.entries()) {
      const { page, close } = await open(label, i);
      out[`counts ${label}`] = await page.evaluate(
        ([n, s]) => window.__v.counts(n, s),
        [STEPS, settled],
      );
      await close();
    }
  }
  const cases = builds.map(([label], index) => ({ label, index, run: "grid" }));
  out.floorRows = {};
  for (const query of new Set(builds.map((build) => build[2] ?? ""))) {
    if (FLOORS.length === 0 || ROUNDS === 0) break;
    const having = builds.filter((build) => (build[2] ?? "") === query);
    const index = builds.indexOf(having.find(([label]) => label === JUDGED) ?? having[0]);
    const { page, close } = await open("floor", index);
    const { html, ...floorRows } = await page.evaluate(
      ([n, s]) => window.__v.makeFloor(n, s),
      [STEPS, settled],
    );
    await close();
    out.floorRows[floorOf(query)] = { from: builds[index][0], ...floorRows };
    cases.push(...FLOORS.map((run) => ({ label: floorOf(query, run), index, run, html })));
  }
  for (let r = TURN; r < TURN + ROUNDS; r += 1) {
    for (const { label, index, run, html } of r % 2 === 1 ? cases : [...cases].reverse()) {
      const { page, cdp, close } = await open(label, index);
      const go = () =>
        run === "grid"
          ? page.evaluate(
              async ([n, select]) => {
                if (select) await window.__perf.interact("toggleRowSelection", 1);
                await window.__v.scroll(n);
              },
              [STEPS, STACKS],
            )
          : page.evaluate(([n, c]) => window.__v.floor(n, c), [STEPS, run]);
      const prepare = () => page.evaluate((s) => window.__v.prepare(s), settled);
      if (run !== "grid") await page.evaluate((copy) => window.__v.loadFloor(copy), html);
      // Once untraced and unthrottled: the code is compiled.
      if (run === "grid") await prepare();
      await go();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
      if (run === "grid") await prepare();
      const events = await trace(cdp, go);
      (out.runs[label] ??= []).push(framesOf(events));
      if (run === "grid") {
        out.nodesPerRow[label] = Math.max(
          out.nodesPerRow[label] ?? 0,
          await page.evaluate(() => window.__v.nodesPerRow()),
        );
      }
      await close();
    }
  }
  if (argv.includes("--profile")) {
    for (const [index, [name]] of builds.entries()) {
      const { label, page, cdp, close } = await open(name, index);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
      const total = new Map();
      for (let i = 0; i < 3; i += 1) {
        await page.evaluate((s) => window.__v.prepare(s), settled);
        await cdp.send("Profiler.start");
        await page.evaluate((n) => window.__v.scroll(n), STEPS);
        const { profile } = await cdp.send("Profiler.stop");
        const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
        const parent = new Map();
        for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
        profile.samples.forEach((id, s) => {
          const dt = profile.timeDeltas[s] / 1000;
          const names = new Set();
          for (let n = id, first = true; n !== undefined; n = parent.get(n), first = false) {
            const { functionName, url, lineNumber } = nodes.get(n).callFrame;
            const name = `${functionName || "(anon)"}${url ? `:${lineNumber + 1}` : ""}`;
            const entry = total.get(name) ?? { self: 0, all: 0 };
            if (first) entry.self += dt;
            if (!names.has(name)) entry.all += dt;
            names.add(name);
            total.set(name, entry);
          }
        });
      }
      const list = [...total].map(([fn, t]) => ({
        fn,
        self: round(t.self / 3 / STEPS),
        all: round(t.all / 3 / STEPS),
      }));
      out[`profile ${label}`] = {
        bySelf: [...list].sort((a, b) => b.self - a.self).slice(0, 45),
        byTotal: [...list].sort((a, b) => b.all - a.all).slice(0, 90),
      };
      await close();
    }
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
}

const summary = {};
for (const [label, runs] of Object.entries(out.runs)) {
  const per = (p, key) =>
    runs.map((frames) =>
      pct(
        frames.map((f) => f[key]),
        p,
      ),
    );
  const kinds = {};
  const all = runs.flat();
  const slow = runs.flatMap((frames) => {
    const limit = pct(
      frames.map((f) => f.cpu),
      95,
    );
    return frames.filter((f) => f.cpu >= limit);
  });
  for (const kind of new Set(all.flatMap((f) => Object.keys(f.kinds)))) {
    const mean = (frames) =>
      round(frames.reduce((t, f) => t + (f.kinds[kind] ?? 0), 0) / frames.length);
    kinds[kind] = {
      p50: round(
        pct(
          all.map((f) => f.kinds[kind] ?? 0),
          50,
        ),
      ),
      mean: mean(all),
      slow: mean(slow),
    };
  }
  const line = (values) => `${round(pct(values, 50))} (best ${round(Math.min(...values))})`;
  summary[label] = {
    frames: all.length,
    cpu: { p50: line(per(50, "cpu")), p95: line(per(95, "cpu")), p99: line(per(99, "cpu")) },
    wall: { p50: line(per(50, "busy")), p95: line(per(95, "busy")), p99: line(per(99, "busy")) },
    // Not rounded: the limit is 0, and one in a thousand frames is not 0.
    forced: all.reduce((t, f) => t + f.forced, 0) / all.length,
    kinds,
    slowSteps: runs.map((frames) =>
      [...frames]
        .sort((a, b) => b.cpu - a.cpu)
        .slice(0, 10)
        .map((f) => `${f.step}:${round(f.cpu)}`)
        .join(" "),
    ),
  };
}
out.summary = summary;

const RENDER = ["style", "layout", "prepaint", "paint", "layerize"];
/** CPU time of a frame over the run's own render median: the median of the runs. */
const overRender = (label, p) => {
  const runs = (out.runs[label] ?? []).map((frames) => {
    const render = pct(
      frames.map((f) => RENDER.reduce((t, kind) => t + (f.kinds[kind] ?? 0), 0)),
      50,
    );
    const cpu = frames.map((f) => f.cpu);
    return pct(cpu, p) / render;
  });
  return pct(runs, 50);
};
if (gateFile && FLOORS.includes("floor") && ROUNDS > 0) {
  const of = (name) => ({
    p50: round(overRender(name, 50)),
    p95: round(overRender(name, 95)),
    p99: round(overRender(name, 99)),
  });
  const cpuMs = (name) =>
    round(
      pct(
        out.runs[name].flat().map((f) => f.cpu),
        50,
      ),
    );
  const measured = {};
  for (const [label, , query] of builds) {
    const floorName = floorOf(query);
    const [grid, floor] = [of(label), of(floorName)];
    measured[label] = {
      build: label,
      date: out.date,
      cpuThrottle: THROTTLE,
      rounds: ROUNDS,
      grid,
      floor,
      overFloor: Object.fromEntries(
        Object.keys(grid).map((key) => [key, round(grid[key] / floor[key])]),
      ),
      cpuMs: cpuMs(label),
      floorCpuMs: cpuMs(floorName),
      forcedLayouts: summary[label].forced,
      nodesPerRow: out.nodesPerRow[label],
    };
    const ratio = Object.entries(measured[label].overFloor).map(
      ([key, value]) => `${key} ${value}`,
    );
    const judged = label === JUDGED ? " (judged)" : "";
    console.log(`over its floor, ${label}${judged}: ${ratio.join("  ")}`);
  }
  const gate = { ...measured[JUDGED], builds: measured };
  await writeFile(gateFile, `${JSON.stringify(gate, null, 2)}\n`);
}
const file = opt("out", "");
if (file) await writeFile(file, JSON.stringify(out));
for (const [label, s] of Object.entries(summary)) {
  console.log(`${label}: ${s.frames} frames, forced ${Math.round(s.forced * s.frames)}`);
  for (const [i, frames] of STACKS ? out.runs[label].entries() : []) {
    for (const { step, readers } of frames) {
      for (const reader of readers) console.log(`  forced, run ${i + 1} step ${step}: ${reader}`);
    }
  }
  for (const key of ["cpu", "wall"]) {
    console.log(
      `  ${key.padEnd(5)}`,
      Object.entries(s[key])
        .map(([p, v]) => `${p} ${v}`)
        .join("  "),
    );
  }
  const kinds = Object.entries(s.kinds).map(([k, v]) => `${k} ${v.p50}/${v.mean}/${v.slow}`);
  console.log("  p50/mean/slowest 5 %:", kinds.join(" | "));
  if (argv.includes("--slow")) for (const run of s.slowSteps) console.log("  slow", run);
}
