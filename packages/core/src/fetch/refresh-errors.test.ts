/**
 * Phase v2-03 stream (c): refresh semantics (D-27) and block-scoped errors (D-28, INV-14, INV-15;
 * §9.2 E-16..E-19, E-25). Driven through the fetch-determinism harness over a latency adapter
 * whose delay runs on the harness clock, so request counts are exact.
 *
 * E-25 / T-BC-13 speak of "30 expanded groups, 8 visible". Groups move onto the block cache in P4,
 * so these tests use the flat equivalent: ~30 cached blocks, a window of a few blocks.
 */
import { Sel } from "../selection/sel";
import { scopedSelection } from "../selection/selection-store";
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import { err, gridError, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import type { CreateGridOptions } from "../grid/grid-api";
import type { Scheduler } from "../grid/scheduler";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, describeReason, type FetchHarness } from "./fetch-determinism.harness";
import { createRequestScheduler } from "./request-scheduler";

interface Row {
  id: string;
  n: number;
}

const ROW_PX = 32;
const LATENCY = 100;
const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i }));

interface Control {
  failWith?: ((range: Range) => GridError | undefined) | undefined;
}

/** Latency adapter on the harness clock (Server page shape: max page 50 = one block per request). */
const latencyAdapter = (rows: readonly Row[], clock: () => Scheduler, c: Control): Adapter<Row> => {
  const inner = new InMemoryAdapter<Row>({
    rows: [...rows],
    columns: [{ id: "n", field: "n", type: "number" }],
    getRowId: (r) => r.id,
  });
  return {
    capabilities: { ...inner.capabilities, maxPageSize: 50 },
    columns: inner.columns,
    getRows(query, ctx): Promise<GetRowsResult<Row>> {
      return new Promise((resolve) => {
        const signal = ctx?.signal;
        const onAbort = (): void => {
          cancel();
          resolve(err(gridError("aborted", "aborted")));
        };
        const cancel = clock().scheduleAfter(LATENCY, () => {
          signal?.removeEventListener("abort", onAbort);
          const failure = c.failWith?.(query.range);
          resolve(failure ? err(failure) : inner.getRows(query, {}));
        });
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
};

const mount = async (
  c: Control = {},
  grid: Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "getRowId">> = {},
): Promise<FetchHarness<Row>> => {
  let h: FetchHarness<Row> | undefined;
  h = createFetchHarness<Row>({
    adapter: latencyAdapter(makeRows(100_000), () => h!.scheduler, c),
    getRowId: (r) => r.id,
    initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    ...grid,
  });
  await h.settle();
  await h.advance(LATENCY);
  return h;
};

/** A quiet jump (velocity 0) to `row`, then the responses. */
const goTo = async (h: FetchHarness<Row>, row: number): Promise<void> => {
  h.scheduler.advance(200);
  h.grid.setViewport({ scrollTop: row * ROW_PX });
  await h.settle();
  await h.advance(LATENCY);
};

const loadedIds = (h: FetchHarness<Row>): Set<string> =>
  new Set(h.grid.getLoadedRows().map((r) => r.id));
const offsets = (h: FetchHarness<Row>): number[] =>
  h.adapter.calls.map((c) => (c.query.range.kind === "offset" ? c.query.range.offset : -1));

/** Visits ~30 blocks so the cache holds far more than the window. */
const warm = async (h: FetchHarness<Row>): Promise<void> => {
  for (let row = 100; row <= 1_500; row += 100) await goTo(h, row);
  expect(h.grid.diagnostics.getCounters().aborted).toBe(0);
};

describe("refresh and block-scoped errors (P3 stream c)", () => {
  it("T-BC-13 refresh revalidate keeps rows and fetches the window first (flat E-25)", async () => {
    const h = await mount();
    await warm(h);
    await goTo(h, 1_000);
    const before = loadedIds(h);
    expect(before.size).toBeGreaterThan(1_000);
    h.grid.focusCell("r1005");
    h.adapter.resetCalls();

    expect(h.grid.refresh().ok).toBe(true);
    await h.settle();
    // Rows stay on screen while the window revalidates; scroll and focus are kept.
    expect(loadedIds(h).has("r1005")).toBe(true);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(1_000 * ROW_PX);
    // PF-FETCH-REFRESH: the window's blocks only (visible + fetch overscan), <= 10 requests.
    expect(h.adapter.calls.length).toBeGreaterThan(0);
    expect(h.adapter.calls.length).toBeLessThanOrEqual(10);
    expect(h.adapter.calls.every((c) => describeReason(c.reason) === "refresh:revalidate")).toBe(
      true,
    );
    expect(offsets(h).every((o) => o >= 900 && o < 1_100)).toBe(true);
    // The visible block is requested first.
    expect(offsets(h)[0]).toBe(1_000);

    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(h.grid.getSnapshot().focusedCell?.rowId).toBe("r1005");
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(1_000 * ROW_PX);
    // Off-window blocks keep their (stale) rows: no burst over the cache.
    expect(loadedIds(h).has("r150")).toBe(true);
    expect(h.adapter.calls.length).toBeLessThanOrEqual(10);
    h.destroy();
  });

  it("T-BC-14 off-window stale blocks are refetched on re-entry, once", async () => {
    const h = await mount();
    await warm(h);
    await goTo(h, 1_000);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    h.adapter.resetCalls();

    // Re-entry: the stale rows show at once and the block revalidates (stale-revalidate).
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 300 * ROW_PX });
    await h.settle();
    expect(loadedIds(h).has("r305")).toBe(true);
    expect(offsets(h)).toContain(300);
    const reasons = new Set(h.adapter.calls.map((c) => describeReason(c.reason)));
    expect(reasons).toEqual(new Set(["stale-revalidate"]));
    await h.advance(LATENCY);

    // Revalidated blocks are ready: coming back again fetches nothing.
    h.adapter.resetCalls();
    await goTo(h, 1_000);
    await goTo(h, 300);
    expect(h.adapter.calls).toEqual([]);
    h.destroy();
  });

  it("refresh reset clears the cache and scrolls to the top; selection clear; refetch is the alias", async () => {
    const h = await mount();
    await goTo(h, 1_000);
    h.grid.setSelection(Sel.fromIds(["r1001"]));
    h.adapter.resetCalls();
    expect(h.grid.refresh({ mode: "reset", selection: "clear" }).ok).toBe(true);
    await h.settle();
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);
    expect(loadedIds(h).has("r1001")).toBe(false);
    expect(describeReason(h.adapter.calls[0]?.reason)).toBe("refresh:reset");
    await h.advance(LATENCY);
    expect(loadedIds(h).has("r0")).toBe(true);

    await goTo(h, 1_000);
    h.adapter.resetCalls();
    h.grid.refetch();
    await h.settle();
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);
    expect(describeReason(h.adapter.calls[0]?.reason)).toBe("refresh:reset");
    h.destroy();
  });

  it("T-ST-05 error without rows is the grid error state; with rows it is an inline block error", async () => {
    // Without rows: every visible block fails on first load.
    const c: Control = { failWith: () => gridError("network", "down") };
    const h = await mount(c);
    let qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("error");
    expect(h.grid.getLoadedRows()).toHaveLength(0);
    // D-P3-4: no automatic retry loop.
    h.adapter.resetCalls();
    await h.advance(LATENCY * 3);
    expect(h.adapter.calls).toEqual([]);
    // Inline retry.
    c.failWith = undefined;
    expect(h.grid.retry().ok).toBe(true);
    await h.settle();
    expect(h.adapter.calls[0]?.reason?.kind).toBe("retry");
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(loadedIds(h).has("r0")).toBe(true);

    // With rows: a revalidation whose visible blocks all fail keeps the rows (E-19).
    c.failWith = () => gridError("timeout", "slow", { retryable: true } as never);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("success");
    if (qs.kind === "success") expect(qs.blockError?.kind).toBe("timeout");
    expect(loadedIds(h).has("r5")).toBe(true);

    c.failWith = undefined;
    h.grid.retry();
    await h.settle();
    await h.advance(LATENCY);
    qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("success");
    if (qs.kind === "success") expect(qs.blockError).toBeUndefined();
    h.destroy();
  });

  it("INV-15 a failed block is scoped: inline error in a mixed window, grid error only when all failed", async () => {
    const c: Control = {
      failWith: (r) =>
        r.kind === "offset" && r.offset >= 2_000 && r.offset < 2_050
          ? gridError("network", "down")
          : undefined,
    };
    const h = await mount(c);
    // Window 2,030..2,049 is block 40 only: it failed and nothing is on screen for it.
    await goTo(h, 2_030);
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    // Window 2,040..2,059 straddles blocks 40 (error) and 41 (ready): rows show, inline error.
    await goTo(h, 2_040);
    let qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("success");
    if (qs.kind === "success") expect(qs.blockError?.kind).toBe("network");
    // Retry re-requests the failed block only; it fails again, still scoped.
    h.adapter.resetCalls();
    h.grid.retry();
    await h.settle();
    await h.advance(LATENCY);
    qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("success");
    if (qs.kind === "success") expect(qs.blockError?.kind).toBe("network");
    expect(offsets(h)).toEqual([2_000]);
    expect(loadedIds(h).has("r2055")).toBe(true);
    // Scrolled away from the failed block: the inline error goes with it (no grid flip).
    await goTo(h, 0);
    qs = h.grid.getSnapshot().queryState;
    expect(qs.kind).toBe("success");
    if (qs.kind === "success") expect(qs.blockError).toBeUndefined();
    // Back in view: the error row is back, and still no automatic retry (D-P3-4).
    h.adapter.resetCalls();
    await goTo(h, 2_040);
    qs = h.grid.getSnapshot().queryState;
    if (qs.kind === "success") expect(qs.blockError?.kind).toBe("network");
    expect(offsets(h).filter((o) => o >= 2_000 && o < 2_050)).toEqual([]);
    h.destroy();
  });

  it("INV-14 + D-28 destroy cancels the grid's work on a shared scheduler (cancelOwner)", async () => {
    const shared = createRequestScheduler({ maxConcurrent: 1 });
    const h = await mount({}, { requestScheduler: shared });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 5_000 * ROW_PX });
    await h.settle();
    h.grid.setViewport({ scrollTop: 9_000 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setViewport({ scrollTop: 20_000 * ROW_PX });
    await h.settle();
    h.destroy();
    await h.advance(LATENCY);
    expect(shared.getMetrics().running).toBe(0);
    expect(shared.getMetrics().queued).toBe(0);
    // Every request the grid issued was aborted, never surfaced as an error (INV-14).
    expect(h.adapter.calls.length).toBeGreaterThan(0);
    expect(h.adapter.calls.every((c) => c.signal?.aborted === true)).toBe(true);
  });
});
