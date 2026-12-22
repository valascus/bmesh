/**
 * Projection (phase v2-01 §1 projection/projection.ts, stream a): turns the cached blocks into
 * render rows and the published window.
 *
 * Owns the pinned bands, `rowById`/`renderRowById`, the per-entry flatten memo, the detail
 * expansion, the scroll-extent and logical-total helpers and the window projection. Pixel offsets
 * come from the Virtualizer through the viewport controller (stream c): the projection supplies
 * the row count and the height overrides and takes the rows of the returned window.
 *
 * Memo keying: the entry object, its `version` (bumped in place by `BlockCacheView.writeRow`, b2),
 * the identity of its `rows` array and the detail expansion array.
 *
 * Grouped views have no entries: every read goes to the group tree's index space (`groups`), which
 * also places the detail rows and the slots that are not loaded.
 */
import type { GetRowsResponse } from "../adapter/adapter";
import { err, gridError, ok } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { stringArraysEqual, uniqueStrings } from "../grid/internal/equality";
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
import type { ChildRows } from "../rows/child-rows";
import type { VisibleRange } from "../grid/viewport";
import { computeTotalForScrollExtent } from "../grid/range-planner";
import {
  computeRenderRowMetrics,
  getDetailRowId,
  getRenderRowId,
  insertDetailRows,
  type RenderRow,
  type RenderRowMetrics,
} from "../grid/render-row";
import type { RowCacheEntry } from "../grid/row-cache";
import type { ViewportState } from "../grid/viewport";

type EntryLike<TRow> = {
  rows?: readonly TRow[];
  version?: number;
};

export type ProjectionApiKeys =
  | "getRow"
  | "getRenderRow"
  | "getLoadedRows"
  | "getLoadedRowIds"
  | "getRowRangeIds"
  | "toggleDetail"
  | "setDetailExpansion";

export interface ProjectionDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "capabilities" | "getRowId" | "events">;
  readonly cache: BlockCacheView<TRow>;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "isGrouped">;
  readonly fetch: Pick<FetchScheduler<TRow>, "plannerMode" | "totals"> & {
    groupedTotal(): number | undefined;
  };
  readonly groups: GroupedRows<TRow>;
  readonly children: ChildRows<TRow>;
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
  readonly overscanRows: number;
  readonly pinnedTop?: readonly TRow[] | undefined;
  readonly pinnedBottom?: readonly TRow[] | undefined;
  readonly initialExpandedDetail?: readonly string[] | undefined;
  isDestroyed(): boolean;
}

export interface LegacyProjection<TRow>
  extends Projection<TRow>, ApiFragment<TRow, ProjectionApiKeys> {
  /** Projects the visible window into `snap` (today's `projectVisibleRange`). */
  project(snap: GridSnapshot<TRow>): GridSnapshot<TRow>;
  /** `store.update(project)`. */
  republish(): void;
  /** Rows the scroll extent covers; `provisional` reserves rows for the first visible request. */
  scrollExtent(snap: GridSnapshot<TRow>, opts?: { provisional?: boolean }): number;
  /** Rebuilds `rowById`/`renderRowById` from the cache. */
  refresh(): void;
  /** Rows the scroll extent covers and the height overrides, for the viewport controller. */
  geometry(snap: GridSnapshot<TRow>): { count: number; overrides: ReadonlyMap<number, number> };
  /** Grouped views keep the first visible row in place when rows above it change (INV-24). */
  anchorsByRow(): boolean;
  /** A projected index range without the child rows above it: server offsets (§7.2 slots). */
  serverRange(range: VisibleRange): VisibleRange;
  pinnedTop(): readonly TRow[];
  pinnedBottom(): readonly TRow[];
  hasRow(rowId: string): boolean;
  expandedDetail(): readonly string[];
  /** Silent replace (applyState emits); drops measured heights of collapsed details. */
  assignExpandedDetail(ids: readonly string[]): readonly string[];
  /** A row was deleted: drop its detail expansion and measured detail height. */
  onRowDeleted(rowId: string): void;
}

interface EntryProjection<TRow> {
  version: number;
  rows: readonly TRow[] | undefined;
  expandedDetail: readonly string[];
  childVersion: number;
  renderRows: RenderRow<TRow>[];
  metricsVersion: number;
  metrics: RenderRowMetrics | undefined;
}

