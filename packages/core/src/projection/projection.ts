/**
 * Projection (phase P1 §1 projection/projection.ts, stream a): turns the cached blocks into
 * render rows and the published window.
 *
 * Owns the pinned bands, the per-block flatten memo, the rows held on screen by a reset, the detail
 * expansion, the scroll-extent and logical-total helpers and the window projection. Pixel offsets
 * come from the Virtualizer through the viewport controller (stream c): the projection supplies
 * the row count and the height overrides and takes the rows of the returned window.
 *
 * Memo keying: the block object, its `version` (bumped by every write to its rows) and the detail
 * expansion array. A row is looked up through the cache's patch map, so there is one copy of it.
 *
 * Grouped views have no such blocks: every read goes to the group tree's index space (`groups`), which
 * also places the detail rows and the slots that are not loaded.
 */
import type { GetRowsResponse } from "../adapter/adapter";
import type { Block } from "../fetch/block-cache";
import { destroyedErr, err, gridError, ok } from "../adapter/errors";
import type { InternalGridApi } from "../grid/internal-grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { sameItems, uniqueStrings } from "../grid/internal/equality";
import type {
  ApiFragment,
  BlockCacheView,
  FetchScheduler,
  GridContext,
  GroupedRows,
  Projection,
  QueryController,
  VirtualWindow,
} from "../grid/internal/seams";
import type { ChildRows } from "../rows/child-rows-model";
import { refuses } from "../grid/internal/missing-option";
import { goneElsewhere } from "./gone-elsewhere";
import type { RangeRow } from "../selection/range-corners";
import {
  computeRenderRowMetrics,
  getDetailRowId,
  getRenderRowId,
  insertDetailRows,
  type RenderRow,
  type RenderRowMetrics,
} from "../grid/render-row";
import type { ViewportState, VisibleRange } from "../grid/viewport";

export type ProjectionApiKeys =
  | "getRow"
  | "getRenderRow"
  | "getLoadedRows"
  | "getLoadedRowIds"
  | "_displayRows"
  | "toggleDetail"
  | "setDetailExpansion";

export interface ProjectionDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "capabilities" | "events" | "deferred">;
  readonly cache: BlockCacheView<TRow>;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "isGrouped">;
  readonly fetch: Pick<FetchScheduler<TRow>, "totals" | "hasData"> & {
    groupedTotal(): number | undefined;
    matches(): { readonly count: number | undefined };
  };
  readonly groups: GroupedRows<TRow> & {
    readonly api: Pick<InternalGridApi<TRow>, "_parentGroupId">;
  };
  readonly children?: ChildRows<TRow> | undefined;
  /** Measured render-row heights (the viewport controller's `HeightModel`). */
  readonly heights: {
    heightOf(row: RenderRow<TRow>): number;
    version(): number;
    deleteMeasured(rowId: string): void;
  };
  /** The viewport controller: live scroll offsets, the base row height and the window. */
  readonly viewport: {
    withLive(snap: GridSnapshot<TRow>): GridSnapshot<TRow>;
    clearPending(): void;
    rowHeight(): number;
    frame(
      viewport: ViewportState,
      count: number,
      overrides: ReadonlyMap<number, number>,
    ): { viewport: ViewportState; window: VirtualWindow };
  };
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  };
  readonly detailRowsEnabled: boolean;
  readonly prefetchRows: number;
  readonly pinnedTop?: readonly TRow[] | undefined;
  readonly pinnedBottom?: readonly TRow[] | undefined;
  readonly initialExpandedDetail?: readonly string[] | undefined;
  isDestroyed(): boolean;
}

