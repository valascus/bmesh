import { Sel } from "../selection/sel";
import { describe, expect, it } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { createGridEventChannels } from "../grid/internal/events";
import type { BlockCacheView } from "../grid/internal/seams";
import type { GridSnapshot } from "../grid/grid-snapshot";
import {
  computeRenderRowMetrics,
  getRenderRowId,
  insertDetailRows,
  type RenderRow,
} from "../grid/render-row";
import { createBlockCacheCore } from "../fetch/block-cache";
import { createVirtualizer } from "../virtualizer/virtualizer";
import { createProjection, reuseProjection, type ProjectionDeps } from "./projection";

interface Row {
  id: string;
}

const KEY = "view";
const ROW_HEIGHT = 32;
const DETAIL_HEIGHT = 96;
const BLOCK = 50;

/** Seeded LCG so failures reproduce. */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

const setup = (seed: number) => {
  const random = rng(seed);
  const cache = createBlockCacheCore<Row>({
    policy: { maxBlocks: 100 },
    retained: () => false,
    getRowId: (r) => r.id,
  });
  const blockSize = BLOCK;
  const total = 2000;
  // Load a random subset of blocks (gaps included).
  for (let offset = 0; offset < total; offset += blockSize) {
    if (random() < 0.4) continue;
    const rows = Array.from({ length: blockSize }, (_, i) => ({ id: `r${offset + i}` }));
    const key = { queryKey: KEY, scope: "root" as const, blockIndex: offset / blockSize };
    cache.request(key, 1);
    cache.resolve(key, 1, rows, offset);
  }
  const loadedIds = cache.blocks(KEY).flatMap((block) => block.ids);
  const expandedDetail = loadedIds.filter(() => random() < 0.05);
  const measured = new Map<string, number>();
  for (const id of expandedDetail) {
    if (random() < 0.5) measured.set(`detail:${id}`, 40 + Math.floor(random() * 200));
  }
  return { cache, expandedDetail, measured, total, random };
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
  const { cache, expandedDetail, measured, total } = ctx;
  const h = heightOf(measured);
  const flatten = (rows: readonly Row[]) =>
    insertDetailRows(
      rows.map((row): RenderRow<Row> => ({ kind: "data", rowId: row.id, row })),
      new Set(expandedDetail),
    );
  const loadedIds = new Set(cache.blocks(KEY).flatMap((block) => block.ids));
  const totalRows = total + expandedDetail.filter((id) => loadedIds.has(id)).length;
  let detailDelta = 0;
  for (const block of cache.blocks(KEY)) {
    const m = computeRenderRowMetrics(flatten(block.rows), h);
    detailDelta += m.totalHeight - m.heights.length * ROW_HEIGHT;
  }
  const scrollHeight = Math.max(0, totalRows * ROW_HEIGHT + detailDelta);
  // Pixel window over the full projected height list (linear scan, independent of the Fenwick).
  const overrides = new Map<number, number>();
  let walkDelta = 0;
  for (const entry of cache.blocks(KEY)) {
    const rr = flatten(entry.rows);
    if (rr.length === 0) continue;
    rr.forEach((row, i) => {
      const height = h(row);
      if (height !== ROW_HEIGHT) overrides.set(entry.start + walkDelta + i, height);
    });
    walkDelta += rr.length - entry.rows.length;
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
  for (const entry of cache.blocks(KEY)) {
    const rr = flatten(entry.rows);
    if (rr.length === 0) continue;
    const start = entry.start + idxDelta;
    const top = entry.start * ROW_HEIGHT + hDelta;
    const m = computeRenderRowMetrics(rr, h);
    const end = start + rr.length - 1;
    idxDelta += rr.length - entry.rows.length;
    hDelta += m.totalHeight - entry.rows.length * ROW_HEIGHT;
    if (end < cursor) continue;
    if (start > visible.lastIndex) break;
    if (start > cursor && ids.length === 0) startOffset = offsetOf(cursor);
    while (cursor < start) {
      ids.push(`root#${cursor - (start - entry.start)}`);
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
  const { measured, total } = ctx;
  const cache: BlockCacheView<Row> = {
    blocks: () => ctx.cache.blocks(KEY),
    stateAt: (offset) =>
      ctx.cache.stateOf({
        queryKey: KEY,
        scope: "root",
        blockIndex: Math.floor(offset / BLOCK),
      }),
    locate: (rowId) => ctx.cache.locate(rowId),
    row: (rowId) => ctx.cache.row(rowId),
    writeRow: (rowId, row) => ctx.cache.writeRow(rowId, row),
  };
  const virtualizer = createVirtualizer({ rowHeight: ROW_HEIGHT, viewportHeight: 640 });
  const projection = createProjection<Row>({
    ctx: {
      capabilities: () => ({ totalCount: "exact", pinnedRows: false }) as AdapterCapabilities,
      events: createGridEventChannels<Row>(),
    },
    cache,
    query: { rowKey: () => KEY, isGrouped: () => false },
    fetch: {
      totals: () => ({ known: total, reached: total }),
      hasData: () => true,
      groupedTotal: () => undefined,
      matches: () => ({ count: total }),
    },
    groups: {} as ProjectionDeps<Row>["groups"],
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
    initialExpandedDetail: ctx.expandedDetail,
    isDestroyed: () => false,
  });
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
  selection: Sel.fromIds([]),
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

  it("indexOf agrees with the place where a row is drawn", () => {
    const ctx = setup(3);
    const snapRef = { current: baseSnapshot(0) };
    const projection = makeProjection(ctx, snapRef);
    const loaded = projection.api.getLoadedRowIds();
    const target = loaded[Math.floor(loaded.length / 2)]!;
    const index = projection.indexOf(target)!;
    // Window the target in by pixel and find it at its projected index.
    let found: string | undefined;
    for (let scrollTop = index * ROW_HEIGHT; found === undefined; scrollTop += 320) {
      const snap = projection.project(baseSnapshot(scrollTop));
      if (snap.rowsStartIndex > index) break;
      const at = index - snap.rowsStartIndex;
      if (snap.rowIdByIndex.length > at) found = snap.rowIdByIndex[at];
    }
    expect(found).toBe(target);
    expect(projection.renderRow(target)?.rowId).toBe(target);
  });
});

it("T-VZ-18 a row that got as much higher as another one got lower is no unchanged window", () => {
  const rows = ["a", "b", "c"].map((rowId) => ({ kind: "data", rowId, row: { id: rowId } }));
  const snapshot = (heights: readonly number[]) =>
    ({
      rows,
      renderRowMetrics: {
        heights,
        offsets: [0, heights[0]!, heights[0]! + heights[1]!],
        totalHeight: 180,
      },
    }) as unknown as Parameters<typeof reuseProjection>[0];
  const before = snapshot([100, 50, 30]);
  const after = reuseProjection(before, snapshot([50, 100, 30]));
  expect(after.renderRowMetrics?.offsets).toEqual([0, 50, 150]);
  expect(reuseProjection(before, snapshot([100, 50, 30])).renderRowMetrics).toBe(
    before.renderRowMetrics,
  );
});
