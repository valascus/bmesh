import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type CDPSession, type Page } from "@playwright/test";

// P3 fetch-policy gates (master plan 10.2) on the 10.1 reference fixture (`perf-finance-split`: two
// grids, 200k server rows each, 30 columns, seeded 120 ms +- 40 ms latency adapter):
//
// - PF-JUMP (T-PF-07): a scrollbar jump 0 -> 90% followed by a fling: <= 6 requests reach the
//   network (start an adapter call) per grid; the rest are aborted or dropped while queued. Real
//   rows land after settle (reported against latency + 1 frame).
// - PF-FETCH-REFRESH (T-BC-13 in the browser): `refresh()` (revalidate) issues only the window's
//   blocks (<= 10 requests per grid) and the rows stay on screen while it runs.
// - PF-MEM (T-PF-11): heap delta per grid with the block cache at its cap (100 blocks x 50 rows x
//   30 columns) <= 40 MB, and filling the cache leaves no listener behind (0 leaked listeners).
//
// `playwright.perf.config.ts` reads `perf/browser`, not this folder, so the default
// `playwright.config.ts` runs it; select it with `--grep @perf`.

type Side = "left" | "right";
const SIDES: readonly Side[] = ["left", "right"];
const LATENCY_MS = 120 + 40;

interface ViewportApi {
  setViewport(v: { scrollTop: number }): unknown;
  refresh(opts?: { mode?: "revalidate" | "reset" }): unknown;
  getSnapshot(): {
    scrollHeight: number;
    viewport: { scrollTop: number; containerHeight: number; rowHeight: number };
    rows: readonly unknown[];
  };
}

interface Handle {
  api: ViewportApi;
  adapter: { calls: number; aborted: number };
}

interface DiagGrid {
  getCounters(): { aborted: number; staleDropped: number; rowAndGroupRequests: number };
  inFlight(): number;
}

const writeResult = (name: string, values: Record<string, number>): void => {
  const dir = fileURLToPath(new URL("../../../../perf/results/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}${name}`, `${JSON.stringify(values, null, 2)}\n`);
};

const counts = (page: Page) =>
  page.evaluate(() => {
    const split = (window as unknown as { __bmeshPerfSplit: Record<string, Handle> })
      .__bmeshPerfSplit;
    const diag = (window as unknown as { __bmeshDiagnostics: Record<string, DiagGrid> })
      .__bmeshDiagnostics;
    const out: Record<string, { calls: number; aborted: number; inFlight: number; rows: number }> =
      {};
    for (const side of ["left", "right"]) {
      out[side] = {
        calls: split[side]!.adapter.calls,
        aborted: split[side]!.adapter.aborted + diag[side]!.getCounters().aborted,
        inFlight: diag[side]!.inFlight(),
        rows: split[side]!.api.getSnapshot().rows.length,
      };
    }
    return out;
  });

/** Waits until neither grid has a request in flight for `quietMs`. */
const settle = async (page: Page, quietMs = 300): Promise<void> => {
  let quietSince = Date.now();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const state = await counts(page);
    if (SIDES.some((side) => state[side]!.inFlight > 0)) quietSince = Date.now();
    else if (Date.now() - quietSince >= quietMs) return;
    await page.waitForTimeout(25);
  }
  throw new Error("grids did not settle within 20 s");
};

const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=perf-finance-split");
  await page.waitForFunction(
    () =>
      (window as unknown as { __bmeshPerfSplit?: unknown }).__bmeshPerfSplit !== undefined &&
      Object.keys((window as unknown as { __bmeshDiagnostics?: object }).__bmeshDiagnostics ?? {})
        .length === 2,
  );
  // Not a locator assertion: Playwright keeps a reference to the element a locator resolved, which
  // retains that row (and its 3 listeners) after it scrolls out and reads as a leak in PF-MEM.
  await page.waitForFunction(
    () =>
      ["Left grid", "Right grid"].every(
        (label) =>
          document.querySelector(`[data-perf-grid="${label}"] [role="row"][data-bmesh-row-id]`) !==
          null,
      ),
    undefined,
    { timeout: 15_000 },
  );
  await settle(page);
};

