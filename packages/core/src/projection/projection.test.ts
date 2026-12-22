import type { ChildRows } from "../rows/child-rows";
import { describe, expect, it } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { createGridEventChannels } from "../grid/internal/events";
import type { BlockCacheView, GroupedRows } from "../grid/internal/seams";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { computeTotalForScrollExtent } from "../grid/range-planner";
import {
  computeRenderRowMetrics,
  flattenRenderRows,
  getRenderRowId,
  insertDetailRows,
  type RenderRow,
} from "../grid/render-row";
import { createRowCache } from "../grid/row-cache";
import { createVirtualizer } from "../virtualizer/virtualizer";
import { createProjection } from "./projection";

interface Row {
  id: string;
}

const KEY = "view";
const ROW_HEIGHT = 32;
const DETAIL_HEIGHT = 96;

/** Seeded LCG so failures reproduce. */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

const setup = (seed: number) => {
  const random = rng(seed);
  const rowCache = createRowCache<Row>({ mode: "random-access" });
  const blockSize = 50;
  const total = 2000;
  // Load a random subset of blocks (gaps included).
  for (let offset = 0; offset < total; offset += blockSize) {
    if (random() < 0.4) continue;
    const range = { kind: "offset" as const, offset, limit: blockSize };
    const rangeKey = `o${offset}`;
    rowCache.markLoading(KEY, rangeKey, range, offset);
    const rows = Array.from({ length: blockSize }, (_, i) => ({ id: `r${offset + i}` }));
    rowCache.commitSuccess(KEY, rangeKey, {
      fetchedAt: 0,
      terminal: false,
      rows,
      rowIdByIndex: rows.map((r) => r.id),
    });
  }
  const loadedIds: string[] = [];
  rowCache.forEach(KEY, (_k, e) => {
    if (e.rowIdByIndex) loadedIds.push(...e.rowIdByIndex);
  });
  const expandedDetail = loadedIds.filter(() => random() < 0.05);
  const measured = new Map<string, number>();
  for (const id of expandedDetail) {
    if (random() < 0.5) measured.set(`detail:${id}`, 40 + Math.floor(random() * 200));
  }
  return { rowCache, expandedDetail, measured, total, random };
};

const heightOf = (measured: ReadonlyMap<string, number>) => (row: RenderRow<Row>) =>
  row.kind === "detail" ? (measured.get(row.rowId) ?? DETAIL_HEIGHT) : ROW_HEIGHT;

/**
 * The pre-extraction `projectVisibleRange` (create-grid.ts @ P1.0), flat + detail rows, with the
 * window chosen by pixel (stream c: the Virtualizer windows by offset, not `scrollTop / rowHeight`).
 * The entry walk's legacy offsets must equal the Virtualizer's Fenwick offsets. One change since:
 * a hole before loaded rows is filled with placeholders (INV-15), where the original stopped.
 */
const oracle = (
  ctx: ReturnType<typeof setup>,
  snap: GridSnapshot<Row>,
): Pick<
  GridSnapshot<Row>,
  "rowIdByIndex" | "rowsStartIndex" | "rowsStartOffset" | "scrollHeight"
