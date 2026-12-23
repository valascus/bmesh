/**
 * Where the time of the reference page "Items" goes, next to a floor (docs/benchmarks/items-page.md).
 *
 *   cd apps/examples && OTHER_GRID_ROOT=none bun x vite build --config vite.perf.config.ts --minify false
 *   node perf/browser/items-trace.mjs --dirs new=apps/examples/dist-perf[,base=<other build>] \
 *     [--do down,sideways,tick,all,mount] [--rounds 5] [--turn 1] [--width 1440] [--no-floor | --only-floor] [--profile down] [--out file.json]
 *
 * Counts as scroll-trace.mjs does: CPU ms of the main thread per frame, by kind of work. A tick, a select-all
 * and a mount take more than one frame, and are counted from the act to the paint that shows it.
 * A round is one page, that has the builds in a frame one after the other, there and back again: two pages differ
 * by up to a third on a computer in use, two frames on one thread do not. The last table has the differences to
 * the first build, paired by round: name a build twice to see the noise.
 *
 * `with=<build>?<query>` opens the page with a query; every query has a floor of its own.
 * Only the fast cores take part (`--cores 0+1+2`: these; `--all-cores`).
 * The floor of a scroll is a copy of the whole page (elements, attributes, styles) without its scripts. Down,
 * each frame puts in a row that was made before and takes the oldest out; sideways it only scrolls.
 */
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { affinity, timeCores } from "../quiet/cores.mjs";
import { createTracer, pct, round, serve } from "./frames.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at < 0 ? fallback : (argv[at + 1] ?? "");
};
const builds = opt("dirs", "new=apps/examples/dist-perf")
  .split(",")
  .map((pair) => pair.split(/=(.*)/s).slice(0, 2))
  .map(([label, dir]) => [label, ...dir.split("?")]);
const ACTS = opt("do", "down,sideways,tick,all,mount").split(",");
const TURN = Number(opt("turn", 1));
const ROUNDS = Number(opt("rounds", 5));
const THROTTLE = Number(opt("throttle", 4));
/** At 1920 px all columns of the page fit, and nothing scrolls sideways. */
const WIDTH = Number(opt("width", 1440));
const FRAMES = { down: 60, sideways: 56, tick: 8, all: 8, mount: 10 };
const hasFloor = !argv.includes("--no-floor");
/** For what a rule of CSS costs the browser, with `?css=` pages. */
const onlyFloor = argv.includes("--only-floor");
const { framesOf, trace } = createTracer({ throttle: THROTTLE });

/** In the page. */
const install = () => {
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const settle = (ms) => new Promise((r) => setTimeout(r, ms));
  const painted = () => frame().then(() => settle(0));
  const pane = () => document.querySelector("[data-pane]");
  const scroller = () => pane().querySelector(".bmesh-viewport");
  const rows = () =>
    [...scroller().querySelectorAll(".bmesh-row-positioner")].sort(
      (a, b) => parseFloat(a.style.top) - parseFloat(b.style.top),
    );
  /** Until no element came in for a while: the columns and the rows outside the window are filled later. */
  const atRest = async () => {
    let came = true;
    const observer = new MutationObserver((records) => {
      came ||= records.some((r) => r.addedNodes.length > 0);
    });
    observer.observe(document.body, { subtree: true, childList: true });
    while (came) {
      came = false;
      await settle(300);
      await frame();
      await new Promise((r) => requestIdleCallback(r));
      await settle(50);
    }
    observer.disconnect();
  };
  /** Marks what `run` does from here to its end as one step; what follows is marked as rest. */
  const step = async (i, run) => {
    performance.mark(`step:${i}`);
    await run();
    performance.mark("step:-1");
  };
  const target = {
    tick: () => pane().querySelectorAll('.bmesh-row [role="gridcell"]')[0],
    all: () => pane().querySelector('[role="columnheader"]'),
  };
  /** The row of each frame of a run down, as it came in. */
  let coming = [];
  window.__items = {
    async prepare(act) {
      await window.__perfItems.mount(0);
      await atRest();
      // Without its height the page draws nothing, and looks fast.
      if (scroller().clientHeight < 200) throw new Error("the list has no height");
      if (act === "down") {
        // From the middle of a page, as a user who has scrolled already.
        scroller().scrollTop = 200 * 36;
        await atRest();
      }
    },
    async run(act, steps, onStep) {
      if (act === "mount") {
        for (let i = 0; i < steps; i += 1) {
          await window.__perfItems.unmount();
          await settle(50);
          // From the first render to the paint of the first rows.
          await window.__perfItems.mount(0, () => performance.mark(`step:${i}`));
          performance.mark("step:-1");
        }
        return;
      }
      if (act === "tick" || act === "all") {
        for (let i = 0; i < steps; i += 1) {
          await settle(50);
          await step(i, async () => {
            target[act]().click();
            await painted();
            await painted();
          });
        }
        return;
      }
      const el = scroller();
      const widest = el.scrollWidth - el.clientWidth;
      let top = el.scrollTop;
      let left = 0;
      let by = 12;
      await frame();
      for (let i = 0; i < steps; i += 1) {
        if (act === "sideways" && (left + by > widest || left + by < 0)) by = -by;
        performance.mark(`step:${i}`);
        if (act === "down") el.scrollTop = top += 36;
        else el.scrollLeft = left += by;
        performance.mark("wrote");
        await frame();
        onStep?.();
      }
      await frame();
      await frame();
    },
    async copy(act, steps) {
      await window.__items.prepare(act);
      const start = scroller().scrollTop;
      const html = document.getElementById("root").innerHTML;
      const seen = new Set(rows());
      const next = [];
      if (act === "down") {
        await window.__items.run(act, steps, () => {
          for (const row of rows()) {
            if (seen.has(row)) continue;
            seen.add(row);
            next.push(row.outerHTML);
          }
        });
      }
      return { html, start, next };
    },
    async loadCopy({ html, start, next }) {
      await window.__perfItems.unmount();
      const parse = (text) => {
        const template = document.createElement("template");
        template.innerHTML = text;
        return document.importNode(template.content, true);
      };
      document.getElementById("root").replaceChildren(parse(html));
      coming = next.map((text) => parse(text).firstElementChild);
      const live = rows();
      const el = scroller();
      el.scrollTop = start;
      await atRest();
      let at = 0;
      el.addEventListener("scroll", () => {
        const row = coming[at++];
        if (row === undefined) return;
        live.at(-1).after(row);
        live.push(row);
        live.shift().remove();
      });
    },
  };
};

