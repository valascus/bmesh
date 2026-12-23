/**
 * Phase v2-03 stream (a2): block-aligned fetching wired into the grid (master plan §7.3, D-7
 * amended, D-8, INV-3, INV-8, INV-14, INV-15; §9.2 E-14..E-22).
 *
 * Driven through the fetch-determinism harness (manual frames and timers) over a latency adapter
 * whose delay runs on the harness clock, so every request count is exact.
 */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import { attachedEditSeamsOf, editSeamsOf } from "../editing/edit-seams";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { interactionOf } from "../interaction/open-row";
import type { Scheduler } from "../grid/scheduler";
import { createFetchHarness, type FetchHarness } from "./fetch-determinism.harness";
import { planBlockRuns } from "./fetch-scheduler";
import { open, type Item } from "./soak.harness";

interface Row {
  id: string;
  n: number;
}

const ROW_PX = 32;
const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i }));

interface LatencyOptions {
  readonly latencyMs: number;
  /** Ignore the abort signal (a server that answers anyway): exercises INV-3 stale drops. */
  readonly ignoreAbort?: boolean;
  readonly capabilities?: Partial<AdapterCapabilities>;
  /** Fails a request (after the delay) with this error when it returns one. */
  readonly failWith?: (range: Range) => GridError | undefined;
}

/**
 * Core-local twin of adapter-kit's `createLatencyAdapter`: the delay runs on the harness's manual
 * clock (`scheduleAfter`) so `advance(ms)` releases responses deterministically.
 */
