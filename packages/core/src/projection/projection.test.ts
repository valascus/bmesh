import { describe, expect, it } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { createGridEventChannels } from "../grid/internal/events";
import type { BlockCacheView } from "../grid/internal/seams";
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
import { computeVisibleRange } from "../grid/viewport";
import { createProjection } from "./projection";

interface Row {
  id: string;
}

const KEY = "view";
const ROW_HEIGHT = 32;
const DETAIL_HEIGHT = 96;
const NO_GROUPS: readonly string[] = [];

/** Seeded LCG so failures reproduce. */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

const setup = (seed: number) => {
  const random = rng(seed);
  const rowCache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 64 });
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

/** The pre-extraction `projectVisibleRange` (create-grid.ts @ P1.0), flat + detail rows. */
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
  const visible = computeVisibleRange(snap.viewport, { totalRows, prefetchRows: 10 });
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
    if (start > cursor) break;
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
  const projection = createProjection<Row>({
    ctx: {
      capabilities: () => ({ totalCount: "exact", pinnedRows: false }) as AdapterCapabilities,
      getRowId: (r) => r.id,
      events: createGridEventChannels<Row>(),
    },
    cache,
    query: { rowKey: () => KEY, isGrouped: () => false },
    fetch: { plannerMode: "random-access", totals: () => ({ estimated: total }) },
    groupTree: { expanded: () => NO_GROUPS, version: () => 0 },
    heights: { heightOf: heightOf(measured), version: () => 0, deleteMeasured: () => {} },
    viewport: { withLive: (s) => s, clearPending: () => {} },
    store: {
      getSnapshot: () => snapRef.current,
      update: (u) => {
        snapRef.current = u(snapRef.current);
      },
    },
    rowHeight: ROW_HEIGHT,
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

  it("resolveScroll and indexOf agree on the projected index", () => {
    const ctx = setup(3);
    const snapRef = { current: baseSnapshot(0) };
    const projection = makeProjection(ctx, snapRef);
    const loaded = projection.all();
    const target = loaded[Math.floor(loaded.length / 2)]!;
    const resolved = projection.resolveScroll(target.rowId)!;
    expect(projection.indexOf(target.rowId)).toBe(resolved.index);
    expect(projection.renderRow(target.rowId)).toBe(target);
  });
});