export interface LegacyProjection<TRow>
  extends Projection<TRow>, ApiFragment<TRow, ProjectionApiKeys> {
  /** Projects the visible window into `snap` (today's `projectVisibleRange`). */
  project(snap: GridSnapshot<TRow>): GridSnapshot<TRow>;
  /** The published window. */
  window(): readonly RenderRow<TRow>[];
  /** `store.update(project)`. */
  republish(): void;
  /** Rows the scroll extent covers; `provisional` reserves rows for the first visible request. */
  scrollExtent(snap: GridSnapshot<TRow>, opts?: { provisional?: boolean }): number;
  /** A live value for a row of a group, or one that a reset held on screen; the changed row. */
  patchRow(rowId: string, patch: (row: TRow) => TRow): TRow | undefined;
  /** New rows are about to be published: the ones a reset held on screen are let go. */
  settle(): void;
  /** Rows the scroll extent covers and the height overrides, for the viewport controller. */
  geometry(snap: GridSnapshot<TRow>): { count: number; overrides: ReadonlyMap<number, number> };
  /**
   * The row that keeps its place in pixels when the list changes (INV-24): where it was drawn, and where it is
   * now. `first` and `last` are on screen. Undefined when the offset stays, as across a query change.
   */
  steadyRow(first: number, last: number): readonly [before: number, now: number] | undefined;
  /** The loaded rows in these places, and how many places have a detail row or a line. */
  rowsIn(first: number, last: number): { readonly rows: RangeRow[]; readonly under: number };
  /** An index range of a flat view as server offsets, when child rows sit between the rows. */
  serverRange(range: VisibleRange): VisibleRange;
  pinnedTop(): readonly TRow[];
  pinnedBottom(): readonly TRow[];
  /** The app's pinned rows, around those of the adapter. */
  setAppPinned(top: readonly TRow[] | undefined, bottom: readonly TRow[] | undefined): void;
  hasRow(rowId: string): boolean;
  expandedDetail(): readonly string[];
  /** Silent replace (applyState emits); drops measured heights of collapsed details. */
  assignExpandedDetail(ids: readonly string[]): readonly string[];
  /** A row was deleted: drop its detail expansion and measured detail height. */
  onRowDeleted(rowId: string): void;
}

const DETAIL = getDetailRowId("");

/**
 * Where a row is drawn: its index; its place among the rows of the list, without detail and child rows; and the row
 * of the list that it is, or belongs to. Detail and child rows have the place of their row: opening them moves
 * nothing in the list.
 */
type Place = readonly [index: number, place: number, own: string];

interface EntryProjection<TRow> {
  version: number;
  expandedDetail: readonly string[];
  childVersion: number | undefined;
  renderRows: RenderRow<TRow>[];
  metricsVersion: number;
  metrics: RenderRowMetrics | undefined;
}

/** What a projection writes besides the rows. */
const SHOWN = [
  "viewport",
  "rowsStartIndex",
  "rowsStartOffset",
  "scrollHeight",
  "totalCount",
  "renderRowMetrics",
  "pinnedTop",
  "pinnedBottom",
] as const;

/**
 * Keeps the previous snapshot's arrays (and the snapshot itself) when the projected window is
 * unchanged, so subscribers selecting `rows` see the same identity and React does not commit.
 */
export const reuseProjection = <TRow>(
  snap: GridSnapshot<TRow>,
  next: GridSnapshot<TRow>,
): GridSnapshot<TRow> => {
  if (!sameItems(snap.rows, next.rows)) return next;
  const reused: GridSnapshot<TRow> = {
    ...next,
    rows: snap.rows,
    rowIdByIndex: snap.rowIdByIndex,
    // Each height: one row can grow by what another one lost.
    ...(snap.renderRowMetrics &&
      sameItems(snap.renderRowMetrics.heights, next.renderRowMetrics?.heights ?? []) && {
        renderRowMetrics: snap.renderRowMetrics,
      }),
  };
  return SHOWN.every((part) => reused[part] === snap[part]) ? snap : reused;
};

/** Joins two pinned bands; the same bands give the same array. */
const createBandJoin = <TRow>() => {
  let from: readonly (readonly TRow[])[] = [];
  let joined: readonly TRow[] = [];
  return (first: readonly TRow[], second: readonly TRow[]): readonly TRow[] => {
    if (from[0] !== first || from[1] !== second) {
      from = [first, second];
      joined = first.length === 0 ? second : second.length === 0 ? first : [...first, ...second];
    }
    return joined;
  };
};