// Fast and slow cores in one processor differ by half, and a page stays where it was put: only the fast ones.
const control = argv.includes("--all-cores") ? undefined : affinity();
if (control) {
  const given = opt("cores", "");
  const ms = given ? [] : await timeCores(control);
  const fast = ms.flatMap((time, core) => (time <= Math.min(...ms) * 1.2 ? [core] : []));
  // Too few of a kind: the browser needs more than the page does.
  const cores = given ? given.split("+").map(Number) : fast.length < 4 ? [...ms.keys()] : fast;
  await control.set(cores);
  control.close();
  console.log(
    `cores: ${cores.join("+")}${given ? "" : ` (${ms.map(Math.round).join(" ")} ms each)`}`,
  );
}

const server = await serve(".", (path) => {
  // One origin for all builds, and so one process and one main thread.
  const [, index, rest] = /^\/(\d+)\/(.*)$/.exec(path) ?? [];
  return index === undefined ? undefined : join(resolve(builds[index][1]), rest);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
let shown = 0;
/** An empty page; `show` puts the page of a build into a frame of it, in the place of the one before. */
const open = async () => {
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 900 } });
  const page = await context.newPage();
  await page.route(`${origin}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><body style="margin:0"><iframe style="border:0;display:block;width:100vw;height:100vh">',
    }),
  );
  await page.goto(`${origin}/`);
  const cdp = await context.newCDPSession(page);
  const show = async (index) => {
    // Another address each time: else the frame of before would answer to it.
    const url = `${origin}/${index}/items-prototype.html?${builds[index][2] ?? ""}#${(shown += 1)}`;
    await page.evaluate((src) => {
      const old = document.querySelector("iframe");
      const next = old.cloneNode();
      next.src = src;
      old.replaceWith(next);
    }, url);
    let frame;
    while (!(frame = page.frames().find((f) => f.url() === url))) await page.waitForTimeout(20);
    await frame.waitForFunction(() => "__perfItems" in window);
    await frame.evaluate(install);
    return frame;
  };
  return { show, cdp, close: () => context.close() };
};
const throttle = (cdp, rate) => cdp.send("Emulation.setCPUThrottlingRate", { rate });

