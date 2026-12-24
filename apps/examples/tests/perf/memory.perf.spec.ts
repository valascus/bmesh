import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type CDPSession, type Page } from "@playwright/test";

// T-LC-06 / PF-LEAK (master plan 10.2): 200 StrictMode mount/unmount cycles leave a heap delta
// below 1 MB with 0 listeners and 0 timers. Chromium only (CDP). `playwright.perf.config.ts` reads
// `perf/browser`, not this folder, so the default `playwright.config.ts` runs it; select it with
// `--grep @perf`.
const CYCLES = 200;
// 300 warm-up cycles: V8 tiers the grid's code up to optimised code (Maglev/TurboFan) over the first
// ~300 cycles, which grows code space by ~1 MB before it plateaus (heap snapshots show only
// InstructionStream / TrustedByteArray / ProtectedFixedArray / Code growing, no JS objects). A
// 10-cycle warm-up counted that tier-up as a leak once the P2 render layer added more hot code.
// The measured 200 cycles then run at steady state, so a real per-cycle leak shows undiluted.
const WARMUP_CYCLES = 300;
const HEAP_BUDGET_MB = 1;

interface MemoryHandle {
  cycle(count: number): Promise<void>;
  trackTimers(): void;
  liveTimers(): number;
}

const cycle = (page: Page, count: number): Promise<void> =>
  page.evaluate(
    (n) => (window as unknown as { __bmeshPerfMemory: MemoryHandle }).__bmeshPerfMemory.cycle(n),
    count,
  );

/**
 * React may keep the last grid that was unmounted until the next one mounts, and does so now and then. So a few
 * more are mounted one by one, and the least counts: what each cycle leaks is in every one of them.
 */
const measure = async (page: Page, cdp: CDPSession) => {
  let least = await gcAndMeasure(page, cdp);
  for (let i = 0; i < 5; i += 1) {
    await cycle(page, 1);
    const next = await gcAndMeasure(page, cdp);
    if (next.listeners < least.listeners) least = next;
  }
  return least;
};

const gcAndMeasure = async (page: Page, cdp: CDPSession) => {
  // React's dev build writes Performance Tracks (`performance.measure`, ~30 per mount) into the
  // browser's unbounded user-timing buffer. That is profiler data the browser keeps, not grid state.
  await page.evaluate(() => {
    performance.clearMeasures();
    performance.clearMarks();
  });
  for (let i = 0; i < 3; i += 1) await cdp.send("HeapProfiler.collectGarbage");
  const heap = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
  const dom = (await cdp.send("Memory.getDOMCounters")) as {
    jsEventListeners: number;
    nodes: number;
  };
  return { heapMB: heap.usedSize / 1024 / 1024, listeners: dom.jsEventListeners, nodes: dom.nodes };
};

test.describe("@perf memory", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "CDP heap APIs are Chromium-only");

  test("@perf T-LC-06: 200 StrictMode mount/unmount cycles leak < 1 MB, 0 listeners/timers", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto("/?example=perf-memory");
    await page.waitForFunction(() => window.__bmeshPerfMemory !== undefined);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");

    // Warm up so module-level caches, lazy chunks and JIT state are not counted as a leak.
    await cycle(page, WARMUP_CYCLES);
    await page.evaluate(() =>
      (window as unknown as { __bmeshPerfMemory: MemoryHandle }).__bmeshPerfMemory.trackTimers(),
    );
    const before = await measure(page, cdp);

    await cycle(page, CYCLES);
    const after = await measure(page, cdp);
    const liveTimers = await page.evaluate(() =>
      (window as unknown as { __bmeshPerfMemory: MemoryHandle }).__bmeshPerfMemory.liveTimers(),
    );

    const heapDeltaMB = after.heapMB - before.heapMB;
    const listenerDelta = after.listeners - before.listeners;
    const nodeDelta = after.nodes - before.nodes;
    console.log(
      `PF-LEAK ${CYCLES} cycles: heapDelta=${heapDeltaMB.toFixed(3)} MB listenerDelta=${listenerDelta} nodeDelta=${nodeDelta} liveTimers=${liveTimers}`,
    );
    test.info().annotations.push({
      type: "PF-LEAK",
      description: `heapDelta=${heapDeltaMB.toFixed(3)}MB listeners=${listenerDelta} timers=${liveTimers}`,
    });

    // PF-LEAK (T-PF-12) result for `perf/compare-perf.ts` (`perf/results/`, git-ignored).
    const dir = fileURLToPath(new URL("../../../../perf/results/", import.meta.url));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      `${dir}pf-leak.json`,
      `${JSON.stringify({ heapDeltaMB, leakedListeners: listenerDelta, liveTimers }, null, 2)}\n`,
    );
    expect(heapDeltaMB).toBeLessThan(HEAP_BUDGET_MB);
    expect(listenerDelta).toBe(0);
    expect(liveTimers).toBe(0);
  });
});