/** Scrolls both grids through `offsets` (fractions of the scroll range), one per animation frame. */
const scrollFrames = (page: Page, fractions: readonly number[]): Promise<void> =>
  page.evaluate(
    (steps) =>
      new Promise<void>((resolve) => {
        const split = (window as unknown as { __bmeshPerfSplit: Record<string, Handle> })
          .__bmeshPerfSplit;
        let i = 0;
        const tick = (): void => {
          if (i >= steps.length) {
            resolve();
            return;
          }
          for (const side of ["left", "right"]) {
            const api = split[side]!.api;
            const snap = api.getSnapshot();
            const max = Math.max(0, snap.scrollHeight - snap.viewport.containerHeight);
            api.setViewport({ scrollTop: Math.round(max * steps[i]!) });
          }
          i += 1;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    fractions,
  );

/** True when both grids show real rows (not placeholders) at their current offset. */
const realRowsShown = (page: Page) =>
  page.evaluate(() => {
    const split = (window as unknown as { __bmeshPerfSplit: Record<string, Handle> })
      .__bmeshPerfSplit;
    return ["left", "right"].every((side) => {
      const snap = split[side]!.api.getSnapshot();
      return snap.rows.length > 0;
    });
  });

test.describe("@perf fetch policy (P3)", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "perf contract runs on Chromium");

  test("@perf T-PF-07 PF-JUMP: a 0 -> 90% jump plus a fling is <= 6 network requests per grid", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await open(page);
    // Quiet first, so the jump starts a new gesture.
    await page.waitForTimeout(200);
    const before = await counts(page);

    // The scrollbar jump to 90%, then a fling: 24 frames covering 90% -> 30% of 200k rows.
    const fling = Array.from({ length: 24 }, (_, i) => 0.9 - (i + 1) * 0.025);
    await scrollFrames(page, [0.9, ...fling]);
    const settledAt = Date.now();
    await expect.poll(() => realRowsShown(page), { timeout: 5_000 }).toBe(true);
    const realRowsMs = Date.now() - settledAt;
    await settle(page);
    const after = await counts(page);

    const requests = SIDES.map((side) => after[side]!.calls - before[side]!.calls);
    const aborted = SIDES.map((side) => after[side]!.aborted - before[side]!.aborted);
    const report = `PF-JUMP networkRequests left/right=${requests.join("/")} aborted=${aborted.join("/")} realRowsAfterGestureMs=${realRowsMs}`;
    console.log(report);
    test.info().annotations.push({ type: "PF-JUMP", description: report });
    writeResult("pf-jump.json", {
      networkRequestsPerGrid: Math.max(...requests),
      abortedPerGrid: Math.max(...aborted),
      realRowsAfterGestureMs: realRowsMs,
    });
    for (const side of SIDES) {
      expect(after[side]!.calls - before[side]!.calls, `${side}: requests`).toBeGreaterThan(0);
    }
    expect(
      Math.max(...requests),
      "PF-JUMP requests reaching the network per grid",
    ).toBeLessThanOrEqual(6);
  });

  test("@perf PF-FETCH-REFRESH: refresh() revalidates the window only and keeps rows on screen", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await open(page);
    // Fill the cache beyond the window: a few far positions on both grids.
    for (const f of [0.1, 0.2, 0.3, 0.05]) {
      await scrollFrames(page, [f]);
      await page.waitForTimeout(LATENCY_MS + 100);
    }
    await settle(page);
    const before = await counts(page);
    await page.evaluate(() => {
      const split = (window as unknown as { __bmeshPerfSplit: Record<string, Handle> })
        .__bmeshPerfSplit;
      for (const side of ["left", "right"]) split[side]!.api.refresh();
    });
    const during = await counts(page);
    await settle(page);
    const after = await counts(page);
    const requests = SIDES.map((side) => after[side]!.calls - before[side]!.calls);
    const report = `PF-FETCH-REFRESH requests left/right=${requests.join("/")} rowsDuring=${SIDES.map((s) => during[s]!.rows).join("/")}`;
    console.log(report);
    test.info().annotations.push({ type: "PF-FETCH-REFRESH", description: report });
    writeResult("fetch-refresh.json", { requests: Math.max(...requests) });
    for (const side of SIDES) {
      expect(during[side]!.rows, `${side}: rows stay on screen`).toBeGreaterThan(0);
      expect(after[side]!.calls - before[side]!.calls, `${side}: revalidated`).toBeGreaterThan(0);
    }
    expect(Math.max(...requests), "PF-FETCH-REFRESH requests per grid").toBeLessThanOrEqual(10);
  });

  test("@perf T-PF-11 PF-MEM: heap delta per grid at the cache cap <= 40 MB and no listener left behind", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await open(page);
    const cdp: CDPSession = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    const measure = async () => {
      await page.evaluate(() => {
        performance.clearMeasures();
        performance.clearMarks();
      });
      for (let i = 0; i < 3; i += 1) await cdp.send("HeapProfiler.collectGarbage");
      const heap = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
      const dom = (await cdp.send("Memory.getDOMCounters")) as { jsEventListeners: number };
      return { heapMB: heap.usedSize / 1024 / 1024, listeners: dom.jsEventListeners };
    };
    const start = await measure();
    // 60 positions 0.8% apart (~1,600 rows): each pins ~3 blocks, so both caches pass 100 blocks
    // (the default maxBlocks) and evict down to the cap.
    for (let i = 1; i <= 60; i += 1) {
      await scrollFrames(page, [i * 0.008]);
      await page.waitForTimeout(LATENCY_MS + 60);
    }
    await settle(page);
    const end = await measure();
    // Listeners are compared at the same scroll position as `start` (the mounted DOM window and
    // its handlers depend on the position; fetch work must leave none behind).
    await scrollFrames(page, [0]);
    await page.waitForTimeout(LATENCY_MS + 60);
    await settle(page);
    const home = await measure();
    const fetched = await counts(page);
    const heapDeltaMB = (end.heapMB - start.heapMB) / SIDES.length;
    const leakedListeners = home.listeners - start.listeners;
    const report = `PF-MEM heapDeltaPerGrid=${heapDeltaMB.toFixed(2)} MB listeners start=${start.listeners} atCap=${end.listeners} home=${home.listeners} adapterCalls=${SIDES.map((s) => fetched[s]!.calls).join("/")}`;
    console.log(report);
    test.info().annotations.push({ type: "PF-MEM", description: report });
    writeResult("pf-mem.json", { heapDeltaMB, leakedListeners });
    for (const side of SIDES) {
      expect(fetched[side]!.calls, `${side}: the cache was driven past its cap`).toBeGreaterThan(
        100 / 3,
      );
    }
    expect(heapDeltaMB).toBeLessThanOrEqual(40);
    expect(
      leakedListeners,
      "listeners left behind at the same scroll position",
    ).toBeLessThanOrEqual(0);
  });
});
