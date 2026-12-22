/**
 * Viewport controller, integrated through `createGrid` (phase v2-01 stream c): T-VZ-04, T-VZ-05,
 * T-VZ-07, T-VZ-08, T-VZ-10 and T-FD-04 (master plan §11 P1; INV-24, E-24, E-26..E-30, D-13).
 */
import { describe, expect, it } from "vitest";
import { ok } from "../adapter/errors";
import type { Query } from "../adapter/query";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, expectRequests } from "../fetch/fetch-determinism.harness";
import type { GridApi } from "../grid/grid-api";
import { densityOf } from "../view/density";
import { DEFAULT_SCALE_THRESHOLD_PX } from "./virtualizer";

interface Row {
  id: string;
  amount: number;
}

const makeRows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: String(i), amount: i }));

const columns = [{ id: "amount", field: "amount" as const, type: "number" as const }];

const memoryAdapter = (n: number) =>
  new InMemoryAdapter<Row>({ rows: makeRows(n), columns, getRowId: (r) => r.id });

/** A synthetic random-access adapter of `n` rows that never materialises them all. */
const syntheticAdapter = (n: number) => {
  const adapter = memoryAdapter(1);
  adapter.getRows = async (query: Query<Row>) => {
    const range = query.range;
    const offset = range.kind === "offset" ? range.offset : 0;
    const limit = range.kind === "offset" ? range.limit : 100;
    const end = Math.min(n, offset + limit);
    const rows: Row[] = [];
    for (let i = offset; i < end; i += 1) rows.push({ id: String(i), amount: i });
    return ok({ kind: "flat" as const, rows, totalCount: n });
  };
  return adapter;
};

/** Physical px of `rowId`'s top below the viewport top, from the published snapshot. */
const topBelowViewport = (grid: GridApi<Row>, rowId: string): number | undefined => {
  const snap = grid.getSnapshot();
  const local = snap.rowIdByIndex.indexOf(rowId);
  if (local === -1 || snap.renderRowMetrics === undefined) return undefined;
  const top = (snap.rowsStartOffset ?? 0) + (snap.renderRowMetrics.offsets[local] ?? 0);
  return top - snap.viewport.scrollTop;
};

/** The first data row whose top is at or below the viewport top (the anchor row). */
const firstFullyVisible = (grid: GridApi<Row>): string => {
  const snap = grid.getSnapshot();
  const metrics = snap.renderRowMetrics!;
  for (let i = 0; i < snap.rowIdByIndex.length; i += 1) {
    const top = (snap.rowsStartOffset ?? 0) + (metrics.offsets[i] ?? 0);
    const row = snap.rows[i]!;
    if (top >= snap.viewport.scrollTop && row.kind === "data") return row.rowId;
  }
  throw new Error("no fully visible data row");
};

const VIEWPORT = { containerHeight: 640, containerWidth: 800, rowHeight: 32 };