/** act -> label -> one list of frames per round. */
const out = { date: new Date().toISOString(), throttle: THROTTLE, runs: {} };
try {
  if (argv.includes("--profile")) {
    const act = opt("profile", "down");
    for (const [index, [label]] of builds.entries()) {
      const { show, cdp, close } = await open();
      const page = await show(index);
      await page.evaluate((a) => window.__items.prepare(a), act);
      await page.evaluate(([a, n]) => window.__items.run(a, n), [act, FRAMES[act]]);
      await throttle(cdp, THROTTLE);
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await page.evaluate((a) => window.__items.prepare(a), act);
      await cdp.send("Profiler.start");
      await page.evaluate(([a, n]) => window.__items.run(a, n), [act, FRAMES[act]]);
      const { profile } = await cdp.send("Profiler.stop");
      await close();
      const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
      const parent = new Map();
      for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
      const total = new Map();
      profile.samples.forEach((id, s) => {
        const names = new Set();
        for (let n = id, isFirst = true; n !== undefined; n = parent.get(n), isFirst = false) {
          const { functionName, url, lineNumber } = nodes.get(n).callFrame;
          const file = url.split("/").at(-1).split("-")[0];
          const name = `${functionName || "(anon)"}${url ? ` ${file}:${lineNumber + 1}` : ""}`;
          const entry = total.get(name) ?? { self: 0, all: 0 };
          if (isFirst) entry.self += profile.timeDeltas[s] / 1000;
          if (!names.has(name)) entry.all += profile.timeDeltas[s] / 1000;
          names.add(name);
          total.set(name, entry);
        }
      });
      for (const key of ["self", "all"]) {
        console.log(`\n${label}, ${act}: ms per step, by ${key}`);
        for (const [name, t] of [...total].sort((a, b) => b[1][key] - a[1][key]).slice(0, 70)) {
          console.log(`  ${(t[key] / FRAMES[act]).toFixed(2).padStart(6)}  ${name}`);
        }
      }
    }
  }
  for (const act of ACTS) {
    const isScroll = act === "down" || act === "sideways";
    const cases = builds.map(([label], index) => ({ label, index }));
    for (const query of isScroll && hasFloor && ROUNDS > 0
      ? new Set(builds.map((b) => b[2]))
      : []) {
      const index = builds.findIndex((build) => build[2] === query);
      const { show, close } = await open();
      const page = await show(index);
      const copy = await page.evaluate(([a, n]) => window.__items.copy(a, n), [act, FRAMES[act]]);
      await close();
      cases.push({ label: query ? `floor?${query}` : "floor", index, copy });
    }
    if (onlyFloor && isScroll) cases.splice(0, builds.length);
    const runs = (out.runs[act] = Object.fromEntries(cases.map(({ label }) => [label, []])));
    for (let r = TURN; r < TURN + ROUNDS; r += 1) {
      const { show, cdp, close } = await open();
      // There and back again on one thread: what gets slower or faster in the meantime does so for all.
      const order = cases.map((_, i) => cases[(i + r) % cases.length]);
      for (const { label, index, copy } of [...order, ...order.toReversed()]) {
        const page = await show(index);
        const run = () => page.evaluate(([a, n]) => window.__items.run(a, n), [act, FRAMES[act]]);
        if (copy) await page.evaluate((c) => window.__items.loadCopy(c), copy);
        else {
          // Once without a trace: the code is compiled.
          await page.evaluate((a) => window.__items.prepare(a), act);
          await page.evaluate(([a, n]) => window.__items.run(a, n), [act, FRAMES[act] >> 1]);
          await page.evaluate((a) => window.__items.prepare(a), act);
        }
        await cdp.send("HeapProfiler.collectGarbage");
        await throttle(cdp, THROTTLE);
        const events = await trace(cdp, run);
        await throttle(cdp, 1);
        const frames = framesOf(events, !isScroll).filter(({ step }) => step >= 0);
        (runs[label][r - TURN] ??= []).push(...frames);
      }
      await close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

const KINDS = ["script", "style", "layout", "prepaint", "paint", "layerize", "gc"];
const of = (frames, key) => frames.map((f) => (KINDS.includes(key) ? (f.kinds[key] ?? 0) : f[key]));
const mean = (values) => values.reduce((t, v) => t + v, 0) / values.length;
const median = (values) => pct(values, 50);
/** What is compared, per round. */
const FIGURES = {
  p50: (frames) => pct(of(frames, "cpu"), 50),
  p95: (frames) => pct(of(frames, "cpu"), 95),
  ...Object.fromEntries(KINDS.map((kind) => [kind, (frames) => mean(of(frames, kind))])),
};
const line = (label, values) =>
  console.log(`  ${label.padEnd(16)}${values.map((v) => String(v).padStart(11)).join("")}`);
for (const [act, runs] of Object.entries(out.runs)) {
  const [first] = Object.keys(runs);
  if (first === undefined) continue;
  console.log(
    `\n${act}: CPU ms at ${THROTTLE}x per ${/tick|all|mount/.test(act) ? "act" : "frame"}; p50, p95, then means by kind. Median of ${ROUNDS} rounds`,
  );
  line("", [...Object.keys(FIGURES), "forced", "over 50"]);
  for (const [label, rounds] of Object.entries(runs)) {
    line(label, [
      ...Object.values(FIGURES).map((figure) => round(median(rounds.map(figure)))),
      round(mean(rounds.flat().map((f) => f.forced))),
      rounds.flat().filter((f) => f.cpu > 50).length,
    ]);
  }
  console.log(`  less ${first}, paired: median (rounds that are lower)`);
  for (const [label, rounds] of Object.entries(runs)) {
    if (label === first) continue;
    line(
      label,
      Object.values(FIGURES).map((figure) => {
        const less = rounds.map((frames, r) => figure(frames) - figure(runs[first][r]));
        return `${round(median(less))} (${less.filter((d) => d < 0).length})`;
      }),
    );
  }
}
const file = opt("out", "");
if (file) await writeFile(file, JSON.stringify(out));