> => {
  const { rowCache, expandedDetail, measured, total } = ctx;
  const h = heightOf(measured);
  const flatten = (rows: readonly Row[]) =>
    insertDetailRows(
      flattenRenderRows({ rows, expanded: new Set(), getRowId: (r: Row) => r.id }),
      new Set(expandedDetail),
    );
  const loadedIds = new Set<string>();
  rowCache.forEach(KEY, (_k, e) => e.rowIdByIndex?.forEach((id) => loadedIds.add(id)));
  const known = computeTotalForScrollExtent({ precision: "exact", estimatedTotalCount: total });
  const totalRows = known! + expandedDetail.filter((id) => loadedIds.has(id)).length;
  let detailDelta = 0;
  rowCache.forEach(KEY, (_k, e) => {
    if (e.state !== "success") return;
    const m = computeRenderRowMetrics(flatten(e.rows ?? []), h);
    detailDelta += m.totalHeight - m.heights.length * ROW_HEIGHT;
  });
  const scrollHeight = Math.max(0, totalRows * ROW_HEIGHT + detailDelta);
  // Pixel window over the full projected height list (linear scan, independent of the Fenwick).
  const overrides = new Map<number, number>();
  let walkDelta = 0;
  for (const entry of rowCache.entriesByStartIndex(KEY)) {
    if (entry.state !== "success") continue;
    const rr = flatten(entry.rows ?? []);
    if (rr.length === 0) continue;
    rr.forEach((row, i) => {
      const height = h(row);
      if (height !== ROW_HEIGHT) overrides.set(entry.startIndex + walkDelta + i, height);
    });
    walkDelta += rr.length - entry.length;
  }
  const offsetOf = (i: number): number => {
    let top = i * ROW_HEIGHT;
    for (const [k, height] of overrides) if (k < i) top += height - ROW_HEIGHT;
    return top;
  };
  const { containerHeight } = snap.viewport;
  const scrollTop = Math.min(snap.viewport.scrollTop, Math.max(0, scrollHeight - containerHeight));
  let firstVisible = 0;
  while (firstVisible < totalRows - 1 && offsetOf(firstVisible + 1) <= scrollTop) firstVisible += 1;
  let lastVisible = firstVisible;
  while (lastVisible < totalRows - 1 && offsetOf(lastVisible + 1) < scrollTop + containerHeight) {
    lastVisible += 1;
  }
  const visible = {
    firstIndex: Math.max(0, firstVisible - 10),
    lastIndex: Math.min(totalRows - 1, lastVisible + 10),
  };
  const ids: string[] = [];
  let cursor = visible.firstIndex;
  let idxDelta = 0;
  let hDelta = 0;
  let startOffset = visible.firstIndex * ROW_HEIGHT;
  for (const entry of rowCache.entriesByStartIndex(KEY)) {
    if (entry.state !== "success") continue;
    const rr = flatten(entry.rows ?? []);
    if (rr.length === 0) continue;
    const start = entry.startIndex + idxDelta;
    const top = entry.startIndex * ROW_HEIGHT + hDelta;
    const m = computeRenderRowMetrics(rr, h);
    const end = start + rr.length - 1;
    idxDelta += rr.length - entry.length;
    hDelta += m.totalHeight - entry.length * ROW_HEIGHT;
    if (end < cursor) continue;
    if (start > visible.lastIndex) break;
    if (start > cursor && ids.length === 0) startOffset = offsetOf(cursor);
    while (cursor < start) {
      ids.push(`root#${cursor - (start - entry.startIndex)}`);
      cursor += 1;
    }
    const offset = cursor - start;
    const take = Math.min(end, visible.lastIndex) - cursor + 1;
    if (take <= 0) continue;
    if (ids.length === 0) startOffset = top + (m.offsets[offset] ?? 0);
    ids.push(...rr.slice(offset, offset + take).map(getRenderRowId));
    cursor += take;
    if (cursor > visible.lastIndex) break;
  }
  if (ids.length === 0) {
    return { rowIdByIndex: [], rowsStartIndex: 0, rowsStartOffset: 0, scrollHeight };
  }
  return {
    rowIdByIndex: ids,
    rowsStartIndex: visible.firstIndex,
    rowsStartOffset: startOffset,
    scrollHeight,
  };
};