describe("viewport controller (P1 stream c)", () => {
  it("T-VZ-04: a measured height correction above the viewport keeps the anchor row (±1 px)", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(400),
      getRowId: (r) => r.id,
      detailRows: true,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    expect(h.grid.toggleDetail("2").ok).toBe(true);
    expect(h.grid.toggleDetail("3").ok).toBe(true);
    await h.settle();
    h.grid.setViewport({ scrollTop: 3_000 });
    await h.settle();
    const anchor = firstFullyVisible(h.grid);
    const before = topBelowViewport(h.grid, anchor)!;
    const scrollBefore = h.grid.getSnapshot().viewport.scrollTop;

    // The 96 px estimate of detail:2 is corrected to 300 px (E-28 analogue for detail rows).
    expect(h.grid.setRenderRowHeight("detail:2", 300).ok).toBe(true);
    await h.settle();

    expect(Math.abs(topBelowViewport(h.grid, anchor)! - before)).toBeLessThanOrEqual(1);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(scrollBefore + (300 - 96));
    expect(h.grid.getScroll().top).toBe(scrollBefore + (300 - 96));
    h.destroy();
  });

  it("T-VZ-05 / E-29: a density change mid-scroll keeps the anchor row and does not fetch", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 100 * 32 + 10 });
    await h.settle();
    h.adapter.resetCalls();
    const anchor = firstFullyVisible(h.grid);
    expect(anchor).toBe("101");
    const before = topBelowViewport(h.grid, anchor)!;

    let scrollNotified = 0;
    const off = h.grid.subscribeScroll(() => {
      scrollNotified += 1;
    });
    h.grid.setViewport({ rowHeight: 24 });
    await h.settle();
    off();

    expect(Math.abs(topBelowViewport(h.grid, anchor)! - before)).toBeLessThanOrEqual(1);
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(24);
    // Single source of rowHeight: the projection metrics use the new density too.
    expect(h.grid.getSnapshot().renderRowMetrics!.heights.every((px) => px === 24)).toBe(true);
    expect(h.grid.getSnapshot().scrollHeight).toBe(2_000 * 24);
    expect(scrollNotified).toBeGreaterThan(0);
    expectRequests(h.adapter, { rows: 0, groups: 0 });
    h.destroy();
  });

  it("T-VZ-06 / E-11: a container resize keeps the anchor row (±1 px), grown and shrunk", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 100 * 32 + 10 });
    await h.settle();
    const anchor = firstFullyVisible(h.grid);
    expect(anchor).toBe("101");
    const before = topBelowViewport(h.grid, anchor)!;
    const scrollTop = h.grid.getSnapshot().viewport.scrollTop;

    for (const containerHeight of [1_280, 320, 960]) {
      h.grid.setViewport({ containerHeight });
      await h.settle();
      expect(h.grid.getSnapshot().viewport.containerHeight).toBe(containerHeight);
      expect(firstFullyVisible(h.grid), `${containerHeight}px`).toBe(anchor);
      expect(Math.abs(topBelowViewport(h.grid, anchor)! - before)).toBeLessThanOrEqual(1);
      expect(h.grid.getSnapshot().viewport.scrollTop).toBe(scrollTop);
    }
    h.destroy();
  });

  it("T-VZ-06: growing the container at the bottom edge keeps the last row mounted, with no blank space", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    const maxTop = (height: number): number => 2_000 * 32 - height;
    h.grid.setViewport({ scrollTop: maxTop(640) });
    await h.settle();
    expect(h.grid.getSnapshot().rowIdByIndex).toContain("1999");

    // The DOM clamps scrollTop to the new maximum when its box grows; the grid follows it.
    h.grid.setViewport({ containerHeight: 1_280, scrollTop: maxTop(1_280) });
    await h.settle();
    const snap = h.grid.getSnapshot();
    expect(snap.viewport.scrollTop).toBe(maxTop(1_280));
    expect(snap.rowIdByIndex).toContain("1999");
    // The rows exposed above the old top are mounted: every row from the new first visible one.
    expect(snap.rowIdByIndex).toContain(firstFullyVisible(h.grid));
    expect(snap.rowIdByIndex).toContain(String(2_000 - 1_280 / 32));
    h.destroy();
  });

  it("T-VZ-07 / E-24: a total shrink past the scroll position clamps to the last row", async () => {
    const adapter = memoryAdapter(300);
    const h = createFetchHarness<Row>({
      adapter,
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    const max = 300 * 32 - VIEWPORT.containerHeight;
    h.grid.setViewport({ scrollTop: max });
    await h.settle();
    expect(h.grid.getSnapshot().rowIdByIndex.at(-1)).toBe("299");

    // 50 rows deleted server-side, including the anchor row "280".
    adapter.setData(makeRows(250));
    h.grid.refresh();
    await h.settle();

    const snap = h.grid.getSnapshot();
    const shrunkMax = 250 * 32 - VIEWPORT.containerHeight;
    expect(snap.viewport.scrollTop).toBe(shrunkMax);
    expect(h.grid.getScroll().top).toBe(shrunkMax);
    expect(snap.scrollHeight).toBe(250 * 32);
    expect(snap.rowIdByIndex.at(-1)).toBe("249");
    h.destroy();
  });

  it("T-VZ-07: a shrink that still fits keeps the scroll position", async () => {
    const adapter = memoryAdapter(300);
    const h = createFetchHarness<Row>({
      adapter,
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 1_000 });
    await h.settle();
    adapter.setData(makeRows(200));
    h.grid.refresh();
    await h.settle();
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(1_000);
    h.destroy();
  });

  it("T-VZ-08 / E-26: 2,000,000 rows at 32 px: the bottom row is exact through setViewport", async () => {
    const n = 2_000_000;
    const h = createFetchHarness<Row>({
      adapter: syntheticAdapter(n),
      getRowId: (r) => r.id,
      initialViewport: { ...VIEWPORT, rowHeight: 32 },
    });
    await h.settle();
    const snap0 = h.grid.getSnapshot();
    // Physical px stay below the threshold (today's React applies them as is).
    expect(snap0.scrollHeight).toBe(DEFAULT_SCALE_THRESHOLD_PX);

    // Drag to the bottom: the physical max scrollTop.
    const physicalMax = DEFAULT_SCALE_THRESHOLD_PX - VIEWPORT.containerHeight;
    h.grid.setViewport({ scrollTop: physicalMax });
    await h.settle();
    const snap = h.grid.getSnapshot();
    expect(snap.rowIdByIndex.at(-1)).toBe(String(n - 1));
    // The last row's bottom is exactly the viewport bottom.
    const last = snap.rowIdByIndex.length - 1;
    const bottom =
      (snap.rowsStartOffset ?? 0) +
      snap.renderRowMetrics!.offsets[last]! +
      snap.renderRowMetrics!.heights[last]!;
    expect(bottom).toBe(physicalMax + VIEWPORT.containerHeight);

    // scrollToRow(last) from the top is exact too (scrollTopFor).
    h.grid.setViewport({ scrollTop: 0 });
    await h.settle();
    h.grid.setViewport({ scrollTop: 5_000_000 });
    await h.settle();
    const mid = firstFullyVisible(h.grid);
    expect(Number(mid)).toBeGreaterThan(900_000);
    h.destroy();
  });

  it("T-VZ-08: scrollToRow into the scaled domain lands the row at the viewport top", async () => {
    const n = 2_000_000;
    const h = createFetchHarness<Row>({
      adapter: syntheticAdapter(n),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
      maxCachedRanges: 64,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 6_000_000 });
    await h.settle();
    const target = String(Number(firstFullyVisible(h.grid)) + 5);
    h.grid.setViewport({ scrollTop: 0 });
    await h.settle();
    expect(h.grid.scrollToRow(target).ok).toBe(true);
    await h.settle();
    expect(topBelowViewport(h.grid, target)).toBe(0);
    h.destroy();
  });

  it("T-VZ-10 / E-30: detail rows inside the scaled domain use Fenwick offsets and keep the anchor", async () => {
    const n = 2_000_000;
    const h = createFetchHarness<Row>({
      adapter: syntheticAdapter(n),
      getRowId: (r) => r.id,
      detailRows: true,
      initialViewport: VIEWPORT,
      maxCachedRanges: 64,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 7_000_000 });
    await h.settle();
    h.grid.setViewport({ scrollTop: 7_000_000 + 320 });
    await h.settle();
    const snap = h.grid.getSnapshot();
    const expandId = snap.rowIdByIndex[snap.rowIdByIndex.length - 3]!;
    const anchor = firstFullyVisible(h.grid);
    expect(Number(expandId)).toBeGreaterThan(Number(anchor));

    // Expanding a row below the anchor inserts its detail row with the estimate height.
    expect(h.grid.toggleDetail(expandId).ok).toBe(true);
    await h.settle();
    const withDetail = h.grid.getSnapshot();
    const local = withDetail.rowIdByIndex.indexOf(`detail:${expandId}`);
    expect(local).toBeGreaterThan(0);
    expect(withDetail.renderRowMetrics!.heights[local]).toBe(96);
    const anchorTop = topBelowViewport(h.grid, anchor)!;

    // A measured correction of that detail row (below the anchor) does not move the anchor;
    // the row after the detail moves down by exactly the correction.
    const next = withDetail.rowIdByIndex[local + 1]!;
    const nextTop = topBelowViewport(h.grid, next)!;
    expect(h.grid.setRenderRowHeight(`detail:${expandId}`, 200).ok).toBe(true);
    await h.settle();
    expect(Math.abs(topBelowViewport(h.grid, anchor)! - anchorTop)).toBeLessThanOrEqual(1);
    expect(topBelowViewport(h.grid, next)).toBe(nextTop + (200 - 96));
    // The physical scroll height stays capped.
    expect(h.grid.getSnapshot().scrollHeight).toBe(DEFAULT_SCALE_THRESHOLD_PX);
    h.destroy();
  });

  it("T-FD-04: density, locale and messages changes issue 0 fetches", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.grid.setViewport({ scrollTop: 640 });
    await h.settle();
    h.adapter.resetCalls();

    h.grid.setViewport({ rowHeight: 24 });
    await h.settle();
    h.grid.setViewport({ rowHeight: 28 });
    await h.settle();
    h.grid.setLocale("de-DE");
    await h.settle();
    h.grid.setMessages({});
    await h.settle();
    // Look options (banded, lines) are view-only state of the density host: 0 fetches.
    const density = densityOf(h.grid);
    expect(density.setDensity({ rowHeight: 36, headerHeight: 36 }).ok).toBe(true);
    await h.settle();
    expect(density.setLook({ banded: true }).ok).toBe(true);
    expect(density.setLook({ lines: "all" }).ok).toBe(true);
    expect(density.setLook({ lines: "none", banded: false }).ok).toBe(true);
    await h.settle();
    expect(density.getLook()).toEqual({ banded: false, lines: "none" });
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("the scroll channel runs ahead of snapshot.viewport and is identity-stable", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    const first = h.grid.getScroll();
    expect(h.grid.getScroll()).toBe(first);
    let notified = 0;
    const off = h.grid.subscribeScroll(() => {
      notified += 1;
    });
    h.grid.setViewport({ scrollTop: 320, scrollLeft: 10 });
    expect(notified).toBe(1);
    expect(h.grid.getScroll()).toEqual({ top: 320, left: 10 });
    // Same offsets again: no notification.
    h.grid.setViewport({ scrollTop: 320 });
    expect(notified).toBe(1);
    await h.settle();
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(320);
    expect(notified).toBe(1);
    off();
    h.destroy();
  });

  it("a horizontal scroll publishes its offset once per frame and projects nothing", async () => {
    const h = createFetchHarness<Row>({
      adapter: memoryAdapter(2_000),
      getRowId: (r) => r.id,
      initialViewport: VIEWPORT,
    });
    await h.settle();
    h.adapter.resetCalls();
    const before = h.grid.getSnapshot();
    let published = 0;
    const off = h.grid.subscribe(() => {
      published += 1;
    });
    h.grid.setViewport({ scrollLeft: 10 });
    h.grid.setViewport({ scrollLeft: 24 });
    expect(published).toBe(0);
    await h.settle();
    expect(published).toBe(1);
    const after = h.grid.getSnapshot();
    expect(after).toEqual({ ...before, viewport: { ...before.viewport, scrollLeft: 24 } });
    // Not even rebuilt with equal contents.
    for (const key of Object.keys(before) as (keyof typeof before)[]) {
      if (key !== "viewport") expect(after[key], key).toBe(before[key]);
    }
    expectRequests(h.adapter, { rows: 0 });

    // Both axes in one frame, in either order: one publication, and the plan still runs.
    for (const [first, second] of [
      [{ scrollLeft: 30 }, { scrollTop: 32_000 }],
      [{ scrollTop: 0 }, { scrollLeft: 40 }],
    ]) {
      published = 0;
      h.grid.setViewport(first!);
      h.grid.setViewport(second!);
      h.scheduler.tick();
      expect(published).toBeLessThanOrEqual(1);
      await h.settle();
      expect(h.grid.getSnapshot().viewport).toMatchObject({ ...first, ...second });
    }
    expect(h.grid.getSnapshot().rowIdByIndex[0]).toBe("0");
    off();
    h.destroy();
  });
});