const latencyAdapter = (
  rows: readonly Row[],
  clock: () => Scheduler,
  o: LatencyOptions,
): Adapter<Row> => {
  const inner = new InMemoryAdapter<Row>({
    rows: [...rows],
    columns: [{ id: "n", field: "n", type: "number" }],
    getRowId: (r) => r.id,
  });
  return {
    capabilities: { ...inner.capabilities, ...o.capabilities },
    columns: inner.columns,
    getRows(query, ctx): Promise<GetRowsResult<Row>> {
      return new Promise((resolve) => {
        const signal = ctx?.signal;
        const onAbort = (): void => {
          cancel();
          resolve(err(gridError("aborted", "aborted")));
        };
        const cancel = clock().scheduleAfter(o.latencyMs, () => {
          signal?.removeEventListener("abort", onAbort);
          const failure = o.failWith?.(query.range);
          if (failure) resolve(err(failure));
          else
            resolve(
              inner.getRows(query, ctx?.signal && !o.ignoreAbort ? { signal: ctx.signal } : {}),
            );
        });
        if (!o.ignoreAbort) signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
};

const mount = async (
  rowCount: number,
  o: LatencyOptions,
  grid: Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "getRowId">> = {},
): Promise<FetchHarness<Row>> => {
  let h: FetchHarness<Row> | undefined;
  h = createFetchHarness<Row>({
    adapter: latencyAdapter(makeRows(rowCount), () => h!.scheduler, o),
    getRowId: (r) => r.id,
    initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    ...grid,
  });
  await h.settle();
  await h.advance(o.latencyMs);
  return h;
};

const rangesOf = (h: FetchHarness<Row>): { offset: number; limit: number }[] =>
  h.adapter.calls.map((c) => {
    const r = c.query.range;
    if (r.kind !== "offset") throw new Error("offset ranges only");
    return { offset: r.offset, limit: r.limit };
  });

const scrollToRow = async (h: FetchHarness<Row>, row: number): Promise<void> => {
  h.grid.setViewport({ scrollTop: row * ROW_PX });
  await h.settle();
};

const loadedIds = (h: FetchHarness<Row>): Set<string> =>
  new Set(h.grid.getLoadedRows().map((r) => r.id));

describe("block-aligned fetch policy (P3 stream a2)", () => {
  it("planBlockRuns coalesces contiguous missing blocks and reads ahead on a sequential scroll", () => {
    const missing = (b: number): boolean => b >= 10;
    const runs = planBlockRuns({
      pinned: [8, 9],
      visible: [9],
      direction: "down",
      prefetchBlocks: 1,
      maxBlocksPerRequest: 10,
      blockCount: 2_000,
      isMissing: missing,
    });
    expect(runs).toEqual([{ first: 10, count: 10, priority: "prefetch" }]);
    // A jump (no direction): only the target blocks, no read-ahead.
    expect(
      planBlockRuns({
        pinned: [500, 501, 502],
        visible: [501],
        direction: "none",
        prefetchBlocks: 0,
        maxBlocksPerRequest: 10,
        isMissing: () => true,
      }),
    ).toEqual([{ first: 500, count: 3, priority: "visible" }]);
  });

  it("T-BC-03 a jump fetches only the target blocks", async () => {
    const h = await mount(100_000, { latencyMs: 100 });
    h.adapter.resetCalls();
    await scrollToRow(h, 50_000);
    const ranges = rangesOf(h);
    expect(ranges).toHaveLength(1);
    // Window 50,000..50,019 plus 50 rows of fetch overscan: blocks 999..1001, block-aligned.
    expect(ranges[0]).toEqual({ offset: 49_950, limit: 150 });
    expect(h.adapter.calls[0]!.reason).toMatchObject({ kind: "window", direction: "jump" });
    await h.advance(100);
    expect(loadedIds(h).has("r50000")).toBe(true);
    h.destroy();
  });

  it("T-BC-04 a fling issues <= 6 requests and fetches the settled window after settleMs", async () => {
    const h = await mount(100_000, { latencyMs: 100 });
    h.adapter.resetCalls();
    // 30 frames of 100 rows / 16 ms (~6,250 rows/s, above flingVelocity 2,000).
    for (let i = 1; i <= 30; i += 1) {
      h.scheduler.advance(16);
      await scrollToRow(h, 1_000 + i * 100);
    }
    const duringFling = h.adapter.calls.length;
    expect(duringFling).toBeLessThanOrEqual(1);
    // Settle: one timer, settleMs (80) after the last scroll; then the target blocks.
    await h.advance(80);
    await h.advance(100);
    expect(h.adapter.calls.length).toBeLessThanOrEqual(6);
    expect(loadedIds(h).has("r4000")).toBe(true);
    // Every request aborted by the fling left no loading state behind.
    expect(h.scheduler.pendingTimerCount()).toBe(0);
    h.destroy();
  });

  it("T-BC-04 slow frames inside a fling add no request: the count does not depend on frame times", async () => {
    const callsFor = async (frameMs: readonly number[]): Promise<number> => {
      const h = await mount(100_000, { latencyMs: 100 });
      h.adapter.resetCalls();
      // 25 frames of 40 rows: 2,500 rows/s at 16 ms, just above flingVelocity (2,000); 1,800 at 22 ms.
      for (let i = 1; i <= 25; i += 1) {
        h.scheduler.advance(frameMs[i % frameMs.length]!);
        await scrollToRow(h, i * 40);
      }
      await h.advance(80);
      await h.advance(100);
      await h.advance(100);
      expect(loadedIds(h).has("r1000")).toBe(true);
      h.destroy();
      return h.adapter.calls.length;
    };
    const steady = await callsFor([16]);
    expect(await callsFor([16, 17, 16, 16, 22])).toBe(steady);
    expect(await callsFor([16, 16, 16, 30, 16, 17, 24, 16, 16])).toBe(steady);
  });

  describe("T-BC-28 uneven frames in a steady scroll", () => {
    const requestsFor = async (frameMs: readonly number[]): Promise<string[]> => {
      const h = await mount(100_000, { latencyMs: 100 });
      h.adapter.resetCalls();
      for (let i = 1; i <= 25; i += 1) {
        await h.advance(frameMs[i % frameMs.length]!);
        await scrollToRow(h, i * 40);
      }
      for (const ms of [80, 100, 100]) await h.advance(ms);
      expect(loadedIds(h).has("r1000")).toBe(true);
      h.destroy();
      return rangesOf(h).map((r) => `${r.offset}+${r.limit}`);
    };

    // 40 rows per 33 ms on average: about 1,200 rows/s. The first one is even.
    it.each([
      [[33]],
      [[33, 16, 50, 33]],
      [[16, 50]],
      [[50, 33, 33, 33, 16]],
      [[33, 20, 46]],
      [[16, 66, 17]],
    ])("T-BC-28 frames of %j ms change neither the requests nor their number", async (frames) => {
      expect(await requestsFor(frames)).toEqual(["500+500", "1000+500"]);
    });

    it.each([20, 24, 28, 40, 66])(
      "T-BC-28 at %i ms a frame a request ahead of the scroll is never dropped and sent again",
      async (ms) => {
        const calls = await requestsFor([ms, ms, ms, ms + 16]);
        expect(new Set(calls).size, calls.join(" ")).toBe(calls.length);
      },
    );
  });

  it("T-BC-05 a query change drops the old key's in-flight response as stale (integrated)", async () => {
    const h = await mount(1_000, { latencyMs: 100, ignoreAbort: true });
    h.adapter.resetCalls();
    await scrollToRow(h, 600);
    expect(h.adapter.calls).toHaveLength(1);
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await h.settle();
    await h.advance(100);
    await h.advance(100);
    const counters = h.grid.diagnostics.getCounters();
    expect(counters.staleDropped).toBeGreaterThanOrEqual(1);
    // Only the new key's rows are shown.
    expect(h.grid.getSnapshot().rows[0]).toMatchObject({ kind: "data" });
    // The first rows of the new key (n desc) are 999, 998, ...; the old key's would be around 600.
    expect(h.grid.getLoadedRows().every((r) => r.n > 800)).toBe(true);
    h.destroy();
  });

  it("T-BC-05 the same where the scroll position is kept", async () => {
    const h = await mount(
      1_000,
      { latencyMs: 100, ignoreAbort: true },
      { scrollOnQueryChange: "keep" },
    );
    h.adapter.resetCalls();
    await scrollToRow(h, 600);
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await h.settle();
    await h.advance(100);
    await h.advance(100);
    expect(h.grid.diagnostics.getCounters().staleDropped).toBeGreaterThanOrEqual(1);
    // Rows 550..699 under the new key (n desc) are 449..300; the old key's would be >= 550.
    expect(h.grid.getLoadedRows().every((r) => r.n < 500)).toBe(true);
    h.destroy();
  });

  it("T-BC-06 refresh drops the previous epoch's in-flight response", async () => {
    const h = await mount(1_000, { latencyMs: 100, ignoreAbort: true });
    h.adapter.resetCalls();
    await scrollToRow(h, 600);
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.refresh().ok).toBe(true);
    await h.settle();
    await h.advance(100);
    await h.advance(100);
    expect(h.grid.diagnostics.getCounters().staleDropped).toBeGreaterThanOrEqual(1);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(loadedIds(h).has("r600")).toBe(true);
    h.destroy();
  });

  it("T-BC-07 abort (scroll-away) is not an error; a timeout is scoped to its blocks", async () => {
    // Abort: the block leaves window + overscan + keepAlive while in flight.
    const h = await mount(100_000, { latencyMs: 100 });
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    await scrollToRow(h, 10_000);
    const first = h.adapter.calls[0]!;
    // 50 ms later (still in flight) the user is far away: a fling, and the block left keepAlive.
    h.scheduler.advance(50);
    await scrollToRow(h, 60_000);
    expect(first.signal?.aborted).toBe(true);
    await h.advance(80);
    await h.advance(100);
    expect(h.grid.diagnostics.getCounters().aborted).toBeGreaterThanOrEqual(1);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    // Coming back re-requests the aborted blocks (they returned to missing, not error).
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    await scrollToRow(h, 10_000);
    expect(rangesOf(h)).toEqual([{ offset: 9_950, limit: 150 }]);
    h.destroy();

    // Timeout: the adapter answers with a timeout error for the visible blocks.
    const t = await mount(100_000, {
      latencyMs: 100,
      failWith: (r) =>
        r.kind === "offset" && r.offset >= 20_000 ? gridError("timeout", "slow") : undefined,
    });
    t.scheduler.advance(200);
    await scrollToRow(t, 20_100);
    await t.advance(100);
    const qs = t.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("error");
    if (qs.kind === "error") expect(qs.error.kind).toBe("timeout");
    expect(t.grid.diagnostics.getCounters().aborted).toBe(0);
    // Errored blocks (20,050..20,199) are not re-requested by the next plan (no retry loop;
    // retry is explicit). Prefetch past them may still run.
    t.adapter.resetCalls();
    t.grid.setViewport({ scrollTop: 20_101 * ROW_PX });
    await t.settle();
    const retried = rangesOf(t).filter((r) => r.offset < 20_200 && r.offset + r.limit > 20_050);
    expect(retried).toEqual([]);
    t.destroy();
  });

  it("T-BC-09 a prefetch error is scoped to its block", async () => {
    const h = await mount(100_000, {
      latencyMs: 50,
      capabilities: { maxPageSize: 50 },
      failWith: (r) =>
        r.kind === "offset" && r.offset >= 100 ? gridError("network", "down") : undefined,
    });
    // Window 0..19 + 50 overscan: blocks 0, 1. Scroll down slowly: prefetch blocks 2+.
    for (let i = 1; i <= 4; i += 1) {
      h.scheduler.advance(16);
      await scrollToRow(h, i * 2);
    }
    await h.advance(50);
    const prefetchCalls = h.adapter.calls.filter(
      (c) => c.query.range.kind === "offset" && c.query.range.offset >= 100,
    );
    expect(prefetchCalls.length).toBeGreaterThan(0);
    // The failed prefetch did not flip the grid; the visible rows are intact.
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(loadedIds(h).has("r5")).toBe(true);
    expect(loadedIds(h).has("r60")).toBe(true);
    expect(prefetchCalls.every((c) => c.reason?.kind === "window")).toBe(true);
    h.destroy();
  });

  it("T-FD-07 latest wins: a newer query aborts the older query's blocks", async () => {
    const h = await mount(1_000, { latencyMs: 100 });
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await h.settle();
    const older = h.adapter.calls[0]!;
    h.grid.setSort([{ field: "n", direction: "asc" }]);
    await h.settle();
    expect(older.signal?.aborted).toBe(true);
    await h.advance(100);
    expect(h.grid.getLoadedRows()[0]!.n).toBe(0);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    h.destroy();
  });

  /** The PF-VS "requests" scenario: 25 steps of 40 rows, then park at row 1,000. */
  const sequentialScroll = async (h: FetchHarness<Row>): Promise<void> => {
    for (let i = 1; i <= 25; i += 1) {
      h.scheduler.advance(40);
      await scrollToRow(h, i * 40);
    }
    await h.advance(100);
    await scrollToRow(h, 1_000);
    await h.advance(200);
  };

  it("coalescing: a ~1,000-row sequential scroll against a 500-row max page is <= 2 requests", async () => {
    const h = await mount(100_000, { latencyMs: 100, capabilities: { maxPageSize: 500 } });
    const warnings: { kind: string }[] = [];
    h.grid.diagnostics.subscribeWarnings((w) => warnings.push(w));
    h.adapter.resetCalls();
    await sequentialScroll(h);
    const ranges = rangesOf(h);
    expect(ranges.length).toBeLessThanOrEqual(2);
    expect(ranges.reduce((n, r) => n + r.limit, 0)).toBeLessThanOrEqual(1_000);
    expect(ranges.every((r) => r.offset % 50 === 0 && r.limit % 50 === 0)).toBe(true);
    expect(loadedIds(h).has("r1010")).toBe(true);
    expect(warnings.filter((w) => w.kind === "duplicate-fetch")).toEqual([]);
    h.destroy();
  });

  it("coalescing: against the server shape (max page 50) every request is one new block", async () => {
    const h = await mount(100_000, { latencyMs: 100, capabilities: { maxPageSize: 50 } });
    h.adapter.resetCalls();
    await sequentialScroll(h);
    const ranges = rangesOf(h);
    expect(ranges.every((r) => r.limit === 50 && r.offset % 50 === 0)).toBe(true);
    const blocks = ranges.map((r) => r.offset / 50);
    expect(new Set(blocks).size).toBe(blocks.length);
    // Blocks 0..1 load at mount; blocks 2..21 cover rows 100..1,069 (the window at row 1,000 plus
    // overscan). Prefetch may add a few blocks past it, never a duplicate.
    for (let b = 2; b <= 21; b += 1) expect(blocks).toContain(b);
    expect(Math.max(...blocks)).toBeLessThanOrEqual(30);
    h.destroy();
  });

  it("INV-8: eviction never drops focused, open, editing, draft or keep-on-top rows", async () => {
    const h = await mount(
      100_000,
      { latencyMs: 10, capabilities: { maxPageSize: 50 } },
      { blockCache: { maxBlocks: 4, retained: (id) => id === "r260" } },
    );
    // Retain one row per kind before the cap (4 blocks) starts evicting.
    h.grid.focusCell("r10", "n");
    interactionOf(h.grid).setOpenRow("r60", "api");
    const edit = editSeamsOf(h.grid);
    expect(
      edit.attachEditController({
        canEdit: () => true,
        activate: () => true,
        bind: () => ({}) as never,
      }).ok,
    ).toBe(true);
    edit.setCellEditState("r110", "n", { mode: "editing" } as never);
    expect(attachedEditSeamsOf(h.grid)?.getRetainedRowIds().has("r110")).toBe(true);
    edit.attachDraftSource({
      getRowIds: () => ["r160"],
      getRow: () => ({ id: "r160", n: 160 }),
      setField: () => {},
      validateRow: () => true,
      getErrors: () => ({}),
      subscribe: () => () => {},
      restoreRow: () => {},
    });
    // Load blocks 0..5 (rows 0..299) by scrolling through them.
    for (const row of [0, 60, 120, 180, 240]) {
      h.scheduler.advance(200);
      await scrollToRow(h, row);
      await h.advance(10);
    }
    for (const id of ["r10", "r60", "r110", "r160", "r210", "r260"]) {
      expect(loadedIds(h).has(id), id).toBe(true);
    }
    // Scroll far away through many blocks: the cap (4) forces evictions.
    for (const row of [5_000, 10_000, 15_000, 20_000, 25_000]) {
      h.scheduler.advance(200);
      await scrollToRow(h, row);
      await h.advance(10);
    }
    const ids = loadedIds(h);
    for (const id of ["r10", "r60", "r110", "r160", "r260"]) expect(ids.has(id), id).toBe(true);
    // Block 4 (rows 200..249) held nothing retained: evicted.
    expect(ids.has("r210")).toBe(false);
    h.destroy();
  });
});

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("block fetching, second review", () => {
  it("T-BC-26 the first answer is not evicted and asked again when it holds more than maxBlocks", async () => {
    // maxBlocks 40, pageSize 10: the first request (500 rows) brings 50 blocks, more than are kept.
    const g = await open(many(1000), { blockSize: 10 });
    expect(g.problems()).toEqual([]);
    expect(g.log.map((r) => r.range)).toHaveLength(1);
  });
});