const makeProjection = (ctx: ReturnType<typeof setup>, snapRef: { current: GridSnapshot<Row> }) => {
  const { rowCache, measured, total } = ctx;
  const cache: BlockCacheView<Row> = {
    entries: (k) => rowCache.entriesByStartIndex(k),
    forEach: (k, cb) => rowCache.forEach(k, cb),
    loadedRowCount: (k) => rowCache.loadedRowCount(k),
    locate: () => [],
    writeRow: () => false,
    applyStructural: () => ({ invalidatedRangeKeys: [] }),
    clear: (k) => rowCache.clear(k),
  };
  const virtualizer = createVirtualizer({ rowHeight: ROW_HEIGHT, viewportHeight: 640 });
  const projection = createProjection<Row>({
    ctx: {
      capabilities: () => ({ totalCount: "exact", pinnedRows: false }) as AdapterCapabilities,
      getRowId: (r) => r.id,
      events: createGridEventChannels<Row>(),
    },
    cache,
    query: { rowKey: () => KEY, isGrouped: () => false },
    fetch: {
      plannerMode: "random-access",
      totals: () => ({ estimated: total }),
      groupedTotal: () => undefined,
    },
    groups: {} as GroupedRows<Row>,
    children: {
      active: () => false,
      version: () => 0,
      info: () => undefined,
      find: () => undefined,
      expanded: () => new Set<string>(),
    } as Partial<ChildRows<Row>> as ChildRows<Row>,
    heights: { heightOf: heightOf(measured), version: () => 0, deleteMeasured: () => {} },
    viewport: {
      withLive: (s) => s,
      clearPending: () => {},
      rowHeight: () => ROW_HEIGHT,
      frame(viewport, count, overrides) {
        virtualizer.setCount(count);
        virtualizer.setOverrides(overrides);
        virtualizer.setViewportHeight(viewport.containerHeight);
        virtualizer.setScrollTop(viewport.scrollTop);
        return { viewport, window: virtualizer.window(10) };
      },
    },
    store: {
      getSnapshot: () => snapRef.current,
      update: (u) => {
        snapRef.current = u(snapRef.current);
      },
    },
    detailRowsEnabled: true,
    prefetchRows: 50,
    overscanRows: 10,
    initialExpandedDetail: ctx.expandedDetail,
    isDestroyed: () => false,
  });
  projection.refresh();
  return projection;
};

const baseSnapshot = (scrollTop: number): GridSnapshot<Row> => ({
  queryState: { kind: "loading", viewQueryKey: KEY },
  rows: [],
  rowsStartIndex: 0,
  rowsStartOffset: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: { scrollTop, scrollLeft: 0, containerHeight: 640, containerWidth: 0, rowHeight: 32 },
  columnLayout: {} as never,
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set<string>() },
});

describe("createProjection (differential vs the pre-extraction projectVisibleRange)", () => {
  it("projects the same window, offsets and extent across random caches and scroll positions", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const ctx = setup(seed);
      const snapRef = { current: baseSnapshot(0) };
      const projection = makeProjection(ctx, snapRef);
      for (let step = 0; step < 25; step += 1) {
        const scrollTop = Math.floor(ctx.random() * 2000 * ROW_HEIGHT);
        const snap = baseSnapshot(scrollTop);
        const actual = projection.project(snap);
        const expected = oracle(ctx, snap);
        expect(
          {
            rowIdByIndex: actual.rowIdByIndex,
            rowsStartIndex: actual.rowsStartIndex,
            rowsStartOffset: actual.rowsStartOffset,
            scrollHeight: actual.scrollHeight,
          },
          `seed ${seed} scrollTop ${scrollTop}`,
        ).toEqual(expected);
        expect(actual.totalCount).toBe(ctx.total);
      }
    }
  });

  it("reuses the snapshot when the projected window is unchanged", () => {
    const ctx = setup(7);
    const snapRef = { current: baseSnapshot(0) };
    const projection = makeProjection(ctx, snapRef);
    const first = projection.project(baseSnapshot(320));
    expect(projection.project(first)).toBe(first);
  });

  it("indexOf agrees with the projected order of all()", () => {
    const ctx = setup(3);
    const snapRef = { current: baseSnapshot(0) };
    const projection = makeProjection(ctx, snapRef);
    const loaded = projection.all();
    const target = loaded[Math.floor(loaded.length / 2)]!;
    const index = projection.indexOf(target.rowId)!;
    // Window the target in by pixel and find it at its projected index.
    let found: string | undefined;
    for (let scrollTop = index * ROW_HEIGHT; found === undefined; scrollTop += 320) {
      const snap = projection.project(baseSnapshot(scrollTop));
      if (snap.rowsStartIndex > index) break;
      const at = index - snap.rowsStartIndex;
      if (snap.rowIdByIndex.length > at) found = snap.rowIdByIndex[at];
    }
    expect(found).toBe(target.rowId);
    expect(projection.renderRow(target.rowId)).toBe(target);
  });
});