const sameRenderRows = <TRow>(
  a: readonly RenderRow<TRow>[],
  b: readonly RenderRow<TRow>[],
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * Keeps the previous snapshot's arrays (and the snapshot itself) when the projected window is
 * unchanged, so subscribers selecting `rows` see the same identity and React does not commit.
 */
export const reuseProjection = <TRow>(
  snap: GridSnapshot<TRow>,
  next: GridSnapshot<TRow>,
): GridSnapshot<TRow> => {
  if (!sameRenderRows(snap.rows, next.rows)) return next;
  const reused: GridSnapshot<TRow> = {
    ...next,
    rows: snap.rows,
    rowIdByIndex: snap.rowIdByIndex,
    ...(snap.renderRowMetrics !== undefined &&
    next.renderRowMetrics !== undefined &&
    snap.renderRowMetrics.totalHeight === next.renderRowMetrics.totalHeight
      ? { renderRowMetrics: snap.renderRowMetrics }
      : {}),
  };
  const unchanged =
    reused.viewport === snap.viewport &&
    reused.rowsStartIndex === snap.rowsStartIndex &&
    reused.rowsStartOffset === snap.rowsStartOffset &&
    reused.scrollHeight === snap.scrollHeight &&
    reused.totalCount === snap.totalCount &&
    reused.renderRowMetrics === snap.renderRowMetrics &&
    reused.pinnedTop === snap.pinnedTop &&
    reused.pinnedBottom === snap.pinnedBottom;
  return unchanged ? snap : reused;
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
  const getRowId = ctx.getRowId;

  // ─── pinned bands ────────────────────────────────────────────────────────────
  const staticPinnedTop = [...(deps.pinnedTop ?? [])];
  const staticPinnedBottom = [...(deps.pinnedBottom ?? [])];
  let adapterPinnedTop: readonly TRow[] = [];
  let adapterPinnedBottom: readonly TRow[] = [];
  const joinTop = createBandJoin<TRow>();
  const joinBottom = createBandJoin<TRow>();
  const mergedPinnedTop = () => joinTop(staticPinnedTop, adapterPinnedTop);
  const mergedPinnedBottom = () => joinBottom(adapterPinnedBottom, staticPinnedBottom);

  // ─── row maps, detail expansion ──────────────────────────────────────────────
  const rowById = new Map<string, TRow>();
  const renderRowById = new Map<string, RenderRow<TRow>>();
  let expandedDetail = uniqueStrings(deps.initialExpandedDetail ?? []);
  /** The grouped index space with the current detail rows placed in it. */
  const groups = (): GroupedRows<TRow> => {
    if (detailRowsEnabled) deps.groups.setDetails(expandedDetail);
    return deps.groups;
  };
  const rowOf = (rowId: string): TRow | undefined =>
    (query.isGrouped() ? groups().row(rowId) : rowById.get(rowId)) ??
    children.find(rowId)?.row.row;
  const renderRowOf = (rowId: string): RenderRow<TRow> | undefined =>
    query.isGrouped() ? groups().renderRow(rowId) : renderRowById.get(rowId);
  const loadedDataRows = () =>
    groups()
      .loaded()
      .flatMap((row) => (row.kind === "data" ? [row] : []));

  const getRenderRowMetrics = (rows: readonly RenderRow<TRow>[]) =>
    computeRenderRowMetrics(rows, heights.heightOf);

  const flattenEntry = (entry: EntryLike<TRow>): RenderRow<TRow>[] => {
    const bodyRows = (entry.rows ?? []).map((row): RenderRow<TRow> => {
      const rowId = getRowId(row);
      const tree = children.info(rowId, row);
      return tree === undefined
        ? { kind: "data", rowId, row }
        : { kind: "data", rowId, row, tree };
    });
    const rows = detailRowsEnabled
      ? insertDetailRows(bodyRows, new Set(expandedDetail))
      : bodyRows;
    if (!children.active()) return rows;
    return rows.flatMap((renderRow) => {
      // A parent's lines follow it (and its detail row).
      const parentId =
        renderRow.kind === "detail"
          ? renderRow.parentRowId
          : renderRow.kind === "data" && !expandedDetail.includes(renderRow.rowId)
            ? renderRow.rowId
            : undefined;
      return parentId === undefined ? [renderRow] : [renderRow, ...children.below(parentId, 0)];
    });
  };

  /**
   * Projection memo (council item 4): an entry's flattened render rows and metrics are reused
   * until something they depend on changes — the entry's rows array, the detail expansion array
   * (replaced, never mutated), or measured detail heights.
   */
  const entryProjections = new WeakMap<object, EntryProjection<TRow>>();
  const projectEntry = (entry: EntryLike<TRow>): EntryProjection<TRow> => {
    const cached = entryProjections.get(entry);
    if (
      cached &&
      cached.version === (entry.version ?? 0) &&
      cached.rows === entry.rows &&
      cached.expandedDetail === expandedDetail &&
      cached.childVersion === children.version()
    ) {
      return cached;
    }
    const projection: EntryProjection<TRow> = {
      version: entry.version ?? 0,
      rows: entry.rows,
      expandedDetail,
      childVersion: children.version(),
      renderRows: flattenEntry(entry),
      metricsVersion: -1,
      metrics: undefined,
    };
    entryProjections.set(entry, projection);
    return projection;
  };
  const getEntryRenderRows = (entry: EntryLike<TRow>): RenderRow<TRow>[] =>
    projectEntry(entry).renderRows;
  const getEntryMetrics = (entry: EntryLike<TRow>): RenderRowMetrics => {
    const projection = projectEntry(entry);
    if (projection.metrics === undefined || projection.metricsVersion !== heights.version()) {
      projection.metrics = getRenderRowMetrics(projection.renderRows);
      projection.metricsVersion = heights.version();
    }
    return projection.metrics;
  };

  const refreshRowByIdFromCache = (): void => {
    rowById.clear();
    renderRowById.clear();
    cache.forEach(query.rowKey(), (_key, entry) => {
      if (entry.state !== "success") return;
      for (const renderRow of getEntryRenderRows(entry)) {
        renderRowById.set(renderRow.rowId, renderRow);
        if (renderRow.kind === "data") rowById.set(renderRow.rowId, renderRow.row);
      }
    });
  };
  const refresh = (): void => {
    if (!query.isGrouped()) refreshRowByIdFromCache();
  };

  /** Child and status rows under loaded parents. */
  const childRowTotal = (): number => {
    let count = 0;
    for (const rowId of children.expanded()) {
      if (rowById.has(rowId)) count += children.below(rowId, 0).length;
    }
    return count;
  };
  // ─── extents ─────────────────────────────────────────────────────────────────
  const loadedExpandedDetailCount = (): number => {
    let count = 0;
    for (const rowId of expandedDetail) if (rowById.has(rowId)) count += 1;
    return count;
  };
  const knownTotal = (): number | undefined => {
    const totals = fetch.totals();
    return computeTotalForScrollExtent({
      precision: ctx.capabilities().totalCount,
      ...(totals.estimated !== undefined ? { estimatedTotalCount: totals.estimated } : {}),
      ...(totals.observedTerminal !== undefined
        ? { observedTerminalCount: totals.observedTerminal }
        : {}),
    });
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
    if (fetch.plannerMode !== "random-access") {
      return cache.loadedRowCount(query.rowKey()) + loadedExpandedDetailCount() + childRowTotal();
    }
    const known = knownTotal();
    if (known !== undefined) return known + loadedExpandedDetailCount() + childRowTotal();
    const loaded = cache.loadedRowCount(query.rowKey());
    if (!opts?.provisional) return loaded;
    return Math.max(loaded, provisionalRowsNeeded());
  };
  const logicalTotal = (): number | undefined => {
    if (ctx.capabilities().totalCount === "none") return undefined;
    const loadedOrUndefined = (): number | undefined => {
      const loaded = cache.loadedRowCount(query.rowKey());
      return loaded > 0 ? loaded : undefined;
    };
    if (query.isGrouped()) {
      // The logical count is the adapter's leaf totalCount (T0.9), not the projected
      // group-row count. Selection counts target leaf rows.
      const known = fetch.groupedTotal() ?? groups().size();
      return known > 0 ? known : undefined;
    }
    if (fetch.plannerMode !== "random-access") return loadedOrUndefined();
    const known = knownTotal();
    if (known !== undefined) return known > 0 ? known : undefined;
    return loadedOrUndefined();
  };
  // ─── window ──────────────────────────────────────────────────────────────────
  /**
   * Walks the cached entries in start-index order and calls `visit` with each entry's projected
   * (detail-inclusive) start index; an entry's start is shifted by the render rows inserted
   * before it. `visit` returns `false` to stop.
   */
  const walkEntries = (
    visit: (entry: RowCacheEntry<TRow>, rows: RenderRow<TRow>[], start: number) => boolean | void,
  ): void => {
    let projectedIndexDelta = 0;
    for (const entry of cache.entries(query.rowKey())) {
      if (entry.state !== "success") continue;
      const rows = getEntryRenderRows(entry);
      if (rows.length === 0) continue;
      if (visit(entry, rows, entry.startIndex + projectedIndexDelta) === false) return;
      projectedIndexDelta += rows.length - entry.length;
    }
  };

  // One object per slot and state, so an unchanged window keeps its row identities.
  const placeholders = new Map<string, RenderRow<TRow>>();
  const placeholderAt = (offset: number, state: "loading" | "error"): RenderRow<TRow> => {
    const key = `${state}#${offset}`;
    let row = placeholders.get(key);
    if (!row) {
      if (placeholders.size >= 1_000) placeholders.clear();
      row = { kind: "placeholder", rowId: `root#${offset}`, level: 0, state };
      placeholders.set(key, row);
    }
    return row;
  };
  const hasFailed = (offset: number): boolean => {
    let failed = false;
    cache.forEach(query.rowKey(), (_key, { state, range }) => {
      if (state !== "error" || range.kind !== "offset") return;
      if (offset >= range.offset && offset < range.offset + range.limit) failed = true;
    });
    return failed;
  };

  /**
   * The projected rows in `[firstIndex, lastIndex]`. On a flat random-access view a hole before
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
    let cursor = window.firstIndex;
    const fillsHoles = fetch.plannerMode === "random-access" && !query.isGrouped();
    walkEntries((entry, entryRows, start) => {
      const end = start + entryRows.length - 1;
      if (end < cursor) return true;
      if (start > cursor) {
        if (!fillsHoles || start > window.lastIndex) return false;
        // Detail rows before the hole shift projected indices away from server offsets.
        const shift = start - entry.startIndex;
        for (; cursor < start; cursor += 1) {
          const offset = cursor - shift;
          const hole = placeholderAt(offset, hasFailed(offset) ? "error" : "loading");
          rows.push(hole);
          rowIds.push(hole.rowId);
        }
      }
      const take = Math.min(end, window.lastIndex) - cursor + 1;
      if (take <= 0) return true;
      const offset = cursor - start;
      for (let i = offset; i < offset + take; i += 1) {
        const row = entryRows[i]!;
        rows.push(row);
        rowIds.push(getRenderRowId(row));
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
    walkEntries((entry, rows, start) => {
      const metrics = getEntryMetrics(entry);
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
    let found: number | undefined;
    walkEntries((_entry, rows, start) => {
      const local = rows.findIndex((row) => getRenderRowId(row) === rowId);
      if (local === -1) return true;
      found = start + local;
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
    return reuseProjection(current, next);
  };

  const project = (current: GridSnapshot<TRow>): GridSnapshot<TRow> => {
    // Publishes the live viewport together with the window (one publication per frame).
    const live = deps.viewport.withLive(current);
    deps.viewport.clearPending();
    const { viewport, window } = deps.viewport.frame(
      live.viewport,
      scrollExtent(live),
      heightOverrides(),
    );
    const snap = viewport === live.viewport ? live : { ...live, viewport };
    return buildWindow(current, snap, window);
  };

  /** Every loaded projected render row in absolute (detail-inclusive) index order. */
  const all = (): readonly RenderRow<TRow>[] => {
    if (query.isGrouped()) return groups().loaded();
    const out: RenderRow<TRow>[] = [];
    for (const entry of cache.entries(query.rowKey())) {
      if (entry.state !== "success") continue;
      const entryRenderRows = getEntryRenderRows(entry);
      if (entryRenderRows.length === 0) continue;
      out.push(...entryRenderRows);
    }
    return out;
  };

  const republish = (): void => deps.store.update((s) => project(s));
  const reprojectAfterDetailExpansionChange = (): void => {
    refresh();
    republish();
  };
  const emitDetailExpansionIfChanged = (previous: readonly string[], source: "api" | "state") => {
    if (stringArraysEqual(previous, expandedDetail)) return;
    ctx.events.detailExpansionChange.emit({
      expandedDetail,
      previousExpandedDetail: previous,
      source,
    });
  };
  const destroyedErr = () =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;
  const detailDisabledErr = () =>
    err(gridError("validation", "Detail rows are not enabled for this grid."));

  const api: Pick<GridApi<TRow>, ProjectionApiKeys> = {
    getRow: rowOf,
    getRenderRow: renderRowOf,
    getLoadedRows: () =>
      query.isGrouped() ? loadedDataRows().map((row) => row.row) : [...rowById.values()],
    getLoadedRowIds: () =>
      query.isGrouped() ? loadedDataRows().map((row) => row.rowId) : [...rowById.keys()],
    getRowRangeIds(anchorId, focusId) {
      const projected = all();
      let anchorIndex = -1;
      let focusIndex = -1;
      for (let i = 0; i < projected.length; i += 1) {
        const id = getRenderRowId(projected[i]!);
        if (id === anchorId) anchorIndex = i;
        if (id === focusId) focusIndex = i;
      }
      if (anchorIndex === -1 || focusIndex === -1) return undefined;
      const start = Math.min(anchorIndex, focusIndex);
      const end = Math.max(anchorIndex, focusIndex);
      const ids: string[] = [];
      for (let i = start; i <= end; i += 1) {
        const row = projected[i]!;
        // Range row-selection targets data rows only; skip synthetic group/detail rows.
        if (row.kind === "data") ids.push(row.rowId);
      }
      return ids;
    },
    toggleDetail(rowId) {
      const guard = destroyedErr();
      if (guard) return guard;
      if (!detailRowsEnabled) return detailDisabledErr();
      if (rowOf(rowId) === undefined) {
        return err(
          gridError("validation", `toggleDetail: row "${rowId}" is not in the loaded window.`),
        );
      }
      const previousExpandedDetail = expandedDetail;
      if (expandedDetail.includes(rowId)) {
        expandedDetail = expandedDetail.filter((id) => id !== rowId);
        heights.deleteMeasured(`detail:${rowId}`);
      } else {
        expandedDetail = [...expandedDetail, rowId];
      }
      emitDetailExpansionIfChanged(previousExpandedDetail, "api");
      reprojectAfterDetailExpansionChange();
      return ok(undefined);
    },
    setDetailExpansion(expanded) {
      const guard = destroyedErr();
      if (guard) return guard;
      if (!detailRowsEnabled) return detailDisabledErr();
      const previousExpandedDetail = projection.assignExpandedDetail(expanded);
      emitDetailExpansionIfChanged(previousExpandedDetail, "api");
      reprojectAfterDetailExpansionChange();
      return ok(undefined);
    },
  };

  const projection: LegacyProjection<TRow> = {
    indexOf,
    all,
    row: rowOf,
    renderRow: renderRowOf,
    updateRow(rowId, row) {
      rowById.set(rowId, row);
      const renderRow = renderRowById.get(rowId);
      if (renderRow?.kind === "data") renderRowById.set(rowId, { ...renderRow, row });
    },
    setAdapterPinned(response: GetRowsResponse<TRow>) {
      const hasPinnedRows =
        (response.pinnedTop !== undefined && response.pinnedTop.length > 0) ||
        (response.pinnedBottom !== undefined && response.pinnedBottom.length > 0);
      if (!ctx.capabilities().pinnedRows) {
        adapterPinnedTop = [];
        adapterPinnedBottom = [];
        if (hasPinnedRows) {
          ctx.events.warning.emit({
            kind: "adapter-pinned-rows-unsupported",
            reason: "capability-disabled",
            message: "Adapter returned pinned rows but pinnedRows capability is disabled.",
          });
        }
        return;
      }
      adapterPinnedTop = [...(response.pinnedTop ?? [])];
      adapterPinnedBottom = [...(response.pinnedBottom ?? [])];
    },
    project,
    republish,
    scrollExtent,
    refresh,
    geometry: (snap) => ({ count: scrollExtent(snap), overrides: heightOverrides() }),
    anchorsByRow: () => query.isGrouped() || children.active(),
    serverRange(range) {
      if (query.isGrouped() || children.expanded().size === 0) return range;
      const starts = [...children.expanded()].flatMap((id) => {
        const at = indexOf(id);
        return at === undefined ? [] : [{ at, count: children.below(id, 0).length }];
      });
      const offset = (index: number): number =>
        starts.reduce((n, s) => n - Math.max(0, Math.min(s.count, index - s.at)), index);
      return {
        firstIndex: offset(range.firstIndex),
        lastIndex: offset(range.lastIndex),
        firstVisibleIndex: offset(range.firstVisibleIndex),
        lastVisibleIndex: offset(range.lastVisibleIndex),
      };
    },
    pinnedTop: mergedPinnedTop,
    pinnedBottom: mergedPinnedBottom,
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
      if (!expandedDetail.includes(rowId)) return;
      const previousExpandedDetail = expandedDetail;
      expandedDetail = expandedDetail.filter((id) => id !== rowId);
      heights.deleteMeasured(`detail:${rowId}`);
      ctx.events.detailExpansionChange.emit({
        expandedDetail,
        previousExpandedDetail,
        source: "state",
      });
    },
    reset() {
      adapterPinnedTop = [];
      adapterPinnedBottom = [];
      rowById.clear();
      renderRowById.clear();
    },
    dispose() {},
    api,
  };
  return projection;
};
