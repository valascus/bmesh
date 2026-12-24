/**
 * What a key in a field of a new item and a paste of 500 rows cost, build against build.
 *
 *   cd apps/examples && bun x vite build --config vite.perf.config.ts --minify false
 *   node perf/browser/editing-trace.mjs --dirs base=<build>,new=<build>,copy=<the first again> \
 *     [--keys 200] [--items 3] [--pastes 9] [--throttle 4] [--profile <label>]
 *
 * Each build has a page of its own in one browser, and they take turns, ten keys or one paste at a time, each round
 * in another order: what slows the computer slows them all. Script, style and layout come from
 * `Performance.getMetrics`, less the same turn without a key; the first and third quartiles stand in brackets.
 * `task` is all work of the main thread, and more than the other three: `script` leaves out what runs in a
 * microtask, and there React draws a paste. `--items` is how many new items there are while the keys are typed.
 * `--profile` takes a CPU profile of one build instead and lists the functions by their own time and by the time
 * of all that they call.
 */
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { serve } from "./frames.mjs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at < 0 ? fallback : (argv[at + 1] ?? "");
};
const builds = opt("dirs", "new=apps/examples/dist-perf")
  .split(",")
  .map((pair) => pair.split("="));
const KEYS = Number(opt("keys", 200));
const ITEMS = Number(opt("items", 3));
const PASTES = Number(opt("pastes", 9));
const THROTTLE = Number(opt("throttle", 4));
const PROFILE = opt("profile", "");
const REST_MS = 400;

const server = await serve(".", (path) => {
  const [, index, rest] = /^\/(\d+)\/(.*)$/.exec(path) ?? [];
  return index === undefined ? undefined : join(resolve(builds[index][1]), rest);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

const countCommits = () => {
  window.commits = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: () => void (window.commits += 1),
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
  };
};
const NAMES = {
  script: "ScriptDuration",
  style: "RecalcStyleDuration",
  layout: "LayoutDuration",
  task: "TaskDuration",
};
const read = async ({ cdp, page }) => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const of = (name) => metrics.find((metric) => metric.name === name).value * 1_000;
  return {
    ...Object.fromEntries(Object.entries(NAMES).map(([key, name]) => [key, of(name)])),
    commits: await page.evaluate(() => window.commits),
  };
};
const less = (a, b) => Object.fromEntries(Object.keys(a).map((key) => [key, a[key] - b[key]]));
const mount = async ({ page }, drafts) => {
  await page.bringToFront();
  await page.evaluate(async (count) => {
    await window.__perfEditing.mount("drafts");
    for (let i = 0; i < count; i += 1) await window.__perfEditing.addDraft();
  }, drafts);
  await page.waitForTimeout(REST_MS);
};
const paint = ({ page }) => page.evaluate(() => window.__perfEditing.nextPaint());
const pressKey = async (host, i) => {
  if (i !== undefined) await host.page.keyboard.press("abcdefghij"[i % 10]);
  await paint(host);
};
/** One key is too short to tell two builds apart on a busy computer. */
const TURN = 10;
const pressTurn = async (host, isIdle) => {
  for (let i = 0; i < TURN; i += 1) await pressKey(host, isIdle ? undefined : i);
};
const each = (sums) =>
  Object.fromEntries(Object.entries(sums).map(([key, ms]) => [key, ms / TURN]));
const paste = ({ page }, rows = 500) =>
  page.evaluate((count) => window.__perfEditing.paste(count), rows);
const mountForKeys = async (host) => {
  await mount(host, 1);
  await paste(host, ITEMS);
  await host.page.waitForTimeout(REST_MS);
};

const quantile = (values, q) =>
  values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) * q)];
const show = (values) =>
  `${quantile(values, 0.5).toFixed(2)} [${quantile(values, 0.25).toFixed(2)}, ${quantile(values, 0.75).toFixed(2)}]`;
const table = (runs) => {
  for (const [label, samples] of Object.entries(runs)) {
    const parts = Object.keys(samples[0]).map(
      (key) => `${key} ${show(samples.map((s) => s[key]))}`,
    );
    console.log(`  ${label.padEnd(8)} ${parts.join("  ")}`);
  }
};
const inTurns = (hosts, round) => hosts.map((_, i) => hosts[(i + round) % hosts.length]);

