/**
 * What it costs to open a page, build against build (docs/benchmarks/items-page.md).
 *
 *   cd apps/examples && OTHER_GRID_ROOT=none bun x vite build --config vite.perf.config.ts --minify false
 *   node perf/browser/mount-trace.mjs --dirs base=<build>,new=<build>,copy=<the first again> \
 *     [--mounts 90] [--throttle 1] [--page items|bare] [--parts <label>] [--out file.json]
 *
 * All builds stand in frames of one page, on one thread, and take turns mount by mount, each round in another
 * order. So a pair of mounts is less than two seconds apart, and what slows the computer slows both: 90 pairs take
 * a minute. items-trace.mjs measures a build ten mounts at a time.
 * Unthrottled by default: `--throttle 4` is what the limits are written for, and much noisier.
 * Counted is the CPU time of the main thread from the first render to the paint of the first rows, by kind of
 * work, and by the clock the time to the commit of the first rows and to their paint, which is what PF-MOUNT limits.
 * `label=<build>?<query>` opens the page with a query. `--parts` takes a CPU profile of one build
 * instead (build with `--sourcemap`), and adds its samples up by the part of the page that they belong to.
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
const MOUNTS = Number(opt("mounts", 90));
const THROTTLE = Number(opt("throttle", 1));
const WARM = Number(opt("warm", 10));
const PARTS = opt("parts", "");
const PAGE = {
  items: { file: "items-prototype.html", api: "__perfItems" },
  bare: { file: "bmesh.html", api: "__perf" },
}[opt("page", "items")];

/** In the page: one mount, from its first render to the paint of its first rows. */
const install = (name) => {
  const settle = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window[name];
  window.__mount = async (step) => {
    const mark = () => step >= 0 && performance.mark(`step:${step}`);
    let shown;
    if (name === "__perfItems") shown = await api.mount(0, mark);
    else {
      mark();
      await api.mount({ scenario: "flat", rows: 100_000 });
    }
    if (step >= 0) performance.mark("step:-1");
    await settle(5);
    await api.unmount();
    await settle(5);
    return shown;
  };
};

const control = argv.includes("--all-cores") ? undefined : affinity();
if (control) {
  const ms = await timeCores(control);
  const fast = ms.flatMap((time, core) => (time <= Math.min(...ms) * 1.2 ? [core] : []));
  await control.set(fast.length < 4 ? [...ms.keys()] : fast);
  control.close();
}
const server = await serve(".", (path) => {
  const [, index, rest] = /^\/(\d+)\/(.*)$/.exec(path) ?? [];
  return index === undefined ? undefined : join(resolve(builds[index][1]), rest);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const { framesOf, trace } = createTracer({ throttle: THROTTLE });
const out = { date: new Date().toISOString(), throttle: THROTTLE, mounts: MOUNTS, runs: {} };
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const frames = builds
    .map(
      ([, , query], i) =>
        `<iframe src="${origin}/${i}/${PAGE.file}?${query ?? ""}#${i}" style="position:absolute;inset:0;border:0;width:100vw;height:100vh"></iframe>`,
    )
    .join("");
  await page.route(`${origin}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0">${frames}`,
    }),
  );
  await page.goto(`${origin}/`);
  const at = [];
  for (const i of builds.keys()) {
    let frame;
    while (!(frame = page.frames().find((f) => f.url().endsWith(`#${i}`))))
      await page.waitForTimeout(20);
    await frame.waitForFunction((name) => name in window, PAGE.api);
    await frame.evaluate(install, PAGE.api);
    at.push(frame);
  }
  /** The frame on top is the one that is seen; the others are empty. */
  const mount = async (i, step) => {
    await page.evaluate((top) => {
      document.querySelectorAll("iframe").forEach((el, n) => {
        el.style.zIndex = n === top ? "1" : "0";
      });
    }, i);
    return at[i].evaluate((s) => window.__mount(s), step);
  };
  for (let w = 0; w < WARM; w += 1) for (const i of builds.keys()) await mount(i, -1);
  const cdp = await context.newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  if (PARTS) {
    const { partsOf } = await import("./mount-parts.mjs");
    const i = builds.findIndex(([label]) => label === PARTS);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
    for (let m = 0; m < MOUNTS; m += 1) await mount(i, m);
    const { profile } = await cdp.send("Profiler.stop");
    out.parts = partsOf(profile, MOUNTS, resolve(builds[i][1]));
    console.log(
      `script of ${PARTS}, ms at ${THROTTLE}x per mount, ${MOUNTS} mounts; the profiler costs time itself`,
    );
    for (const [name, ms] of [...out.parts, ["Sum", out.parts.reduce((t, [, v]) => t + v, 0)]]) {
      console.log(`  ${ms.toFixed(1).padStart(6)}  ${name}`);
    }
  } else {
    const clock = [];
    const events = await trace(cdp, async () => {
      for (let r = 0; r < MOUNTS; r += 1) {
        const order = [...builds.keys()].map((_, i, all) => all[(i + r) % all.length]);
        if (r % 2 === 1) order.reverse();
        for (const i of order) clock[r * builds.length + i] = await mount(i, r * builds.length + i);
      }
    });
    for (const [label] of builds) out.runs[label] = [];
    for (const frame of framesOf(events, true)) {
      if (frame.step < 0) continue;
      const [label] = builds[frame.step % builds.length];
      const { commitMs, paintMs } = clock[frame.step] ?? {};
      const { cpu, forced, kinds } = frame;
      out.runs[label][Math.floor(frame.step / builds.length)] = {
        cpu,
        ...kinds,
        forced,
        commitMs,
        paintMs,
      };
    }
  }
} finally {
  await browser.close();
  server.close();
}

/** How far the median of the pairs could be off, from drawing them again: one standard error. */
const errorOf = (values) => {
  let seed = 1;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const medians = Array.from({ length: 400 }, () =>
    pct(
      values.map(() => values[Math.floor(next() * values.length)]),
      50,
    ),
  );
  const mean = medians.reduce((t, v) => t + v, 0) / medians.length;
  return Math.sqrt(medians.reduce((t, v) => t + (v - mean) ** 2, 0) / medians.length);
};

if (!PARTS) {
  const KEYS = ["cpu", "script", "style", "layout", "paint", "commitMs", "paintMs"];
  const line = (label, values) =>
    console.log(`  ${label.padEnd(16)}${values.map((v) => String(v).padStart(14)).join("")}`);
  const of = (label, key) => out.runs[label].map((run) => run[key] ?? 0);
  const [first] = Object.keys(out.runs);
  // Other programs only ever make a mount slower: the quiet quarter says most about the page.
  for (const [name, p] of [
    ["quiet quarter (p25)", 25],
    ["median", 50],
  ]) {
    console.log(`\nms at ${THROTTLE}x per mount, ${name} of ${MOUNTS}`);
    line("", [...KEYS, "forced"]);
    for (const label of Object.keys(out.runs)) {
      line(
        label,
        [...KEYS, "forced"].map((key) => round(pct(of(label, key), p)).toFixed(1)),
      );
    }
  }
  console.log(`\nless ${first}, pair by pair: median ± its standard error`);
  for (const label of Object.keys(out.runs)) {
    if (label === first) continue;
    line(
      label,
      KEYS.map((key) => {
        const before = of(first, key);
        const less = of(label, key).map((value, r) => value - before[r]);
        return `${pct(less, 50).toFixed(1)} ±${errorOf(less).toFixed(1)}`;
      }),
    );
  }
}
const file = opt("out", "");
if (file) await writeFile(file, JSON.stringify(out));
