/**
 * PF-TYPE and PF-PASTE (master plan §10.2) on the production build, Chromium, 4x CPU throttle:
 *  - one key into the editor of a cell, and into the field of a draft: script of the page per key, less
 *    the same turn without a key, and React commits per key (median of 40);
 *  - 500 rows x 10 columns pasted into one new draft: script of the page and React commits from the event
 *    until the page is at rest, less the same wait without a paste (median of 5 fresh pages).
 * Written to perf/results/browser-editing.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type CDPSession, type Page } from "@playwright/test";
import type { PerfEditingApi } from "../../apps/examples/perf/editing-host";
import { median } from "./cdp";

const THROTTLE = Number(process.env.PERF_CPU_THROTTLE ?? 4);
const RESULTS_DIR = resolve(process.cwd(), process.env.PERF_RESULTS_DIR ?? "perf/results");
const KEYS = 40;
const PASTES = 5;
const [ROWS, COLUMNS] = [500, 10];
/** After a paste, and in the wait that it is compared with. */
const REST_MS = 600;

type PerfWindow = { __perfEditing: PerfEditingApi; commits: number };

/** React calls this hook on every commit, in the production build too. */
const countCommits = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => void (w.commits = (w.commits as number) + 1),
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
  });
const commitsOf = (page: Page) => page.evaluate(() => (window as unknown as PerfWindow).commits);
const paint = (page: Page) =>
  page.evaluate(() => (window as unknown as PerfWindow).__perfEditing.nextPaint());
const mount = (page: Page, kind: "cells" | "drafts") =>
  page.evaluate((k) => (window as unknown as PerfWindow).__perfEditing.mount(k), kind);
const addDraft = (page: Page) =>
  page.evaluate(() => (window as unknown as PerfWindow).__perfEditing.addDraft());

/** Script time of the page so far (ms), layout and style left out. */
const scriptTime = async (cdp: CDPSession): Promise<number> => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return (metrics.find(({ name }) => name === "ScriptDuration")?.value ?? Number.NaN) * 1_000;
};

const round = (value: number): number => Math.round(value * 100) / 100;

/** Types into the field that has the focus, one key at a time, each up to its paint. */
const typeKeys = async (page: Page, cdp: CDPSession) => {
  const samples: Record<"key" | "none", number[]> = { key: [], none: [] };
  const commits: number[] = [];
  await page.waitForTimeout(REST_MS); // the page fills what is near its window
  for (let i = -5; i < KEYS; i += 1) {
    for (const turn of ["key", "none"] as const) {
      const [script, before] = [await scriptTime(cdp), await commitsOf(page)];
      if (turn === "key") await page.keyboard.press("abcdefghij"[(i + 10) % 10]!);
      await paint(page);
      if (i < 0) continue; // warm-up
      samples[turn].push((await scriptTime(cdp)) - script);
      if (turn === "key") commits.push((await commitsOf(page)) - before);
    }
  }
  return {
    scriptMs: round(median(samples.key) - median(samples.none)),
    idleMs: round(median(samples.none)),
    commits: median(commits),
    mostCommits: Math.max(...commits),
  };
};

/** Fresh pages, one paste each: the medians, the most commits, and every run. */
const pasteRuns = async (page: Page, cdp: CDPSession) => {
  const runs: Record<
    "scriptMs" | "idleMs" | "commits" | "commitsToPaint" | "handledMs" | "paintMs",
    number
  >[] = [];
  for (let i = 0; i < PASTES; i += 1) {
    await mount(page, "drafts");
    await addDraft(page);
    await page.waitForTimeout(REST_MS);
    const idleFrom = await scriptTime(cdp);
    await page.waitForTimeout(REST_MS);
    const [from, before] = [await scriptTime(cdp), await commitsOf(page)];
    const { handledMs, paintMs, drafts, commits } = await page.evaluate(async (rows) => {
      const w = window as unknown as PerfWindow;
      return { ...(await w.__perfEditing.paste(rows)), commits: w.commits };
    }, ROWS);
    expect(drafts).toBe(ROWS);
    await page.waitForTimeout(REST_MS);
    runs.push({
      scriptMs: round((await scriptTime(cdp)) - from),
      idleMs: round(from - idleFrom),
      commits: (await commitsOf(page)) - before,
      commitsToPaint: commits - before,
      handledMs: round(handledMs),
      paintMs: round(paintMs),
    });
  }
  const mid = (key: keyof (typeof runs)[number]): number => median(runs.map((run) => run[key]));
  return {
    scriptMs: round(mid("scriptMs") - mid("idleMs")),
    commits: Math.max(...runs.map(({ commits }) => commits)),
    commitsToPaint: mid("commitsToPaint"),
    handledMs: mid("handledMs"),
    paintMs: mid("paintMs"),
    runs,
  };
};

test("perf scenarios: editing (PF-TYPE, PF-PASTE)", async ({ page }) => {
  await countCommits(page);
  const response = await page.goto("/editing.html");
  test.skip(!response?.ok(), "editing page not built");
  await page.waitForFunction(() => "__perfEditing" in window);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });

  // The value that is typed has to be there: a key that goes nowhere is fast.
  const focused = () =>
    page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value ?? "");
  await mount(page, "cells");
  await page.locator('[data-bmesh-row-id="R-3"] [data-bmesh-column-id="payee"]').dblclick();
  await expect(page.locator(".bmesh-edit-input")).toBeFocused();
  const cell = await typeKeys(page, cdp);
  expect((await focused()).length).toBeGreaterThanOrEqual(KEYS);

  await mount(page, "drafts");
  for (let i = 0; i < 3; i += 1) await addDraft(page);
  const draft = await typeKeys(page, cdp);
  expect((await focused()).length).toBeGreaterThanOrEqual(KEYS);

  const throttled = await pasteRuns(page, cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const unthrottled = await pasteRuns(page, cdp);

  const out = {
    host: "editing",
    cpuThrottle: THROTTLE,
    date: new Date().toISOString(),
    type: { cell, draft },
    paste: { rows: ROWS, columns: COLUMNS, ...throttled, unthrottled },
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  const text = JSON.stringify(out, null, 2);
  writeFileSync(resolve(RESULTS_DIR, "browser-editing.json"), `${text}\n`);
  console.log(text);
});