/** Self and total time by function, of the profile of one build. */
const listProfile = ({ nodes, samples, timeDeltas }, per) => {
  const byId = new Map(nodes.map((node) => [node.id, { ...node, self: 0 }]));
  samples.forEach((id, i) => void (byId.get(id).self += timeDeltas[i] / 1_000));
  const [self, total] = [new Map(), new Map()];
  const add = (map, key, ms) => map.set(key, (map.get(key) ?? 0) + ms);
  const walk = (node, above) => {
    const { functionName, lineNumber } = node.callFrame;
    const key = `${functionName || "(anonymous)"}:${lineNumber + 1}`;
    const isNew = !above.has(key);
    const inside = isNew ? new Set(above).add(key) : above;
    let ms = node.self;
    for (const id of node.children ?? []) ms += walk(byId.get(id), inside);
    add(self, key, node.self);
    if (isNew) add(total, key, ms);
    return ms;
  };
  walk(byId.get(nodes[0].id), new Set());
  for (const [name, map] of Object.entries({ self, total })) {
    console.log(`${name}, ms:`);
    const top = [...map].toSorted((a, b) => b[1] - a[1]).slice(0, Number(opt("top", 45)));
    for (const [key, ms] of top) console.log(`  ${(ms / per).toFixed(3).padStart(8)}  ${key}`);
  }
};

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const hosts = [];
  for (const [index, [label]] of builds.entries()) {
    if (PROFILE !== "" && label !== PROFILE) continue;
    const page = await context.newPage();
    await page.addInitScript(countCommits);
    await page.goto(`${origin}/${index}/editing.html`);
    await page.waitForFunction(() => "__perfEditing" in window);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
    hosts.push({ label, page, cdp });
  }
  const collect = () => Object.fromEntries(hosts.map(({ label }) => [label, []]));

  if (PROFILE !== "") {
    const [host] = hosts;
    await host.cdp.send("Profiler.enable");
    await host.cdp.send("Profiler.setSamplingInterval", { interval: 100 });
    if (KEYS > 0) {
      await mountForKeys(host);
      for (let i = 0; i < 10; i += 1) await pressKey(host, i);
      await host.cdp.send("Profiler.start");
      for (let i = 0; i < KEYS; i += 1) await pressKey(host, i);
      const { profile } = await host.cdp.send("Profiler.stop");
      console.log(`a key, of ${KEYS}`);
      listProfile(profile, KEYS);
    }
    for (let i = 0; i < PASTES; i += 1) {
      await mount(host, 1);
      if (i === PASTES - 1) await host.cdp.send("Profiler.start");
      await paste(host);
      await host.page.waitForTimeout(REST_MS);
    }
    if (PASTES > 0) {
      const { profile } = await host.cdp.send("Profiler.stop");
      console.log("the last paste");
      listProfile(profile, 1);
    }
  } else {
    if (KEYS > 0) {
      const runs = collect();
      for (const host of hosts) await mountForKeys(host);
      for (let i = -2; i < KEYS / TURN; i += 1) {
        for (const host of inTurns(hosts, i + 2)) {
          await host.page.bringToFront();
          await paint(host);
          const from = await read(host);
          await pressTurn(host, false);
          const between = await read(host);
          await pressTurn(host, true);
          const idle = less(await read(host), between);
          if (i >= 0) runs[host.label].push(each(less(less(between, from), idle)));
        }
      }
      console.log(`a key in a field of a new item, ${KEYS} each, ${THROTTLE}x throttle, ms`);
      table(runs);
    }
    if (PASTES > 0) {
      const runs = collect();
      for (let i = -1; i < PASTES; i += 1) {
        for (const host of inTurns(hosts, i + 1)) {
          await mount(host, 1);
          const from = await read(host);
          const { handledMs, paintMs } = await paste(host);
          const toPaint = (await read(host)).commits - from.commits;
          await host.page.waitForTimeout(REST_MS);
          const all = less(await read(host), from);
          if (i >= 0) runs[host.label].push({ ...all, toPaint, handledMs, paintMs });
        }
      }
      console.log(`a paste of 500 rows by 10 columns, ${PASTES} each, ${THROTTLE}x throttle, ms`);
      table(runs);
    }
  }
} finally {
  await browser.close();
  server.close();
}