export const createProjection = <TRow>(deps: ProjectionDeps<TRow>): LegacyProjection<TRow> => {
  const { ctx, cache, query, fetch, heights, detailRowsEnabled, children } = deps;

  // ─── pinned bands ────────────────────────────────────────────────────────────
  // The app's own, around those of the adapter. Replaced, never mutated.
  let staticPinnedTop = [...(deps.pinnedTop ?? [])];
  let staticPinnedBottom = [...(deps.pinnedBottom ?? [])];
  let adapterPinnedTop: readonly TRow[] = [];
  let adapterPinnedBottom: readonly TRow[] = [];
  const joinTop = createBandJoin<TRow>();
  const joinBottom = createBandJoin<TRow>();
  const mergedPinnedTop = () => joinTop(staticPinnedTop, adapterPinnedTop);
  const mergedPinnedBottom = () => joinBottom(adapterPinnedBottom, staticPinnedBottom);

  // ─── row maps, detail expansion ──────────────────────────────────────────────
  /**
   * Rows that a reset or a query change left on screen: they stay readable (cells are painted from
   * `getCellValue`) until the new rows are published.
   */
  const held = new Map<string, RenderRow<TRow>>();
  /** Where the focused row was at the last publication. */
  let focusedAt: number | undefined;
  /** The view that the rows on screen belong to. */
  let shownKey: string | undefined;
  /** Where the published rows of a flat view were. */
  let shown: ReadonlyMap<string, Place> = new Map();
  let expandedDetail = uniqueStrings(deps.initialExpandedDetail ?? []);
  /** The grouped index space with the current detail rows placed in it. */
  const groups = (): GroupedRows<TRow> => {
    if (detailRowsEnabled) deps.groups.setDetails(expandedDetail);
    return deps.groups;
  };
  /** Where a data row, or the parent of a detail row or a child row, is loaded. */
  const locate = (rowId: string) =>
    cache.locate(rowId).at(-1) ??
    cache
      .locate(
        rowId.startsWith(DETAIL) ? rowId.slice(DETAIL.length) : (children?.parentOf(rowId) ?? ""),
      )
      .at(-1);
  const rowOf = (rowId: string): TRow | undefined => {
    const row =
      (query.isGrouped() ? groups().row(rowId) : cache.row(rowId)) ?? children?.row(rowId);
    if (row !== undefined || held.size === 0) return row;
    const kept = held.get(rowId);
    return kept?.kind === "data" || kept?.kind === "child" ? kept.row : undefined;
  };
  const renderRowOf = (rowId: string): RenderRow<TRow> | undefined => {
    if (query.isGrouped()) return groups().renderRow(rowId) ?? held.get(rowId);
    const at = locate(rowId);
    return (
      children?.top?.(rowId)?.row ??
      (at && projectBlock(at.block).renderRows.find((row) => getRenderRowId(row) === rowId)) ??
      held.get(rowId)
    );
  };
  const loadedDataRows = () =>
    groups()
      .loaded()
      .flatMap((row) => (row.kind === "data" ? [row] : []));

  const getRenderRowMetrics = (rows: readonly RenderRow<TRow>[]) =>
    computeRenderRowMetrics(rows, heights.heightOf);

  /**
   * Projection memo (council item 4): a block's flattened render rows and metrics are reused until
   * something they depend on changes — its rows, the detail expansion array (replaced, never
   * mutated), or measured detail heights. Rows that did not change keep their render row.
   */
  const entryProjections = new WeakMap<object, EntryProjection<TRow>>();
  const projectBlock = (block: Block<TRow>): EntryProjection<TRow> => {
    const cached = entryProjections.get(block);
    const childVersion = children?.version();
    if (
      cached?.version === block.version &&
      cached.expandedDetail === expandedDetail &&
      cached.childVersion === childVersion
    ) {
      return cached;
    }
    const known = new Map<unknown, RenderRow<TRow>>();
    for (const row of cached?.renderRows ?? []) if (row.kind === "data") known.set(row.row, row);
    const bodyRows = block.rows.map((row, i): RenderRow<TRow> => {
      const same = known.get(row);
      // An app can write a new id into the row that it has.
      return same?.rowId === block.ids[i] ? same! : { kind: "data", rowId: block.ids[i]!, row };
    });
    const renderRows = detailRowsEnabled
      ? insertDetailRows(bodyRows, new Set(expandedDetail))
      : bodyRows;
    const projected: EntryProjection<TRow> = {
      version: block.version,
      expandedDetail,
      childVersion,
      renderRows: children?.place(renderRows, block.start) ?? renderRows,
      metricsVersion: -1,
      metrics: undefined,
    };
    entryProjections.set(block, projected);
    return projected;
  };
  const getBlockMetrics = (block: Block<TRow>): RenderRowMetrics => {
    const projected = projectBlock(block);
    if (projected.metrics === undefined || projected.metricsVersion !== heights.version()) {
      projected.metrics = getRenderRowMetrics(projected.renderRows);
      projected.metricsVersion = heights.version();
    }
    return projected.metrics;
  };

  // ─── extents ─────────────────────────────────────────────────────────────────
  /** Detail and child rows of loaded parents. */
  const extraRowCount = (): number => {
    if (expandedDetail.length === 0 && !children?.active()) return 0;
    let count = 0;
    for (const block of cache.blocks()) {
      count += projectBlock(block).renderRows.length - block.rows.length;
    }
    return count;
  };
  const scrollExtent = (snap: GridSnapshot<TRow>, opts?: { provisional?: boolean }): number => {
    const provisionalRowsNeeded = (): number =>
      Math.ceil(
        (snap.viewport.scrollTop + snap.viewport.containerHeight) / snap.viewport.rowHeight,
      ) + deps.prefetchRows;
    if (query.isGrouped()) {
      // Unloaded slots are part of the group tree's size; before its first answer, provision.
      const rows = groups();
      return opts?.provisional && !rows.hasRoot() ? provisionalRowsNeeded() : rows.size();
    }
    const { known, reached } = fetch.totals();
    const extent = known ?? reached;
    if (opts?.provisional && known === undefined) {
      return Math.max(extent, provisionalRowsNeeded());
    }
    return extent + extraRowCount();
  };
  const logicalTotal = (): number | undefined => {
    if (ctx.capabilities().totalCount === "none") return undefined;
    if (query.isGrouped()) {
      // The logical count is the adapter's leaf totalCount (T0.9), not the projected
      // group-row count. Selection counts target leaf rows.
      const known = fetch.groupedTotal() ?? groups().size();
      return known > 0 ? known : undefined;
    }
    const { known, reached } = fetch.totals();
    return (known === undefined ? reached : fetch.matches().count) || undefined;
  };
  // ─── window ──────────────────────────────────────────────────────────────────
  /**
   * Walks the loaded blocks in row order and calls `visit` with each one's projected
   * (detail-inclusive) start index; a block's start is shifted by the render rows inserted before
   * it. `visit` returns `false` to stop.
   */
  const walkBlocks = (
    visit: (block: Block<TRow>, rows: RenderRow<TRow>[], start: number) => boolean | void,
  ): void => {
    let projectedIndexDelta = 0;
    for (const block of cache.blocks()) {
      const rows = projectBlock(block).renderRows;
      if (visit(block, rows, block.start + projectedIndexDelta) === false) return;
      projectedIndexDelta += rows.length - block.rows.length;
    }
  };

  const isOldCopy = (block: Block<TRow>, rowId: string): boolean => {
    const copies = cache.locate(rowId);
    // A row on top is not of this block, so it is no copy.
    return copies.at(-1)?.block.key !== block.key && block.ids.includes(rowId);
  };
  const ownerOf = (row: RenderRow<TRow>): string =>
    "parentRowId" in row ? row.parentRowId : getRenderRowId(row);
  /** Where these rows are drawn now, of a flat view. Nothing is listed but the rows of their blocks. */
  const placesOf = (rowIds: readonly string[]): ReadonlyMap<string, Place> => {
    const places = new Map<string, Place>();
    // Nothing is drawn but what the blocks have.
    const isPlain = expandedDetail.length === 0 && !children?.active();
    const blocks = new Set<Block<TRow>>();
    for (const own of rowIds) {
      const at = locate(own);
      if (!at) continue;
      blocks.add(at.block);
      const index = at.block.start + at.index;
      if (isPlain) places.set(own, [index, index, own]);
    }
    if (isPlain) return places;
    let extra = 0;
    walkBlocks((block, rows, start) => {
      // What is open in other blocks is the same for every row on screen, and says nothing of one of them.
      if (!blocks.has(block)) return;
      rows.forEach((row, i) => {
        if (row.kind !== "data") extra += 1;
        const rowId = getRenderRowId(row);
        const own = ownerOf(row);
        if (places.has(rowId) || isOldCopy(block, own)) return;
        places.set(rowId, [start + i, start + i - extra, own]);
      });
    });
    return places;
  };

  // One object per slot and state, so an unchanged window keeps its row identities.
  const placeholders = new Map<string, RenderRow<TRow>>();
  const placeholderAt = (offset: number | string, state: "loading" | "error"): RenderRow<TRow> => {
    const key = `${state}#${offset}`;
    let row = placeholders.get(key);
    if (!row) {
      if (placeholders.size >= 1_000) placeholders.clear();
      row = { kind: "placeholder", rowId: `root#${offset}`, level: 0, state };
      placeholders.set(key, row);
    }
    return row;
  };
  /**
   * The projected rows in `[firstIndex, lastIndex]`. On a flat view a hole before
   * loaded rows (a failed block, or one in flight) is filled with placeholder rows, so it never
   * hides the rows after it (INV-15). A hole at the end, or a window with no loaded row, adds
   * nothing.
   */
  const windowRows = (window: Pick<VirtualWindow, "firstIndex" | "lastIndex">) => {
    const rows: RenderRow<TRow>[] = [];
    const rowIds: string[] = [];
    if (query.isGrouped()) {
      const source = groups();
      for (let i = window.firstIndex; i <= window.lastIndex; i += 1) {
        const row = source.rowAt(i);
        if (row === undefined) break;
        rows.push(row);
        rowIds.push(row.rowId);
      }
      return { rows, rowIds };
    }
    const seen = new Set<string>();
    let cursor = window.firstIndex;
    walkBlocks((block, entryRows, start) => {
      const end = start + entryRows.length - 1;
      if (end < cursor) return true;
      if (start > cursor) {
        if (start > window.lastIndex) return false;
        // Detail rows before the hole shift projected indices away from server offsets.
        const shift = start - block.start;
        for (; cursor < start; cursor += 1) {
          const offset = cursor - shift;
          const hole = placeholderAt(
            offset,
            cache.stateAt(offset) === "error" ? "error" : "loading",
          );
          rows.push(hole);
          rowIds.push(hole.rowId);
        }
      }
      const take = Math.min(end, window.lastIndex) - cursor + 1;
      if (take <= 0) return true;
      const offset = cursor - start;
      // A block that is not up to date can have a row more than once: each place has a slot of its own.
      let last = -1;
      for (let i = offset; i < offset + take; i += 1) {
        let row = entryRows[i]!;
        // A row shows once: where it landed last, until the other block is read again.
        const own = ownerOf(row);
        if (seen.has(getRenderRowId(row)) || isOldCopy(block, own)) {
          const isLine = "parentRowId" in row;
          last = block.ids.indexOf(own, isLine ? last : last + 1);
          const slot = block.start + last;
          // One id per slot: the rows under a row have ids of their own.
          row = placeholderAt(isLine ? `${slot}:${row.rowId}` : slot, "loading");
        }
        const rowId = getRenderRowId(row);
        seen.add(rowId);
        rows.push(row);
        rowIds.push(rowId);
      }
      cursor += take;
      return cursor <= window.lastIndex;
    });
    return { rows, rowIds };
  };

  const EMPTY_OVERRIDES: ReadonlyMap<number, number> = new Map();
  /** Projected index → height of every loaded row whose height differs from the base height. */
  const heightOverrides = (): ReadonlyMap<number, number> => {
    if (!detailRowsEnabled) return EMPTY_OVERRIDES;
    const rowHeight = deps.viewport.rowHeight();
    const overrides = new Map<number, number>();
    if (query.isGrouped()) {
      const source = groups();
      for (const parentId of expandedDetail) {
        const index = source.indexOf(getDetailRowId(parentId));
        const row = index === undefined ? undefined : source.rowAt(index);
        if (row?.kind === "detail") overrides.set(index!, heights.heightOf(row));
      }
      return overrides.size === 0 ? EMPTY_OVERRIDES : overrides;
    }
    walkBlocks((block, rows, start) => {
      const metrics = getBlockMetrics(block);
      if (metrics.totalHeight === rows.length * rowHeight) return true;
      metrics.heights.forEach((h, i) => {
        if (h !== rowHeight) overrides.set(start + i, h);
      });
      return true;
    });
    return overrides.size === 0 ? EMPTY_OVERRIDES : overrides;
  };

  const indexOf = (rowId: string): number | undefined => {
    if (query.isGrouped()) return groups().indexOf(rowId);
    let found = children?.top?.(rowId)?.index;
    const at = locate(rowId);
    if (!at || found !== undefined) return found;
    walkBlocks((block, rows, start) => {
      if (block.key !== at.block.key) return true;
      const local = rows.findIndex((row) => getRenderRowId(row) === rowId);
      if (local !== -1) found = start + local;
      return false;
    });
    return found;
  };

  const buildWindow = (
    current: GridSnapshot<TRow>,
    snap: GridSnapshot<TRow>,
    window: VirtualWindow,
  ): GridSnapshot<TRow> => {
    const logicalTotalCount = logicalTotal();
    const walk = windowRows(window);
    const empty = walk.rows.length === 0;
    const next: GridSnapshot<TRow> = {
      ...snap,
      rows: walk.rows,
      rowsStartIndex: empty ? 0 : window.firstIndex,
      rowsStartOffset: empty ? 0 : window.startOffset,
      scrollHeight: window.scrollHeight,
      rowIdByIndex: walk.rowIds,
      renderRowMetrics: getRenderRowMetrics(walk.rows),
      pinnedTop: mergedPinnedTop(),
      pinnedBottom: mergedPinnedBottom(),
    };
    if (logicalTotalCount !== undefined) next.totalCount = logicalTotalCount;
    else delete (next as { totalCount?: number }).totalCount;
    if (!query.isGrouped()) shown = placesOf(walk.rowIds);
    const reused = reuseProjection(current, next);
    // The focused row stays drawn outside the window (INV-12). A far block that lands can move it, and
    // nothing else on screen changes: whoever draws it has to hear.
    const before = focusedAt;
    focusedAt = next.focusedCell && indexOf(next.focusedCell.rowId);
    return reused === current && before !== focusedAt ? { ...current } : reused;
  };

  const project = (current: GridSnapshot<TRow>): GridSnapshot<TRow> => {
    // Publishes the live viewport together with the window (one publication per frame).
    const live = deps.viewport.withLive(current);
    deps.viewport.clearPending();
    // Nothing of this view has landed: what is on screen stays (dimmed) until it does.
    if (current.rows.length > 0 && !(query.isGrouped() ? groups().hasRoot() : fetch.hasData())) {
      return live;
    }
    const { viewport, window } = deps.viewport.frame(
      live.viewport,
      scrollExtent(live),
      heightOverrides(),
    );
    shownKey = query.rowKey();
    const snap = viewport === live.viewport ? live : { ...live, viewport };
    return buildWindow(current, snap, window);
  };

  const republish = (): void => {
    deps.store.update((s) => project(s));
    children?.published();
  };
  const expandDetail = (ids: readonly string[], source: "api" | "state") => {
    const previous = projection.assignExpandedDetail(ids);
    if (sameItems(previous, expandedDetail)) return;
    ctx.events.detailExpansionChange.emit({
      expandedDetail,
      previousExpandedDetail: previous,
      source,
    });
  };
  const detailDisabledErr = refuses("detailRows", "true");

  const loadedFlatIds = (): string[] => uniqueStrings(cache.blocks().flatMap((b) => b.ids));

  const api: Pick<InternalGridApi<TRow>, ProjectionApiKeys> = {
    getRow: rowOf,
    getRenderRow: renderRowOf,
    getLoadedRows: () =>
      query.isGrouped()
        ? loadedDataRows().map((row) => row.row)
        : loadedFlatIds().map((rowId) => cache.row(rowId)!),
    getLoadedRowIds: () =>
      query.isGrouped() ? loadedDataRows().map((row) => row.rowId) : loadedFlatIds(),
    _displayRows: () => ({
      size: () => scrollExtent(deps.store.getSnapshot()),
      indexOf,
      rowAt: (index) => windowRows({ firstIndex: index, lastIndex: index }).rows[0],
    }),
    toggleDetail(rowId) {
      if (deps.isDestroyed()) return destroyedErr();
      if (!detailRowsEnabled) return detailDisabledErr();
      if (rowOf(rowId) === undefined) {
        return err(
          gridError("validation", `toggleDetail: row "${rowId}" is not in the loaded window.`),
        );
      }
      const others = expandedDetail.filter((id) => id !== rowId);
      expandDetail(others.length < expandedDetail.length ? others : [...others, rowId], "api");
      republish();
      return ok(undefined);
    },
    setDetailExpansion(expanded) {
      if (deps.isDestroyed()) return destroyedErr();
      if (!detailRowsEnabled) return detailDisabledErr();
      expandDetail(expanded, "api");
      republish();
      return ok(undefined);
    },
  };

  const projection: LegacyProjection<TRow> = {
    indexOf,
    row: rowOf,
    renderRow: renderRowOf,
    setAdapterPinned(response: GetRowsResponse<TRow>) {
      const isAllowed = ctx.capabilities().pinnedRows;
      const top = [...(response.pinnedTop ?? [])];
      const bottom = [...(response.pinnedBottom ?? [])];
      adapterPinnedTop = isAllowed ? top : [];
      adapterPinnedBottom = isAllowed ? bottom : [];
      if (!isAllowed && top.length + bottom.length > 0) {
        ctx.events.warning.emit({
          kind: "adapter-pinned-rows-unsupported",
          reason: "capability-disabled",
          message: "Adapter returned pinned rows but pinnedRows capability is disabled.",
        });
      }
    },
    project,
    window: () => deps.store.getSnapshot().rows,
    republish,
    scrollExtent,
    settle: () => held.clear(),
    patchRow(rowId, patch) {
      const grouped = deps.groups.patchRow(rowId, patch) ?? children?.patch?.(rowId, patch);
      const kept = held.get(rowId);
      if (kept?.kind !== "data") return grouped;
      const row = patch(kept.row);
      held.set(rowId, { ...kept, row });
      return row;
    },
    geometry: (snap) => ({ count: scrollExtent(snap), overrides: heightOverrides() }),
    steadyRow(first, last) {
      if (shownKey !== query.rowKey()) return undefined;
      const { rowIdByIndex, rowsStartIndex, rows: drawn } = deps.store.getSnapshot();
      const rows = rowIdByIndex
        .map((rowId, i) => [rowId, rowsStartIndex + i] as const)
        .filter(([, old]) => old >= first);
      if (query.isGrouped()) {
        const nowOf = (rowId: string): number | undefined =>
          ctx.deferred?.anchors(rowId) === false ? undefined : indexOf(rowId);
        // The first one that is still there. After a scroll upwards the published rows can start below the screen.
        let now: number | undefined;
        const found =
          rowsStartIndex > last
            ? undefined
            : rows.find(([rowId]) => (now = nowOf(rowId)) !== undefined);
        // A frame without a change ends here.
        if (!found || now === found[1]) return found && [found[1], found[1]];
        // Or it went elsewhere by itself: then the first one on screen that did not.
        const gone = goneElsewhere(
          drawn,
          (rowId) =>
            nowOf(rowId) === undefined
              ? undefined
              : (deps.groups.renderRow(rowId) as { readonly posInSet?: number }).posInSet,
          deps.groups.api._parentGroupId,
        );
        const [id, was] =
          rows.find(
            ([rowId, old]) =>
              old <= last &&
              !gone.has(ownerOf(drawn[old - rowsStartIndex]!)) &&
              nowOf(rowId) !== undefined,
          ) ?? found;
        return [was, nowOf(id)!];
      }
      // A row can go elsewhere by itself. The view follows only a shift that more than half of the rows that were
      // on screen have, those that are gone counted in, and those that are drawn and in no loaded block, as a held
      // row can be. A place that was still to load is no row.
      const seen = rows.filter(
        ([, old]) => old <= last && drawn[old - rowsStartIndex]!.kind !== "placeholder",
      );
      const was = seen.map(([rowId]): Place => shown.get(rowId) ?? [NaN, NaN, rowId]);
      // Detail and child rows go by their row, also when they were closed.
      const now = placesOf(was.map(([, , own]) => own));
      const shifts = was.map(([, place, own]) => (now.get(own)?.[1] ?? NaN) - place);
      const by = shifts.find(
        (shift) => shifts.filter((each) => each === shift).length * 2 > shifts.length,
      );
      const row = seen.find(([rowId], i) => shifts[i] === by && now.has(rowId));
      return row && [row[1], now.get(row[0])![0]];
    },
    rowsIn(first, last) {
      const rows: RangeRow[] = [];
      let under = 0;
      const add = (row: RenderRow<TRow>, isReady: boolean): void => {
        if (row.kind === "placeholder") return;
        const isUnder = row.kind === "detail" || row.kind === "child";
        if (isUnder) under += 1;
        // Not the detail row, nor a word that the lines are loading: nobody can copy it.
        if (row.kind === "detail" || (row.kind === "child" && row.row === undefined)) return;
        const parentId = isUnder ? ownerOf(row) : undefined;
        rows.push({ rowId: getRenderRowId(row), parentId, isReady });
      };
      if (query.isGrouped()) {
        const source = groups();
        for (const { index, isReady } of source.places()) {
          if (index >= first && index <= last) add(source.rowAt(index)!, isReady);
        }
      } else {
        walkBlocks((block, own, start) => {
          for (let i = Math.max(0, first - start); i < own.length && start + i <= last; i += 1) {
            if (!isOldCopy(block, ownerOf(own[i]!))) add(own[i]!, block.state === "ready");
          }
          return start + own.length <= last;
        });
      }
      return { rows, under };
    },
    serverRange: (range) => children?.serverRange(range, walkBlocks) ?? range,
    pinnedTop: mergedPinnedTop,
    pinnedBottom: mergedPinnedBottom,
    setAppPinned(top, bottom) {
      staticPinnedTop = [...(top ?? [])];
      staticPinnedBottom = [...(bottom ?? [])];
    },
    hasRow: (rowId) => rowOf(rowId) !== undefined,
    expandedDetail: () => expandedDetail,
    assignExpandedDetail(ids) {
      const previous = expandedDetail;
      expandedDetail = uniqueStrings(ids);
      for (const rowId of previous) {
        if (expandedDetail.includes(rowId)) continue;
        heights.deleteMeasured(`detail:${rowId}`);
      }
      return previous;
    },
    onRowDeleted(rowId) {
      children?.heard?.({ kind: "row-delete", rowId });
      if (!expandedDetail.includes(rowId)) return;
      expandDetail(
        expandedDetail.filter((id) => id !== rowId),
        "state",
      );
    },
    reset(kind) {
      // An invalidated view keeps what is on screen until the answer replaces it.
      if (kind !== "invalidate") {
        adapterPinnedTop = [];
        adapterPinnedBottom = [];
      }
      if (kind === "adapter-swap") {
        held.clear();
        return;
      }
      // An invalidated view keeps its rows loaded. Any other reset leaves them on screen only: the
      // values as they were painted, live patches included.
      for (const row of kind === "invalidate" ? [] : deps.store.getSnapshot().rows) {
        if (held.has(row.rowId)) continue;
        if (row.kind !== "data") held.set(row.rowId, row);
        else {
          // The query is the new one already: a row with a level was in a group of the last one.
          const { rowId, level } = row;
          const latest =
            level === undefined
              ? (cache.row(rowId) ?? children?.row(rowId))
              : deps.groups.patchRow(rowId, (own) => own);
          held.set(rowId, { ...row, row: latest ?? row.row });
        }
      }
    },
    api,
  };
  return projection;
};
