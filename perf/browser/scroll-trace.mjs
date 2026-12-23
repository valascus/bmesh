/**
 * Where a vertical scroll frame goes, next to a floor (PF-SCROLL evidence, docs/benchmarks/v-scroll-trace.md).
 *
 *   cd apps/examples && OTHER_GRID_ROOT=none bun x vite build --config vite.perf.config.ts --minify false
 *   node perf/browser/scroll-trace.mjs --dirs new=apps/examples/dist-perf[,base=<other build>] \
 *     [--rounds 5] [--profile] [--counts] [--out file.json] [--gate file.json]
 *
 * `--gate` writes what PF-SCROLL is judged by (council v2-budgets r7, X4): all CPU time of a frame over
 * the run's own median of style, layout, pre-paint, paint and layerize, as a multiple of the same of the
 * floor. A normal production build will do for it; `--minify false` is for `--profile`.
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
  .map((pair) => pair.split(/=(.*)/s).slice(0, 2));
const ROUNDS = Number(opt("rounds", 5));
const STEPS = Number(opt("steps", 120));
const THROTTLE = Number(opt("throttle", 4));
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
    if ((kind === "style" || kind === "layout") && parent?.kind === "script" && frame) {
      frame.forced += 1;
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
      "devtools.timeline,disabled-by-default-devtools.timeline.frame,toplevel,v8,blink.user_timing,disabled-by-default-v8.gc",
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
  let made;
  window.__v = {
    async prepare(settled) {
      await window.__perf.mount({ rows: 100000 });
      await window.__perf.scrollTo("y", 200 * 28);
      if (settled) await settle(settled);
    },
    async scroll(steps, onStep) {
      const el = scroller();
      let offset = el.scrollTop;
      await frame();
      for (let i = 0; i < steps; i += 1) {
        performance.mark(`step:${i}`);
        offset += 28;
        el.scrollTop = offset;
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
      const topOf = (row) => Number(/translateY\((.*?)px\)/.exec(row.style.transform)[1]);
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
      made = { shell, rows, start, topOf };
      return {
        html: { shell: shell.outerHTML, rows: rows.map((row) => row.outerHTML), start },
        rows: rows.length,
        cells: rows.map((row) => row.querySelectorAll("[role=gridcell]").length),
        // Elements and texts.
        nodes: rows.map((row) => {
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_ALL);
          let count = 1;
          while (walker.nextNode()) count += 1;
          return count;
        }),
      };
    },
    async loadFloor({ shell, rows, start }) {
      const topOf = (row) => Number(/translateY\((.*?)px\)/.exec(row.style.transform)[1]);
      const parse = (html) => {
        const template = document.createElement("template");
        template.innerHTML = html;
        return document.importNode(template.content.firstElementChild, true);
      };
      // The styles come with the grid's module, which the page has loaded.
      made = { shell: parse(shell), rows: rows.map(parse), start, topOf };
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
      const { shell, rows, start, topOf } = made;
      const host = document.getElementById("root");
      const root = shell.cloneNode(true);
      host.replaceChildren(root);
      const el = scroller();
      el.scrollTop = start;
      const live = positioners().sort((a, b) => topOf(a) - topOf(b));
      const next = clone ? rows : rows.map((row) => row.cloneNode(true));
      if (variant === "top" || variant === "both") {
        for (const row of [...live, ...next]) row.style.insetBlockStart = `${topOf(row)}px`;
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
const out = { date: new Date().toISOString(), throttle: THROTTLE, steps: STEPS, runs: {} };
try {
  // A page of its own for every run: which core its process gets differs, and stays as it was.
  const open = async (label, index) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => console.error(label, error.message));
    await page.goto(`http://127.0.0.1:${servers[index].address().port}/bmesh.html`);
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
  let floorHtml;
  if (FLOORS.length > 0 && ROUNDS > 0) {
    const { page, close } = await open("floor", 0);
    const { html, ...floorRows } = await page.evaluate(
      ([n, s]) => window.__v.makeFloor(n, s),
      [STEPS, settled],
    );
    floorHtml = html;
    out.floorRows = floorRows;
    await close();
  }
  const cases = [
    ...builds.map(([label], index) => ({ label, index, run: "grid" })),
    ...FLOORS.map((run) => ({ label: run, index: 0, run })),
  ];
  for (let r = 0; r < ROUNDS; r += 1) {
    for (const { label, index, run } of r % 2 === 0 ? cases : [...cases].reverse()) {
      const { page, cdp, close } = await open(label, index);
      const go = () =>
        run === "grid"
          ? page.evaluate((n) => window.__v.scroll(n), STEPS)
          : page.evaluate(([n, c]) => window.__v.floor(n, c), [STEPS, run]);
      const prepare = () => page.evaluate((s) => window.__v.prepare(s), settled);
      if (run !== "grid") await page.evaluate((html) => window.__v.loadFloor(html), floorHtml);
      // Once untraced and unthrottled: the code is compiled.
      if (run === "grid") await prepare();
      await go();
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
      if (run === "grid") await prepare();
      const events = await trace(cdp, go);
      (out.runs[label] ??= []).push(framesOf(events));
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
    forced: round(all.reduce((t, f) => t + f.forced, 0) / all.length),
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
const gateFile = opt("gate", "");
if (gateFile && FLOORS.includes("floor")) {
  const [label] = builds[0];
  const of = (name) => ({
    p50: round(overRender(name, 50)),
    p95: round(overRender(name, 95)),
    p99: round(overRender(name, 99)),
  });
  const [grid, floor] = [of(label), of("floor")];
  // The gate file is about the first build of --dirs. The others are compared here, each by its name.
  for (const [name] of builds) {
    const own = of(name);
    const ratio = Object.keys(own).map((key) => `${key} ${round(own[key] / floor[key])}`);
    console.log(`over the floor, ${name}${name === label ? " (gate)" : ""}: ${ratio.join("  ")}`);
  }
  const gate = {
    build: label,
    date: out.date,
    cpuThrottle: THROTTLE,
    rounds: ROUNDS,
    grid,
    floor,
    overFloor: Object.fromEntries(
      Object.keys(grid).map((key) => [key, round(grid[key] / floor[key])]),
    ),
    floorCpuMs: round(
      pct(
        out.runs.floor.flat().map((f) => f.cpu),
        50,
      ),
    ),
    forcedLayouts: summary[label].forced,
    nodesPerRow: Math.max(...out.floorRows.nodes),
  };
  await writeFile(gateFile, `${JSON.stringify(gate, null, 2)}\n`);
  console.log("gate", JSON.stringify(gate));
}
const file = opt("out", "");
if (file) await writeFile(file, JSON.stringify(out));
for (const [label, s] of Object.entries(summary)) {
  console.log(`${label}: ${s.frames} frames, forced ${s.forced}`);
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
