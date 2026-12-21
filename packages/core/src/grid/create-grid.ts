import type { AdapterCapabilities } from "../adapter/capabilities";
import type { GetRowsResult } from "../adapter/adapter";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Query,
  Range,
  SortClause,
} from "../adapter/query";
import type { ColumnFilterModel, ColumnFiltersState } from "../filtering/column-filter-model";
import {
  getColumnFilterOperators,
  normalizeColumnFilterModel,
} from "../filtering/column-filter-model";
import { processColumnFilters, type ColumnFilterWarning } from "../filtering/column-filter-process";
import {
  deserializeSelection,
  serializeSelection,
  type GridStateSelection,
  type Selection,
} from "../selection/selection";
import { createLegacyGroupTree } from "../group-tree/legacy-group-tree";
import { createProjection } from "../projection/projection";
import { createSelectionStore, emptySelection } from "../selection/selection-store";
import type { ColumnLayoutState } from "./column-layout";
import type { NormalizedColumn } from "./column-overlay";
import type { RowFormatConfig } from "./conditional-format";
import {
  createDiagnostics,
  trackedRequest,
  type TrackedRequest,
  type TrackedRequestInit,
} from "../diagnostics/diagnostics";
import type { FetchOutcome, FetchReason, QueryFacet } from "../diagnostics/fetch-reason";
import { createGridEventChannels, gridEventObservables } from "./internal/events";
import { createTaskScope } from "./internal/task-scope";
import type {
  BlockCacheView,
  FetchScheduler,
  LiveController,
  GridContext,
  QueryController,
  ResetKind,
  SetViewQueryInput,
} from "./internal/seams";
import type { ApplyStateOptions, CreateGridOptions, GridApi } from "./grid-api";
import type { GridSnapshot } from "./grid-snapshot";
import {
  migrateGridState,
  type ClearableGridStatePatch,
  type GridState,
  type PersistedGridState,
} from "./grid-state";
import type { StateEvent } from "./grid-state-machine";
import { createGridExport } from "../export/grid-export";
import { createColumnValues, visibleColumnCount } from "../values/column-values";
import { createLiveController, type LiveProjection } from "../live/live-controller";
import { canonicalizeRange, canonicalizeViewQuery } from "./query-key";
import { planRanges, selectPlanner, type PlannerMode } from "./range-planner";
import { createRowCache, type RowCacheEntry } from "./row-cache";
import { createDefaultScheduler } from "./scheduler";
import { getDefaultState as buildDefaultState } from "./state-codec";
import {
  createGridStore,
  createGridStoreApi,
  invalidateQueryState,
  startQueryState,
} from "../store/grid-store";
import { validateAggregations, validateGroupBy } from "./group-validation";
import { computeRenderRowMetrics, getRenderRowId, type RenderRow } from "./render-row";
import { computeVisibleRange, type ViewportState } from "./viewport";
import {
  type ViewState,
  type ViewStateListener,
  decodeViewState,
  diffViewState,
  resolveViewStateRefs,
  viewStateFromGridState,
  viewStateToPatch,
} from "../view-state/view-state";
import { createLifecycleMachine, lifecycleErr } from "../lifecycle/lifecycle";
import {
  aggregationClausesEqual,
  columnFiltersEqual,
  filtersCanonicallyEqual,
  groupClausesEqual,
  selectionsEqual,
  sortClausesEqual,
  stringArraysEqual,
} from "./internal/equality";

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

export class GridConfigError extends Error {
  override readonly name = "GridConfigError";
  readonly gridError: GridError;
  constructor(gridError_: GridError) {
    super(gridError_.message);
    this.gridError = gridError_;
  }
}

interface ExtractedStateRefs {
  sortIds: readonly string[];
  filterIds: readonly string[];
  groupIds: readonly string[];
  aggIds: readonly string[];
}

const extractStateRefs = <TRow>(state?: PersistedGridState<TRow>): ExtractedStateRefs => {
  if (!state) return { sortIds: [], filterIds: [], groupIds: [], aggIds: [] };
  const sortIds = (state.sort ?? []).map((s) => s.field as unknown as string);
  const filterIds: string[] = [];
  const visit = (expr: FilterExpr<TRow> | undefined): void => {
    if (!expr) return;
    if (expr.kind === "predicate") {
      filterIds.push(expr.predicate.field as unknown as string);
      return;
    }
    if (expr.kind === "not") visit(expr.child);
    else if (expr.kind === "and" || expr.kind === "or") for (const c of expr.children) visit(c);
  };
  visit(state.filter);
  for (const columnId of Object.keys("columnFilters" in state ? (state.columnFilters ?? {}) : {})) {
    filterIds.push(columnId);
  }
  const groupIds = (state.groupBy ?? []).map((g) => g.field as unknown as string);
  const aggIds = (state.version === 3 ? (state.aggregations ?? []) : [])
    .map((a) => a.field)
    .filter((field): field is NonNullable<typeof field> => field !== undefined)
    .map((field) => field as unknown as string);
  return { sortIds, filterIds, groupIds, aggIds };
};

const programmaticFilterFieldIds = <TRow>(
  filter: FilterExpr<TRow> | undefined,
): readonly string[] => {
  const ids: string[] = [];
  const visit = (expr: FilterExpr<TRow> | undefined): void => {
    if (!expr) return;
    if (expr.kind === "predicate") {
      ids.push(expr.predicate.field as unknown as string);
      return;
    }
    if (expr.kind === "not") visit(expr.child);
    else if (expr.kind === "and" || expr.kind === "or") for (const c of expr.children) visit(c);
  };
  visit(filter);
  return ids;
};

export const createGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> => {
  // `let`: replaced in place by `setAdapter` (D-4). Every closure reads the current binding.
  let adapter = options.adapter;
  const getRowId = options.getRowId;
  const enabled = options.enabled !== false;
  const rowFormat: RowFormatConfig<TRow> | undefined =
    options.rowClassName !== undefined ||
    options.rowClassRules !== undefined ||
    options.rowStyle !== undefined
      ? {
          ...(options.rowClassName !== undefined ? { rowClassName: options.rowClassName } : {}),
          ...(options.rowClassRules !== undefined ? { rowClassRules: options.rowClassRules } : {}),
          ...(options.rowStyle !== undefined ? { rowStyle: options.rowStyle } : {}),
        }
      : undefined;
  const rowHeight = options.rowHeight ?? 32;
  const detailRowsEnabled = options.detailRows === true;
  const detailRowEstimatedHeight =
    options.detailRowEstimatedHeight ?? DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT;
  const prefetchRows = options.prefetchRows ?? 50;
  /**
   * Rows mounted above/below the visible rows (PF-OVERSCAN, master plan D-7: 10). Fetching still
   * reads `prefetchRows` ahead, so the cache stays warm while the DOM stays small.
   */
  const overscanRows = Math.min(options.overscanRows ?? 10, prefetchRows);
  const maxRowsPerRequest = options.maxRowsPerRequest ?? 500;
  const maxCachedRanges = options.maxCachedRanges ?? 8;
  const filterDebounceMs = options.filterDebounceMs ?? 150;
  const sortDebounceMs = options.sortDebounceMs ?? 0;
  const scheduler = options.scheduler ?? createDefaultScheduler();
  const initialState = options.initialState ? migrateGridState(options.initialState) : undefined;
  let capabilities: AdapterCapabilities = adapter.capabilities;

  const initialGroupValidation = validateGroupBy(
    initialState?.groupBy,
    adapter.columns,
    capabilities.grouping,
  );
  if (!initialGroupValidation.ok) throw new GridConfigError(initialGroupValidation.error);
  const initialAggregationValidation = validateAggregations(
    initialState?.aggregations,
    adapter.columns,
    capabilities.aggregations,
  );
  if (!initialAggregationValidation.ok) {
    throw new GridConfigError(initialAggregationValidation.error);
  }

  // Event channels (zero-cost when no subscribers).
  const events = createGridEventChannels<TRow>();
  // ─── Diagnostics (§7.4, INV-1) ──────────────────────────────────────────────
  const diagnostics = createDiagnostics();
  // Shared module context (P1.0 seam). The adapter and capabilities are read through it, never
  // captured: `setAdapter` swaps them in place.
  const ctx: GridContext<TRow> = {
    adapter: () => adapter,
    capabilities: () => capabilities,
    getRowId,
    scheduler,
    diagnostics,
    events,
    isLive: () => started && !destroyed,
  };

  // ─── Column values (stream d: createColumnValues) ──────────────────────────────
  const columnValuesResult = createColumnValues<TRow>({
    ctx,
    overlays: options.columns ?? [],
    initialState,
    initialStateRefs: extractStateRefs(initialState),
    locale: options.locale ?? "en-US",
    messages: options.messages ?? {},
    store: {
      update: (updater) => subscriptionsStore.update(updater),
      mutate: (mutator) => subscriptionsStore.mutate(mutator),
      notifyAllCells: () => subscriptionsStore.notifyAllCells(),
      notifyAllRows: () => subscriptionsStore.notifyAllRows(),
    },
    row: (rowId) => projection.row(rowId),
    isDestroyed: () => destroyed,
    stateRefs: () => extractStateRefs(api.getState()),
  });
  if (!columnValuesResult.ok) throw new GridConfigError(columnValuesResult.error);
  const columns = columnValuesResult.value;

  let plannerMode: PlannerMode = selectPlanner(capabilities);

  const cacheMaxLoadedRows = options.maxLoadedRows;
  // LRU/window eviction makes a later re-fetch legitimate (refetchAfterEviction, not a duplicate; D-3).
  const noteBlockEvicted = (viewKey: string, entry: { range: Range; startIndex: number }): void => {
    const key = canonicalizeRange(entry.range);
    const blockId = entry.range.kind === "offset" ? entry.range.offset : key.ok ? key.value : "";
    diagnostics.noteEvicted(`${viewKey}|root|${blockId}`);
  };
  const buildRowCache = (mode: PlannerMode) =>
    createRowCache<TRow>(
      cacheMaxLoadedRows !== undefined
        ? { mode, maxCachedRanges, maxLoadedRows: cacheMaxLoadedRows, onEvict: noteBlockEvicted }
        : { mode, maxCachedRanges, onEvict: noteBlockEvicted },
    );
  // `let`: rebuilt by `setAdapter` when the new adapter selects a different planner mode.
  let rowCache = buildRowCache(plannerMode);
  /**
   * `BlockCacheView` facade over the row cache (P1.0 seam). The only way the projection, group
   * and live regions read or write cached rows. Reads `rowCache` live: `setAdapter` rebuilds it.
   */
  const blockCache: BlockCacheView<TRow> = {
    entries: (viewKey) => rowCache.entriesByStartIndex(viewKey),
    forEach: (viewKey, cb) => rowCache.forEach(viewKey, cb),
    loadedRowCount: (viewKey) => rowCache.loadedRowCount(viewKey),
    locate(rowId) {
      const found: { entry: RowCacheEntry<TRow>; index: number }[] = [];
      rowCache.forEach(query.rowKey(), (_key, entry) => {
        if (entry.state !== "success" || !entry.rowIdByIndex) return;
        const index = entry.rowIdByIndex.indexOf(rowId);
        if (index !== -1) found.push({ entry, index });
      });
      return found;
    },
    writeRow(rowId, row) {
      let touched = false;
      rowCache.forEach(query.rowKey(), (_key, entry) => {
        if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
        const idx = entry.rowIdByIndex.indexOf(rowId);
        if (idx === -1) return;
        const rows = [...entry.rows];
        rows[idx] = row;
        (entry as { rows?: readonly TRow[] }).rows = rows;
        touched = true;
      });
      return touched;
    },
    applyStructural: (viewKey, patch) => rowCache.applyStructuralPatch(viewKey, patch),
    clear: (viewKey) => rowCache.clear(viewKey),
  };

  // Build initial view query (filter/sort/groupBy/aggregations).
  let currentProgrammaticFilter: FilterExpr<TRow> | undefined = initialState?.filter;
  let currentColumnFilters: ColumnFiltersState | undefined = initialState?.columnFilters;
  type ViewQueryState = {
    filter?: FilterExpr<TRow>;
    sort?: readonly SortClause<TRow>[];
    groupBy?: readonly GroupClause<TRow>[];
    aggregations?: readonly AggregationClause<TRow>[];
  };
  let currentViewQuery: ViewQueryState = {};
  if (initialState?.sort !== undefined) currentViewQuery.sort = initialState.sort;
  if (initialState?.groupBy !== undefined) currentViewQuery.groupBy = initialState.groupBy;
  if (initialState?.aggregations !== undefined) {
    currentViewQuery.aggregations = initialState.aggregations;
  }

  const computeViewKey = (vq: ViewQueryState): string => {
    const keyResult = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(vq.filter !== undefined ? { filter: vq.filter } : {}),
      ...(vq.sort !== undefined ? { sort: vq.sort } : {}),
      ...(vq.groupBy !== undefined ? { groupBy: vq.groupBy } : {}),
      ...(vq.aggregations !== undefined ? { aggregations: vq.aggregations } : {}),
    });
    if (!keyResult.ok) throw new GridConfigError(keyResult.error);
    return keyResult.value;
  };

  // ADR-0011 / T0.1: an unknown columnFilter ref at the initialState RESTORE ingress rejects the
  // whole restore (no sub-predicate surgery) rather than dropping it — dropping a predicate
  // silently broadens a financial dataset. (Live column-schema drift after load still drops.)
  if (currentColumnFilters !== undefined) {
    const knownInitialIds = columns.knownIds();
    const unknownInitialColumnFilter = Object.keys(currentColumnFilters).find(
      (id) => !knownInitialIds.has(id),
    );
    if (unknownInitialColumnFilter !== undefined) {
      throw new GridConfigError(
        gridError(
          "validation",
          `Saved state references unknown column "${unknownInitialColumnFilter}".`,
        ),
      );
    }
  }

  const initialFilterProcess = processColumnFilters({
    columnFilters: currentColumnFilters,
    programmaticFilter: currentProgrammaticFilter,
    columns: columns.columns(),
    capabilities,
  });
  if (!initialFilterProcess.ok) throw new GridConfigError(initialFilterProcess.error);
  currentColumnFilters = initialFilterProcess.value.columnFilters;
  let pendingInitialColumnFilterWarnings: readonly ColumnFilterWarning[] =
    initialFilterProcess.value.warnings;
  if (initialFilterProcess.value.filter !== undefined)
    currentViewQuery.filter = initialFilterProcess.value.filter;

  let currentViewQueryKey = computeViewKey(currentViewQuery);

  // ─── Query facade (P1.0 seam: QueryController) ─────────────────────────────────
  // The only reader of the view-query state for the other regions. Only the query region
  // (setViewQuery, applyState, setAdapter) writes it.
  const query: QueryController<TRow> = {
    committed: () => currentViewQuery,
    // No debounced pending state is tracked separately yet (§5.3 lands in b2).
    desired: () => currentViewQuery,
    rowKey: () => currentViewQueryKey,
    isGrouped: () => !!currentViewQuery.groupBy?.length,
    toQuery: (range) => ({
      range,
      ...(currentViewQuery.filter !== undefined ? { filter: currentViewQuery.filter } : {}),
      ...(currentViewQuery.sort !== undefined ? { sort: currentViewQuery.sort } : {}),
      ...(currentViewQuery.groupBy !== undefined ? { groupBy: currentViewQuery.groupBy } : {}),
      ...(currentViewQuery.aggregations !== undefined
        ? { aggregations: currentViewQuery.aggregations }
        : {}),
    }),
    programmaticFilter: () => currentProgrammaticFilter,
    columnFilters: () => currentColumnFilters,
    change: (input, o) => setViewQuery(input, o.debounceMs),
    flush: () => {
      if (!pendingDebounceCancel) return;
      pendingDebounceCancel();
      pendingDebounceCancel = undefined;
      fetch.demand();
    },
    reset: () => {},
    dispose: () => {},
  };

  // Initial viewport with merged options.
  const initialViewport: ViewportState = {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: rowHeight * 20,
    containerWidth: 0,
    rowHeight,
    ...options.initialViewport,
  };

  const initialColumnLayout: ColumnLayoutState<TRow> = columns.layout();
  if (visibleColumnCount(initialColumnLayout) === 0) {
    throw new GridConfigError(gridError("validation", "At least one column must remain visible."));
  }

  const initialSelection: Selection<TRow> = initialState?.selection
    ? deserializeSelection(initialState.selection)
    : { kind: "explicit", rowIds: new Set<string>() };

  // All-matching ingress invariant (T0.3 + design §5 Phase 12 edge c): a restored all-matching
  // scope is only honored when (1) the adapter supports `selectAllAcrossPages` AND (2) its filter
  // canonically equals the effective active filter. On either failure the restore auto-clears to
  // an empty explicit selection (no throw — restores must be resilient).
  let resolvedInitialSelection: Selection<TRow> = initialSelection;
  if (
    initialSelection.kind === "all-matching" &&
    (!capabilities.selectAllAcrossPages ||
      !filtersCanonicallyEqual(initialSelection.scope.filter, query.committed().filter))
  ) {
    resolvedInitialSelection = { kind: "explicit", rowIds: new Set<string>() };
  }

  // ─── Projection (stream a: createProjection) ───────────────────────────────────
  const projection = createProjection<TRow>({
    ctx,
    cache: blockCache,
    query,
    fetch: {
      get plannerMode() {
        return fetch.plannerMode;
      },
      totals: () => fetch.totals(),
    },
    groupTree: { expanded: () => groupTree.expanded(), version: () => groupTree.version() },
    heights: {
      heightOf: (row) => getRenderRowHeight(row),
      version: () => measuredHeightsVersion,
      deleteMeasured: (rowId) => deleteMeasuredRenderRowHeight(rowId),
    },
    viewport: {
      withLive: (snap) => withLiveViewport(snap),
      clearPending: () => {
        pendingViewport = undefined;
      },
    },
    store: {
      getSnapshot: () => subscriptionsStore.getSnapshot(),
      update: (updater) => subscriptionsStore.update(updater),
    },
    rowHeight,
    detailRowsEnabled,
    prefetchRows,
    overscanRows,
    pinnedTop: options.pinnedTop,
    pinnedBottom: options.pinnedBottom,
    initialExpandedDetail: initialState?.expandedDetail,
    isDestroyed: () => destroyed,
  });

  const initialSnapshot: GridSnapshot<TRow> = {
    queryState: enabled ? { kind: "loading", viewQueryKey: query.rowKey() } : { kind: "idle" },
    locale: columns.locale(),
    rows: [],
    rowsStartIndex: 0,
    rowsStartOffset: 0,
    rowIdByIndex: [],
    renderRowMetrics: computeRenderRowMetrics([], () => rowHeight),
    pinnedTop: projection.pinnedTop(),
    pinnedBottom: projection.pinnedBottom(),
    viewport: initialViewport,
    columnLayout: initialColumnLayout,
    highlights: new Map(),
    messages: columns.messages(),
    ...(rowFormat !== undefined ? { rowFormat } : {}),
    selection: resolvedInitialSelection,
  };
  if (currentColumnFilters !== undefined) initialSnapshot.columnFilters = currentColumnFilters;

  // ─── Store (stream a: createGridStore) ─────────────────────────────────────────
  const subscriptionsStore = createGridStore<TRow>({ initial: initialSnapshot, scheduler });

  // Why the next planAndFetch runs. Unset means a viewport-driven `window` fetch.
  let pendingPlanReason: FetchReason | undefined;
  let lastPlannedScrollTop = 0;
  const notePlanReason = (reason: FetchReason): void => {
    const current = pendingPlanReason;
    if (current?.kind === "query-changed" && reason.kind === "query-changed") {
      const facets = [...current.facets];
      for (const f of reason.facets) if (!facets.includes(f)) facets.push(f);
      pendingPlanReason = { kind: "query-changed", facets };
      return;
    }
    // A query change outranks a refresh/invalidate of the old key; otherwise the latest wins.
    if (current?.kind === "query-changed" && reason.kind !== "initial") return;
    pendingPlanReason = reason;
  };
  const changedQueryFacets = (prev: ViewQueryState, next: ViewQueryState): QueryFacet[] => {
    const facets: QueryFacet[] = [];
    if (!filtersCanonicallyEqual(prev.filter, next.filter)) facets.push("filter");
    if (!sortClausesEqual(prev.sort, next.sort)) facets.push("sort");
    if (!groupClausesEqual(prev.groupBy, next.groupBy)) facets.push("groupBy");
    if (!aggregationClausesEqual(prev.aggregations, next.aggregations)) {
      facets.push("aggregations");
    }
    return facets;
  };
  const fetchOutcome = (result: GetRowsResult<TRow>): FetchOutcome =>
    result.ok ? "ok" : result.error.kind === "aborted" ? "aborted" : "error";
  const staleOutcome = (result: GetRowsResult<TRow>): FetchOutcome =>
    !result.ok && result.error.kind === "aborted" ? "aborted" : "stale-dropped";
  /**
   * The only way the grid calls `adapter.getRows`: a request cannot be issued without a
   * `FetchReason` (INV-1). The caller reports the outcome with `diagnostics.endRequest`.
   */
  const requestRows = (
    init: TrackedRequestInit,
    rowQuery: Query<TRow>,
    signal: AbortSignal,
  ): { request: TrackedRequest; result: Promise<GetRowsResult<TRow>> } => {
    const request = trackedRequest(init);
    diagnostics.beginRequest(request);
    const result = ctx.adapter().getRows(rowQuery, { signal, reason: init.reason });
    result.catch(() => diagnostics.endRequest(request, "error"));
    return { request, result };
  };
  // Mutable runtime state.
  // Lifecycle (INV-2). `destroyed`/`started` mirror the machine for the hot request paths:
  // `started` is true only while `running`.
  const lifecycle = createLifecycleMachine();
  let destroyed = false;
  let generation = 0;
  let started = false;
  let startedOnce = false;
  const inFlight = new Map<string, AbortController>();
  // Per-region frame/timer scopes (P1.0 seam); `haltActivity` cancels them all.
  const queryTasks = createTaskScope(scheduler);
  const fetchTasks = createTaskScope(scheduler);
  const viewportTasks = createTaskScope(scheduler);
  let pendingDebounceCancel: (() => void) | undefined;
  let pendingScrollEmitCancel: (() => void) | undefined;
  let nextScrollEmitSource: "user" | "api" = "user";
  let pendingPlanCancel: (() => void) | undefined;

  // Latest totalCount sourced from adapter responses.
  let latestEstimatedTotalCount: number | undefined;
  let latestObservedTerminalCount: number | undefined;
  // Latest top-level group count sourced from grouped adapter responses (T0.9).
  // Drives the grouped scroll extent independently of the leaf totalCount.
  let latestGroupCount: number | undefined;
  const measuredRenderRowHeights = new Map<string, number>();
  // rowId → row map for O(1) getRow lookups.
  /**
   * Live scroll offsets (council item 6). `setViewport` writes here and schedules one frame; the
   * frame's projection publishes it into `snapshot.viewport` together with the row window, so a
   * scroll costs at most one store publication per frame (and none for an unchanged window and
   * offsets). Geometry changes (container size, row height) still publish immediately.
   */
  let pendingViewport: ViewportState | undefined;
  const liveViewport = (snap: GridSnapshot<TRow>): ViewportState =>
    pendingViewport ?? snap.viewport;
  const withLiveViewport = (snap: GridSnapshot<TRow>): GridSnapshot<TRow> =>
    pendingViewport && pendingViewport !== snap.viewport
      ? { ...snap, viewport: pendingViewport }
      : snap;

  const getRenderRowHeight = (row: RenderRow<TRow>): number =>
    row.kind === "detail"
      ? (measuredRenderRowHeights.get(row.rowId) ?? detailRowEstimatedHeight)
      : rowHeight;

  /** Bumped on every measured-height change; part of the projection memo key. */
  let measuredHeightsVersion = 0;
  const setMeasuredRenderRowHeight = (rowId: string, height: number): void => {
    measuredRenderRowHeights.set(rowId, height);
    measuredHeightsVersion += 1;
  };
  const deleteMeasuredRenderRowHeight = (rowId: string): void => {
    if (measuredRenderRowHeights.delete(rowId)) measuredHeightsVersion += 1;
  };
  const clearMeasuredRenderRowHeights = (): void => {
    measuredRenderRowHeights.clear();
    measuredHeightsVersion += 1;
  };

  const resetTotalTracking = (): void => {
    latestEstimatedTotalCount = undefined;
    latestObservedTerminalCount = undefined;
    latestGroupCount = undefined;
  };

  const reprojectAfterGroupExpansionChange = (): void => {
    projection.refresh();
    projection.republish();
  };

  // ─── Group tree (stream a: createLegacyGroupTree) ──────────────────────────────
  const groupTree = createLegacyGroupTree<TRow>({
    ctx,
    cache: blockCache,
    query,
    fetch: { request: (init, rowQuery, signal) => fetch.request(init, rowQuery, signal) },
    maxRowsPerRequest,
    initialExpanded: initialState?.expandedGroups,
    isRunning: () => lifecycle.isRunning(),
    isDestroyed: () => destroyed,
    refreshMetadata: () => projection.refreshMetadata(),
    reproject: () => reprojectAfterGroupExpansionChange(),
  });

  const dispatchQueryEvent = (event: StateEvent<TRow>): void =>
    subscriptionsStore.queryState.dispatch(event);

  const planAndFetch = (): void => {
    if (destroyed || !started) return;
    pendingPlanCancel = undefined;
    const localGen = ++generation;
    const snap = withLiveViewport(subscriptionsStore.getSnapshot());

    // Compute total rows for scroll-extent. Before a new random-access view has a count,
    // provision enough rows to issue the first visible request.
    const totalRows = projection.scrollExtent(snap, { provisional: true });

    const visible = computeVisibleRange(snap.viewport, { totalRows, prefetchRows });

    // FetchReason for every request of this plan (INV-1).
    const scrollTop = snap.viewport.scrollTop;
    const scrollDelta = scrollTop - lastPlannedScrollTop;
    lastPlannedScrollTop = scrollTop;
    const planReason: FetchReason = pendingPlanReason ?? {
      kind: "window",
      direction:
        Math.abs(scrollDelta) > snap.viewport.containerHeight * 3
          ? "jump"
          : scrollDelta < 0
            ? "up"
            : "down",
    };
    pendingPlanReason = undefined;

    let ranges: Range[];
    if (plannerMode === "random-access") {
      const loadedRanges: { offset: number; length: number }[] = [];
      rowCache.forEach(query.rowKey(), (_key, entry) => {
        if (entry.state === "success" && entry.range.kind === "offset") {
          loadedRanges.push({ offset: entry.startIndex, length: entry.length });
        }
      });
      ranges = planRanges("random-access", {
        visibleRange: visible,
        maxRowsPerRequest,
        loadedRanges,
      });
    } else {
      // Incremental.
      const terminalReached =
        latestObservedTerminalCount !== undefined &&
        rowCache.loadedRowCount(query.rowKey()) >= latestObservedTerminalCount;
      if (ctx.capabilities().pagination === "cursor") {
        const lastEntry = rowCache.entriesByStartIndex(query.rowKey()).at(-1);
        const cursor = lastEntry?.nextCursor;
        ranges = planRanges("incremental-window", {
          pagination: "cursor",
          direction: "next",
          ...(cursor !== undefined ? { cursor } : {}),
          maxRowsPerRequest,
          terminalReached,
        });
      } else {
        ranges = planRanges("incremental-window", {
          pagination: "offset",
          loadedRowCount: rowCache.loadedRowCount(query.rowKey()),
          maxRowsPerRequest,
          terminalReached,
        });
      }
    }

    if (ranges.length === 0) {
      // No new fetches needed; project the cached visible range so the snapshot is up-to-date.
      const currentKeyForSuccess = query.rowKey();
      const stateKeyMatches = (() => {
        const qs = snap.queryState;
        return qs.kind !== "idle" && qs.viewQueryKey === currentKeyForSuccess;
      })();
      if (stateKeyMatches && rowCache.loadedRowCount(query.rowKey()) > 0) {
        // Already `success` for this key: nothing to transition (a new state object every frame
        // made every subscriber re-run and chrome re-render while scrolling).
        if (snap.queryState.kind !== "success") {
          dispatchQueryEvent({
            kind: "visible-range-success",
            viewQueryKey: query.rowKey(),
            fetchedAt: scheduler.now(),
          });
        }
        projection.republish();
      } else {
        publishPendingViewport();
      }
      return;
    }

    for (const range of ranges) {
      const rangeKeyResult = canonicalizeRange(range);
      if (!rangeKeyResult.ok) continue;
      const rangeKey = rangeKeyResult.value;
      const inFlightKey = `${query.rowKey()}|${rangeKey}`;
      if (inFlight.has(inFlightKey)) continue;
      const existing = rowCache.get(query.rowKey(), rangeKey);
      if (existing?.state === "success") continue;

      const controller = new AbortController();
      inFlight.set(inFlightKey, controller);
      const startIndex =
        range.kind === "offset" ? range.offset : rowCache.loadedRowCount(query.rowKey());
      rowCache.markLoading(query.rowKey(), rangeKey, range, startIndex);

      const rowQuery: Query<TRow> = query.toQuery(range);

      const requestForViewKey = query.rowKey();
      const { request, result: pending } = requestRows(
        {
          reason: planReason,
          queryKey: requestForViewKey,
          scope: "root",
          block: range.kind === "offset" ? range.offset : null,
          priority: "visible",
          // Block proxy until P3: the range start (or the cursor range key).
          dedupeKey: `${requestForViewKey}|root|${range.kind === "offset" ? range.offset : rangeKey}`,
        },
        rowQuery,
        controller.signal,
      );
      void pending.then((result) => {
        if (inFlight.get(inFlightKey) === controller) inFlight.delete(inFlightKey);
        if (destroyed) {
          diagnostics.endRequest(request, "cancelled");
          return;
        }
        if (localGen !== generation || requestForViewKey !== query.rowKey()) {
          diagnostics.endRequest(request, staleOutcome(result));
          events.diagnostic.emit({
            kind: "query-result-dropped-stale",
            details: { viewQueryKey: requestForViewKey, rangeKey },
          });
          return;
        }
        diagnostics.endRequest(request, fetchOutcome(result));
        if (!result.ok) {
          if (result.error.kind === "aborted") return;
          rowCache.commitError(requestForViewKey, rangeKey, result.error);
          dispatchQueryEvent({
            kind: "visible-range-error",
            viewQueryKey: requestForViewKey,
            error: result.error,
          });
          return;
        }
        const response = result.value;
        projection.setAdapterPinned(response);
        const expectsGrouped = !!query.isGrouped();
        if (expectsGrouped && response.kind !== "grouped") {
          const validationError = gridError(
            "validation",
            "Adapter returned a flat response for a grouped query.",
          );
          rowCache.commitError(requestForViewKey, rangeKey, validationError);
          dispatchQueryEvent({
            kind: "visible-range-error",
            viewQueryKey: requestForViewKey,
            error: validationError,
          });
          return;
        }
        if (!expectsGrouped && response.kind !== "flat") {
          const validationError = gridError(
            "validation",
            "Adapter returned a grouped response for a flat query.",
          );
          rowCache.commitError(requestForViewKey, rangeKey, validationError);
          dispatchQueryEvent({
            kind: "visible-range-error",
            viewQueryKey: requestForViewKey,
            error: validationError,
          });
          return;
        }
        // Update totalCount tracking.
        if (response.totalCount !== undefined) {
          latestEstimatedTotalCount = response.totalCount;
        }
        if (response.kind === "grouped" && response.groupCount !== undefined) {
          latestGroupCount = response.groupCount;
        }
        // Detect terminal reach.
        const responseItemCount =
          response.kind === "flat" ? response.rows.length : response.groups.length;
        const terminal =
          responseItemCount < range.limit ||
          (range.kind === "cursor" && response.nextCursor === undefined);
        if (terminal) {
          const observed = startIndex + responseItemCount;
          if (latestObservedTerminalCount === undefined || observed > latestObservedTerminalCount) {
            latestObservedTerminalCount = observed;
          }
        }
        const fetchedAt = scheduler.now();
        const successData: Parameters<typeof rowCache.commitSuccess>[2] = {
          fetchedAt,
          terminal,
        };
        if (response.kind === "flat") {
          successData.rows = response.rows;
          successData.rowIdByIndex = response.rows.map((r) => getRowId(r));
        } else {
          const renderRows = projection.entryRenderRows({ groups: response.groups });
          successData.groups = response.groups;
          successData.rowIdByIndex = renderRows.map(getRenderRowId);
          successData.length = renderRows.length;
        }
        if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
        if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
        if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
        rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
        if (response.kind === "grouped") groupTree.prune();
        projection.refresh();
        dispatchQueryEvent({
          kind: "visible-range-success",
          viewQueryKey: requestForViewKey,
          fetchedAt,
        });
        projection.republish();
      });
    }
    // Rows for the new window are in flight: keep the current window, publish the offsets.
    publishPendingViewport();
  };

  const publishPendingViewport = (): void => {
    if (!pendingViewport) return;
    const viewport = pendingViewport;
    pendingViewport = undefined;
    subscriptionsStore.update((s) => (s.viewport === viewport ? s : { ...s, viewport }));
  };

  const schedulePlanAndFetch = (): void => {
    if (destroyed || !started) return;
    if (pendingPlanCancel) return;
    pendingPlanCancel = fetchTasks.frame(() => {
      pendingPlanCancel = undefined;
      planAndFetch();
    });
  };

  const scheduleScrollEmit = (): void => {
    if (destroyed) return;
    if (pendingScrollEmitCancel) return;
    if (!events.scroll.hasSubscribers()) return;
    pendingScrollEmitCancel = viewportTasks.frame(() => {
      pendingScrollEmitCancel = undefined;
      const source = nextScrollEmitSource;
      nextScrollEmitSource = "user";
      const snap = withLiveViewport(subscriptionsStore.getSnapshot());
      const totalRows = fetch.cache.loadedRowCount(query.rowKey()) || 0;
      const visible = computeVisibleRange(snap.viewport, {
        totalRows: Math.max(totalRows, 1),
        prefetchRows: 0,
      });
      events.scroll.emit({
        scrollTop: snap.viewport.scrollTop,
        scrollLeft: snap.viewport.scrollLeft,
        viewportRows: { firstIndex: visible.firstIndex, lastIndex: visible.lastIndex },
        source,
      });
    });
  };

  // ─── Fetch facade (P1.0 seam: FetchScheduler) ──────────────────────────────────
  // Owns the row cache, in-flight requests, `generation`, totals and the plan reason. Other
  // regions demand fetches and read the cache through it; nobody else aborts requests.
  const fetch: FetchScheduler<TRow> = {
    cache: blockCache,
    get plannerMode() {
      return plannerMode;
    },
    noteReason: (reason) => notePlanReason(reason),
    demand(reason) {
      if (reason !== undefined) notePlanReason(reason);
      schedulePlanAndFetch();
    },
    initial: () => issueInitialFetch(),
    request: (init, rowQuery, signal) => requestRows(init, rowQuery, signal),
    totals: () => ({
      ...(latestEstimatedTotalCount !== undefined ? { estimated: latestEstimatedTotalCount } : {}),
      ...(latestObservedTerminalCount !== undefined
        ? { observedTerminal: latestObservedTerminalCount }
        : {}),
      ...(latestGroupCount !== undefined ? { groupCount: latestGroupCount } : {}),
    }),
    reset: (kind) => fetchReset(kind, {}),
    dispose: () => fetchTasks.cancelAll(),
  };

  // ─── Reset coordinator (P1.0 seam; phase v2-01 §2) ──────────────────────────────
  // Each region's `reset(kind)` clears the state it owns. `resetData` calls them in the §2
  // order. The per-kind differences reproduce the four former inline copies exactly.
  interface ResetOptions {
    /** applyState parity: it kept the live ledger and a pending plan frame (until b2). */
    readonly fromApplyState?: boolean;
  }
  const fetchReset = (kind: ResetKind, opts: ResetOptions): void => {
    if (kind !== "adapter-swap") {
      inFlight.forEach((controller) => controller.abort());
      inFlight.clear();
    }
    resetTotalTracking();
    if (kind === "invalidate" || kind === "refresh") rowCache.clear(query.rowKey());
    if (kind === "query" && !opts.fromApplyState && pendingPlanCancel) {
      pendingPlanCancel();
      pendingPlanCancel = undefined;
    }
  };
  const heightsReset = (): void => clearMeasuredRenderRowHeights();
  const resetData = (kind: ResetKind, opts: ResetOptions = {}): void => {
    // Every data reset starts a new fetch epoch (INV-3): re-fetching afterwards is never a duplicate.
    diagnostics.bumpEpoch();
    fetchReset(kind, opts);
    heightsReset();
    if (!opts.fromApplyState) live.reset(kind);
    groupTree.reset(kind);
    projection.reset(kind);
  };

  const ensureNotDestroyed = (): AdapterResult<void> | undefined => {
    if (destroyed) return err(gridError("lifecycle", "Grid has been destroyed."));
    return undefined;
  };

  /** Adapter-bound methods (INV-2): only a `running` grid may talk to the adapter. */
  const ensureRunning = (operation: string): AdapterResult<void> | undefined => {
    if (lifecycle.isRunning()) return undefined;
    return lifecycleErr(lifecycle.status, operation);
  };

  /**
   * Stop every side effect (stop/destroy/setAdapter): pending frames and timers, in-flight
   * requests (row ranges and group children), the live subscription and queued live patches.
   * State and cache are kept; `loading` cache entries of aborted requests are dropped so a later
   * start re-requests them.
   */
  const haltActivity = (): void => {
    generation += 1;
    // Aborted requests may be re-issued by a later start(): a new epoch, not a duplicate (D-3).
    diagnostics.bumpEpoch();
    queryTasks.cancelAll();
    viewportTasks.cancelAll();
    fetchTasks.cancelAll();
    pendingDebounceCancel = undefined;
    pendingScrollEmitCancel = undefined;
    pendingPlanCancel = undefined;
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    rowCache.dropLoading();
    groupTree.halt();
    live.detach();
  };

  /** First fetch after start / adapter swap: the initial range when nothing is cached, else a plan. */
  const scheduleStartFetch = (): void => {
    fetchTasks.frame(() => {
      if (rowCache.entriesByStartIndex(query.rowKey()).length === 0) issueInitialFetch();
      else planAndFetch();
    });
  };

  // ─── Selection (stream a: createSelectionStore, legacy wrapper) ─────────────────
  const selection = createSelectionStore<TRow>({
    ctx,
    store: subscriptionsStore,
    effectiveFilter: () => query.committed().filter,
    isDestroyed: () => destroyed,
  });

  // ─── Live (stream d: createLiveController) ─────────────────────────────────────
  // Projection writes live needs; stays a local facade until the projection module is extracted.
  const liveProjection: LiveProjection<TRow> = {
    updateRow: (rowId, row) => projection.updateRow(rowId, row),
    onRowDeleted: (rowId) => projection.onRowDeleted(rowId),
    refreshDetail: () => projection.refresh(),
    republish: () => projection.republish(),
  };
  const live: LiveController<TRow> = createLiveController<TRow>({
    ctx,
    isDestroyed: () => destroyed,
    patchQueue: options.patchQueue,
    query,
    cache: fetch.cache,
    projection: liveProjection,
    selection,
    store: subscriptionsStore,
    invalidate: (reason, source) => invalidate(reason, source),
    demand: (reason) => fetch.demand(reason),
  });

  const emitColumnFilterWarnings = (warnings: readonly ColumnFilterWarning[]): void => {
    for (const warning of warnings) {
      events.warning.emit({
        kind: "column-filter-dropped",
        columnId: warning.columnId,
        reason: warning.kind,
        message: warning.message,
      });
    }
  };

  // ─── Mutators ───────────────────────────────────────────────────────────────

  const setViewQuery = (next: SetViewQueryInput<TRow>, debounceMs: number): AdapterResult<void> => {
    const guard = ensureNotDestroyed();
    if (guard) return guard;
    const nextProgrammaticFilter = next.hasProgrammaticFilter
      ? next.programmaticFilter
      : currentProgrammaticFilter;
    const nextColumnFilters = next.hasColumnFilters ? next.columnFilters : currentColumnFilters;
    const processed = processColumnFilters({
      columnFilters: nextColumnFilters,
      programmaticFilter: nextProgrammaticFilter,
      columns: columns.columns(),
      capabilities: ctx.capabilities(),
    });
    if (!processed.ok) return processed;

    const nextViewQuery: ViewQueryState = {};
    if (processed.value.filter !== undefined) nextViewQuery.filter = processed.value.filter;
    if (currentViewQuery.sort !== undefined) nextViewQuery.sort = currentViewQuery.sort;
    if (currentViewQuery.groupBy !== undefined) nextViewQuery.groupBy = currentViewQuery.groupBy;
    if (currentViewQuery.aggregations !== undefined) {
      nextViewQuery.aggregations = currentViewQuery.aggregations;
    }
    if (next.hasSort) {
      if (next.sort !== undefined) nextViewQuery.sort = next.sort;
      else delete nextViewQuery.sort;
    }
    if (next.hasGroupBy) {
      if (next.groupBy !== undefined) nextViewQuery.groupBy = next.groupBy;
      else delete nextViewQuery.groupBy;
    }
    if (next.hasAggregations) {
      if (next.aggregations !== undefined) nextViewQuery.aggregations = next.aggregations;
      else delete nextViewQuery.aggregations;
    }

    const validation = validateViewQueryRefs(nextViewQuery);
    if (!validation.ok) return validation;

    let nextKey: string;
    try {
      nextKey = computeViewKey(nextViewQuery);
    } catch (e) {
      if (e instanceof GridConfigError) return err(e.gridError);
      throw e;
    }

    const previousKey = query.rowKey();
    const previousViewQuery = currentViewQuery;
    const previousFilter = query.committed().filter;
    const nextStoredColumnFilters = processed.value.columnFilters;
    const columnFiltersChanged = !columnFiltersEqual(nextStoredColumnFilters, currentColumnFilters);
    currentProgrammaticFilter = nextProgrammaticFilter;
    currentColumnFilters = nextStoredColumnFilters;
    currentViewQuery = nextViewQuery;
    currentViewQueryKey = nextKey;

    emitColumnFilterWarnings(processed.value.warnings);
    if (columnFiltersChanged) {
      subscriptionsStore.update((s) => {
        if (currentColumnFilters === undefined) {
          const { columnFilters, ...rest } = s;
          void columnFilters;
          return rest as GridSnapshot<TRow>;
        }
        return { ...s, columnFilters: currentColumnFilters };
      });
    }
    if (nextKey === previousKey) return ok(undefined);
    diagnostics.bumpEpoch();
    fetch.noteReason({
      kind: "query-changed",
      facets: changedQueryFacets(previousViewQuery, currentViewQuery),
    });

    selection.onQueryCommitted({
      prevKey: previousKey,
      nextKey,
      facets: changedQueryFacets(previousViewQuery, currentViewQuery),
      filterChanged: !filtersCanonicallyEqual(previousFilter, query.committed().filter),
    });

    resetData("query");

    subscriptionsStore.update((s) => ({
      ...s,
      queryState: startQueryState(s, nextKey),
      pinnedTop: projection.pinnedTop(),
      pinnedBottom: projection.pinnedBottom(),
    }));

    pendingDebounceCancel?.();
    if (debounceMs === 0) {
      fetch.demand();
    } else {
      pendingDebounceCancel = queryTasks.after(debounceMs, () => {
        pendingDebounceCancel = undefined;
        fetch.demand();
      });
    }
    void previousKey;
    return ok(undefined);
  };

  const validateVisibleColumnCount = (
    columnsState: GridState<TRow>["columns"],
  ): AdapterResult<void> => columns.validateVisible(columnsState);

  const validateApplyState = (state: GridState<TRow>): AdapterResult<void> => {
    const groupValidation = validateGroupBy(
      state.groupBy,
      ctx.adapter().columns,
      ctx.capabilities().grouping,
    );
    if (!groupValidation.ok) return groupValidation;
    const aggregationValidation = validateAggregations(
      state.aggregations,
      ctx.adapter().columns,
      ctx.capabilities().aggregations,
    );
    if (!aggregationValidation.ok) return aggregationValidation;
    // An all-matching restore with a missing capability (or a mismatched filter) is NOT rejected
    // here: per design §5 Phase 12 edge c a state/URL restore must be resilient and auto-clears
    // the selection instead (handled via `resolvedSelection` in the applyState body). `setSelection`
    // remains a hard validation reject because it is programmatic misuse.
    const refs = extractStateRefs(state);
    const verify = columns.normalizeFor(ctx.adapter().columns, refs);
    if (!verify.ok) return err(verify.error);
    const known = columns.knownIds();
    const unknownSort = refs.sortIds.find((id) => !known.has(id));
    if (unknownSort !== undefined) {
      return err(
        gridError("validation", `Saved state references unknown column "${unknownSort}".`),
      );
    }
    const unknownFilter = programmaticFilterFieldIds(state.filter).find((id) => !known.has(id));
    if (unknownFilter !== undefined) {
      return err(
        gridError("validation", `Saved state references unknown column "${unknownFilter}".`),
      );
    }
    // ADR-0011 / T0.1: at the applyState/initialState RESTORE ingress, an unknown columnFilter
    // ref rejects the WHOLE apply — no sub-predicate surgery — under both 'error' and 'drop',
    // because silently dropping a predicate broadens a financial dataset. (Live/runtime
    // column-schema drift OUTSIDE applyState still drops-with-warning via processColumnFilters.)
    const unknownColumnFilter = Object.keys(state.columnFilters ?? {}).find((id) => !known.has(id));
    if (unknownColumnFilter !== undefined) {
      return err(
        gridError("validation", `Saved state references unknown column "${unknownColumnFilter}".`),
      );
    }
    const visible = validateVisibleColumnCount(state.columns);
    if (!visible.ok) return visible;
    return ok(undefined);
  };

  const validateViewQueryRefs = (viewQuery: ViewQueryState): AdapterResult<void> => {
    const refs = extractStateRefs({
      version: 3,
      columns: columns.columnsState(),
      sort: viewQuery.sort,
      ...(viewQuery.filter !== undefined ? { filter: viewQuery.filter } : {}),
      ...(viewQuery.groupBy !== undefined ? { groupBy: viewQuery.groupBy } : {}),
      ...(viewQuery.aggregations !== undefined ? { aggregations: viewQuery.aggregations } : {}),
      expandedGroups: [],
      expandedDetail: [],
      selection: serializeSelection(selection.get()),
    });
    const verify = columns.normalizeFor(ctx.adapter().columns, refs);
    if (!verify.ok) return err(verify.error);
    return ok(undefined);
  };

  const fetchSingleRange = (initial: Range, reason: FetchReason): void => {
    const rangeKeyResult = canonicalizeRange(initial);
    if (!rangeKeyResult.ok) return;
    const rangeKey = rangeKeyResult.value;
    const inFlightKey = `${query.rowKey()}|${rangeKey}`;
    if (inFlight.has(inFlightKey)) return;
    const controller = new AbortController();
    inFlight.set(inFlightKey, controller);
    const startIndex = initial.kind === "offset" ? initial.offset : 0;
    rowCache.markLoading(query.rowKey(), rangeKey, initial, startIndex);

    const rowQuery: Query<TRow> = query.toQuery(initial);

    const requestForViewKey = query.rowKey();
    const localGen = ++generation;
    const { request, result: pending } = requestRows(
      {
        reason,
        queryKey: requestForViewKey,
        scope: "root",
        block: initial.kind === "offset" ? initial.offset : null,
        priority: "visible",
        dedupeKey: `${requestForViewKey}|root|${initial.kind === "offset" ? initial.offset : rangeKey}`,
      },
      rowQuery,
      controller.signal,
    );
    void pending.then((result) => {
      if (inFlight.get(inFlightKey) === controller) inFlight.delete(inFlightKey);
      if (destroyed) {
        diagnostics.endRequest(request, "cancelled");
        return;
      }
      if (localGen !== generation || requestForViewKey !== query.rowKey()) {
        diagnostics.endRequest(request, staleOutcome(result));
        events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: requestForViewKey, rangeKey },
        });
        return;
      }
      diagnostics.endRequest(request, fetchOutcome(result));
      if (!result.ok) {
        if (result.error.kind === "aborted") return;
        rowCache.commitError(requestForViewKey, rangeKey, result.error);
        dispatchQueryEvent({
          kind: "visible-range-error",
          viewQueryKey: requestForViewKey,
          error: result.error,
        });
        return;
      }
      const response = result.value;
      projection.setAdapterPinned(response);
      const expectsGrouped = !!query.isGrouped();
      if (expectsGrouped && response.kind !== "grouped") {
        const validationError = gridError(
          "validation",
          "Adapter returned a flat response for a grouped query.",
        );
        rowCache.commitError(requestForViewKey, rangeKey, validationError);
        dispatchQueryEvent({
          kind: "visible-range-error",
          viewQueryKey: requestForViewKey,
          error: validationError,
        });
        return;
      }
      if (!expectsGrouped && response.kind !== "flat") {
        const validationError = gridError(
          "validation",
          "Adapter returned a grouped response for a flat query.",
        );
        rowCache.commitError(requestForViewKey, rangeKey, validationError);
        dispatchQueryEvent({
          kind: "visible-range-error",
          viewQueryKey: requestForViewKey,
          error: validationError,
        });
        return;
      }
      if (response.totalCount !== undefined) {
        latestEstimatedTotalCount = response.totalCount;
      }
      if (response.kind === "grouped" && response.groupCount !== undefined) {
        latestGroupCount = response.groupCount;
      }
      const responseItemCount =
        response.kind === "flat" ? response.rows.length : response.groups.length;
      const terminal =
        responseItemCount < initial.limit ||
        (initial.kind === "cursor" && response.nextCursor === undefined);
      if (terminal) {
        const observed = startIndex + responseItemCount;
        if (latestObservedTerminalCount === undefined || observed > latestObservedTerminalCount) {
          latestObservedTerminalCount = observed;
        }
      }
      const fetchedAt = scheduler.now();
      const successData: Parameters<typeof rowCache.commitSuccess>[2] = {
        fetchedAt,
        terminal,
      };
      if (response.kind === "flat") {
        successData.rows = response.rows;
        successData.rowIdByIndex = response.rows.map((r) => getRowId(r));
      } else {
        const renderRows = projection.entryRenderRows({ groups: response.groups });
        successData.groups = response.groups;
        successData.rowIdByIndex = renderRows.map(getRenderRowId);
        successData.length = renderRows.length;
      }
      if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
      if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
      if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
      rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
      if (response.kind === "grouped") groupTree.prune();
      projection.refresh();
      dispatchQueryEvent({
        kind: "visible-range-success",
        viewQueryKey: requestForViewKey,
        fetchedAt,
      });
      projection.republish();
      schedulePlanAndFetch();
    });
  };

  // The reason for the next "first block" fetch: "initial" until an adapter swap (D-4, §7.4).
  let firstFetchReason: FetchReason = { kind: "initial" };
  const issueInitialFetch = (): void => {
    if (destroyed) return;
    if (!started) return;
    const initial: Range =
      options.initialRange ??
      (ctx.capabilities().pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: maxRowsPerRequest }
        : { kind: "offset", offset: 0, limit: maxRowsPerRequest });
    const reason = firstFetchReason;
    firstFetchReason = { kind: "initial" };
    fetchSingleRange(initial, reason);
  };

  const invalidate = (
    reason?: string,
    source: Extract<FetchReason, { kind: "invalidate" }>["source"] = "adapter",
  ): AdapterResult<void> => {
    const guard = ensureNotDestroyed();
    if (guard) return guard;
    diagnostics.bumpEpoch();
    notePlanReason(
      reason !== undefined
        ? { kind: "invalidate", source, detail: reason }
        : { kind: "invalidate", source },
    );
    // A full refetch makes any pre-invalidate cell delta meaningless: `live.reset` clears the
    // transient flash ledger alongside the row/cache state (finding: invalidate is reached via
    // adapter onInvalidate, the grouped-view live-patch route, and the patch-queue
    // backpressure/overwhelmed path).
    resetData("invalidate");
    subscriptionsStore.update((s) => ({
      ...s,
      queryState: invalidateQueryState(s),
      pinnedTop: projection.pinnedTop(),
      pinnedBottom: projection.pinnedBottom(),
    }));
    schedulePlanAndFetch();
    return ok(undefined);
  };

  // ─── Export (stream d: createGridExport) ───────────────────────────────────────
  const gridExport = createGridExport<TRow>({
    ctx,
    guard: () => ensureNotDestroyed() ?? ensureRunning("exportData"),
    query,
    loadedRows: () => api.getLoadedRows(),
    formattedCellValue: (rowId, columnId) => api.getFormattedCellValue(rowId, columnId),
    selectionPayload: (filter) => selection.exportPayload(filter),
  });

  // ─── API ────────────────────────────────────────────────────────────────────
  // ─── View state (ADR-0023) ─────────────────────────────────────────────────────
  // Self-contained: reads the same fields getState() reads, caches the projection so it is
  // referentially stable between view changes, and derives change notifications from store
  // publications (no extra publish points).
  let viewStateCache:
    | {
        columns: GridState<TRow>["columns"];
        sort: unknown;
        groupBy: unknown;
        columnFilters: unknown;
        normalized: readonly NormalizedColumn<TRow>[];
        value: ViewState;
      }
    | undefined;
  let defaultViewStateCache:
    | { normalized: readonly NormalizedColumn<TRow>[]; value: ViewState }
    | undefined;
  const viewStateListeners = new Set<ViewStateListener>();
  let viewStateStoreUnsubscribe: (() => void) | undefined;
  let lastNotifiedViewState: ViewState | undefined;
  let viewStateOrigin: "user" | "api" = "user";
  const columnIdsForView = (): readonly string[] => columns.columns().map((c) => c.id);
  const notifyViewStateIfChanged = (): void => {
    if (!lastNotifiedViewState) return;
    const next = api.getViewState();
    if (next === lastNotifiedViewState) return;
    const facets = diffViewState(lastNotifiedViewState, next);
    lastNotifiedViewState = next;
    if (facets.length === 0) return;
    const change = { facets, origin: viewStateOrigin };
    for (const listener of Array.from(viewStateListeners)) listener(next, change);
  };

  const storeApi = createGridStoreApi<TRow>({
    store: subscriptionsStore,
    events,
    isDestroyed: () => destroyed,
    hasRow: (rowId) => projection.hasRow(rowId),
    visibleColumns: () => columns.visibleColumns(),
  });

  const api: GridApi<TRow> = {
    ...storeApi.api,
    getCapabilities() {
      return ctx.capabilities();
    },
    ...columns.api,
    ...gridExport.api,
    ...projection.api,
    getRowId(row) {
      return getRowId(row);
    },
    getLastChange(rowId, columnId) {
      return live.lastChange(rowId, columnId);
    },
    diagnostics: diagnostics.api,
    events: gridEventObservables(events),
    setFilter(filter) {
      return query.change(
        { programmaticFilter: filter, hasProgrammaticFilter: true },
        { debounceMs: filterDebounceMs },
      );
    },
    setColumnFilter(columnId, model) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const nextFilters: Record<string, ColumnFilterModel> = { ...currentColumnFilters };
      if (model === null) {
        delete nextFilters[columnId];
      } else {
        const normalizedModel = normalizeColumnFilterModel(model);
        if (normalizedModel) {
          const column = columns.byId(columnId);
          if (!column) {
            return err(gridError("validation", `Column "${columnId}" does not exist.`));
          }
          const operators = getColumnFilterOperators({
            column,
            capabilities: ctx.capabilities(),
          });
          if (!operators.includes(normalizedModel.op)) {
            return err(
              gridError(
                "validation",
                `Column filter operator "${normalizedModel.op}" is not supported for column "${columnId}".`,
              ),
            );
          }
          nextFilters[columnId] = normalizedModel;
        } else delete nextFilters[columnId];
      }
      return query.change(
        {
          columnFilters: Object.keys(nextFilters).length > 0 ? nextFilters : undefined,
          hasColumnFilters: true,
        },
        { debounceMs: filterDebounceMs },
      );
    },
    clearAllColumnFilters() {
      return query.change(
        { columnFilters: undefined, hasColumnFilters: true },
        { debounceMs: filterDebounceMs },
      );
    },
    getEffectiveFilterOperators(columnId) {
      const column = columns.byId(columnId);
      if (!column) return [];
      return getColumnFilterOperators({
        column,
        capabilities: ctx.capabilities(),
      });
    },
    getEffectiveFilter() {
      return query.committed().filter;
    },
    setSort(sort) {
      const previousSort = query.committed().sort;
      const result = query.change({ sort, hasSort: true }, { debounceMs: sortDebounceMs });
      if (result.ok && !sortClausesEqual(previousSort, query.committed().sort)) {
        events.sortChange.emit({
          sort: query.committed().sort,
          previousSort,
          source: "api",
        });
      }
      return result;
    },
    setGroupBy(groupBy) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const validation = validateGroupBy(
        groupBy,
        ctx.adapter().columns,
        ctx.capabilities().grouping,
      );
      if (!validation.ok) return validation;
      const previousGroupBy = query.committed().groupBy;
      const result = query.change({ groupBy, hasGroupBy: true }, { debounceMs: 0 });
      if (result.ok && !groupClausesEqual(previousGroupBy, query.committed().groupBy)) {
        groupTree.onGroupByChanged(previousGroupBy, query.committed().groupBy);
        events.groupByChange.emit({
          groupBy: query.committed().groupBy,
          previousGroupBy,
          source: "api",
        });
      }
      return result;
    },
    setAggregations(aggregations) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const validation = validateAggregations(
        aggregations,
        ctx.adapter().columns,
        ctx.capabilities().aggregations,
      );
      if (!validation.ok) return validation;
      const previousAggregations = query.committed().aggregations;
      const result = query.change({ aggregations, hasAggregations: true }, { debounceMs: 0 });
      if (
        result.ok &&
        !aggregationClausesEqual(previousAggregations, query.committed().aggregations)
      ) {
        events.aggregationsChange.emit({
          aggregations: query.committed().aggregations,
          previousAggregations,
          source: "api",
        });
      }
      return result;
    },
    ...groupTree.api,
    setRenderRowHeight(rowId, height) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!detailRowsEnabled) {
        return err(gridError("validation", "Detail rows are not enabled for this grid."));
      }
      if (!Number.isFinite(height) || height <= 0) {
        return err(gridError("validation", "setRenderRowHeight: height must be finite and > 0."));
      }
      if (measuredRenderRowHeights.get(rowId) === height) return ok(undefined);
      setMeasuredRenderRowHeight(rowId, height);
      projection.republish();
      return ok(undefined);
    },
    applyState(
      state: PersistedGridState<TRow> | ClearableGridStatePatch<TRow>,
      opts?: ApplyStateOptions,
    ): AdapterResult<void> {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const partial = opts?.partial === true;
      const currentState = api.getState();

      let effectiveState: GridState<TRow>;
      if (!partial) {
        effectiveState = migrateGridState(state as PersistedGridState<TRow>);
      } else {
        const patch = state as ClearableGridStatePatch<TRow>;
        const has = (key: keyof ClearableGridStatePatch<TRow>): boolean =>
          Object.prototype.hasOwnProperty.call(patch, key);

        // columns: top-level present clears all sub-keys; otherwise per-sub-key presence.
        const defaultColumns = columns.defaultState();
        let nextColumns = currentState.columns;
        if (has("columns")) {
          const cp = patch.columns;
          if (cp === undefined) {
            nextColumns = defaultColumns;
          } else {
            const hasSub = (k: keyof typeof cp): boolean =>
              Object.prototype.hasOwnProperty.call(cp, k);
            nextColumns = {
              order: hasSub("order")
                ? (cp.order ?? defaultColumns.order)
                : currentState.columns.order,
              widths: hasSub("widths") ? (cp.widths ?? {}) : currentState.columns.widths,
              hidden: hasSub("hidden") ? (cp.hidden ?? []) : currentState.columns.hidden,
              pinned: hasSub("pinned") ? (cp.pinned ?? {}) : currentState.columns.pinned,
            };
          }
        }

        effectiveState = {
          version: 3,
          columns: nextColumns,
          sort: has("sort") ? (patch.sort ?? []) : currentState.sort,
          expandedGroups: has("expandedGroups")
            ? (patch.expandedGroups ?? [])
            : currentState.expandedGroups,
          expandedDetail: has("expandedDetail")
            ? (patch.expandedDetail ?? [])
            : currentState.expandedDetail,
          selection: has("selection")
            ? (patch.selection ?? { kind: "explicit", rowIds: [] })
            : currentState.selection,
        };
        if (has("filter")) {
          if (patch.filter !== undefined) effectiveState.filter = patch.filter;
        } else if (currentState.filter !== undefined) {
          effectiveState.filter = currentState.filter;
        }
        if (has("columnFilters")) {
          effectiveState.columnFilters = patch.columnFilters ?? {};
        } else if (currentState.columnFilters !== undefined) {
          effectiveState.columnFilters = currentState.columnFilters;
        }
        // Clearing Table (design §3 T0.1): present-with-undefined clears groupBy/aggregations to
        // [] (empty array), NOT undefined — matching the sort default above.
        if (has("groupBy")) {
          effectiveState.groupBy = patch.groupBy ?? [];
        } else if (currentState.groupBy !== undefined) {
          effectiveState.groupBy = currentState.groupBy;
        }
        if (has("aggregations")) {
          effectiveState.aggregations = patch.aggregations ?? [];
        } else if (currentState.aggregations !== undefined) {
          effectiveState.aggregations = currentState.aggregations;
        }
      }
      if (opts?.onUnknownRef === "drop") {
        const known = columns.knownIds();
        if (effectiveState.sort) {
          effectiveState.sort = effectiveState.sort.filter((c) =>
            known.has(c.field as unknown as string),
          );
        }
        if (effectiveState.groupBy) {
          effectiveState.groupBy = effectiveState.groupBy.filter((c) =>
            known.has(c.field as unknown as string),
          );
        }
        if (effectiveState.aggregations) {
          effectiveState.aggregations = effectiveState.aggregations.filter((c) =>
            c.field === undefined ? true : known.has(c.field as unknown as string),
          );
        }
      }
      const v = validateApplyState(effectiveState);
      if (!v.ok) return v;
      const processed = processColumnFilters({
        columnFilters: effectiveState.columnFilters,
        programmaticFilter: effectiveState.filter,
        columns: columns.columns(),
        capabilities: ctx.capabilities(),
      });
      if (!processed.ok) return processed;
      const previousSort = query.committed().sort;
      const previousGroupBy = query.committed().groupBy;
      const previousAggregations = query.committed().aggregations;
      const previousExpandedGroups = groupTree.expanded();
      const previousExpandedDetail = projection.expandedDetail();
      const previousKey = query.rowKey();
      const previousViewQuery = currentViewQuery;
      const previousSelection = selection.get();
      columns.setColumnsState(effectiveState.columns);
      currentProgrammaticFilter = effectiveState.filter;
      currentColumnFilters = processed.value.columnFilters;
      const nextViewQuery: ViewQueryState = {};
      if (processed.value.filter !== undefined) nextViewQuery.filter = processed.value.filter;
      if (effectiveState.sort !== undefined) nextViewQuery.sort = effectiveState.sort;
      if (effectiveState.groupBy !== undefined) nextViewQuery.groupBy = effectiveState.groupBy;
      if (effectiveState.aggregations !== undefined) {
        nextViewQuery.aggregations = effectiveState.aggregations;
      }
      currentViewQuery = nextViewQuery;
      currentViewQueryKey = computeViewKey(currentViewQuery);
      groupTree.assign(
        groupClausesEqual(previousGroupBy, query.committed().groupBy)
          ? [...effectiveState.expandedGroups]
          : [],
      );
      projection.assignExpandedDetail(effectiveState.expandedDetail);
      pendingInitialColumnFilterWarnings = [];
      const stateChangesViewQuery = previousKey !== query.rowKey();
      if (stateChangesViewQuery) {
        diagnostics.bumpEpoch();
        fetch.noteReason({
          kind: "query-changed",
          facets: changedQueryFacets(previousViewQuery, currentViewQuery),
        });
        resetData("query", { fromApplyState: true });
      }
      const restoredSelection = deserializeSelection(effectiveState.selection);
      // A restore that fails the all-matching ingress invariant auto-clears (tagged
      // 'view-change' rather than 'state').
      const resolvedSelection = selection.resolveRestored(
        restoredSelection,
        query.committed().filter,
      );
      const selectionAutoCleared = resolvedSelection !== restoredSelection;
      subscriptionsStore.update((s) => {
        const next: GridSnapshot<TRow> = {
          ...s,
          columnLayout: columns.layout(),
          selection: resolvedSelection,
        };
        if (currentColumnFilters !== undefined) next.columnFilters = currentColumnFilters;
        else delete (next as { columnFilters?: ColumnFiltersState }).columnFilters;
        if (stateChangesViewQuery) {
          next.queryState = startQueryState(s, query.rowKey());
          next.pinnedTop = projection.pinnedTop();
          next.pinnedBottom = projection.pinnedBottom();
        }
        return next;
      });
      emitColumnFilterWarnings(processed.value.warnings);
      if (stateChangesViewQuery) fetch.demand();
      if (!sortClausesEqual(previousSort, query.committed().sort)) {
        events.sortChange.emit({
          sort: query.committed().sort,
          previousSort,
          source: "state",
        });
      }
      if (!groupClausesEqual(previousGroupBy, query.committed().groupBy)) {
        events.groupByChange.emit({
          groupBy: query.committed().groupBy,
          previousGroupBy,
          source: "state",
        });
      }
      if (!aggregationClausesEqual(previousAggregations, query.committed().aggregations)) {
        events.aggregationsChange.emit({
          aggregations: query.committed().aggregations,
          previousAggregations,
          source: "state",
        });
      }
      if (!stringArraysEqual(previousExpandedGroups, groupTree.expanded())) {
        events.groupExpansionChange.emit({
          expandedGroups: groupTree.expanded(),
          previousExpandedGroups,
          source: "state",
        });
      }
      if (!stringArraysEqual(previousExpandedDetail, projection.expandedDetail())) {
        projection.refresh();
        projection.republish();
        events.detailExpansionChange.emit({
          expandedDetail: projection.expandedDetail(),
          previousExpandedDetail,
          source: "state",
        });
      }
      if (!selectionsEqual(previousSelection, resolvedSelection)) {
        events.selectionChange.emit({
          selection: resolvedSelection,
          previousSelection,
          source: selectionAutoCleared ? "view-change" : "state",
        });
      }
      return ok(undefined);
    },
    getState() {
      const snap = subscriptionsStore.getSnapshot();
      const stateSelection: GridStateSelection<TRow> = serializeSelection(snap.selection);
      const result: GridState<TRow> = {
        version: 3,
        columns: columns.columnsState(),
        sort: query.committed().sort,
        expandedGroups: groupTree.expanded(),
        expandedDetail: projection.expandedDetail(),
        selection: stateSelection,
      };
      if (currentProgrammaticFilter !== undefined) result.filter = currentProgrammaticFilter;
      if (currentColumnFilters !== undefined) result.columnFilters = currentColumnFilters;
      if (query.committed().groupBy !== undefined) result.groupBy = query.committed().groupBy;
      if (query.committed().aggregations !== undefined) {
        result.aggregations = query.committed().aggregations;
      }
      return result;
    },
    getDefaultState() {
      return buildDefaultState(columns.columns());
    },
    getViewState() {
      const c = viewStateCache;
      if (
        c &&
        c.columns === columns.columnsState() &&
        c.sort === query.committed().sort &&
        c.groupBy === query.committed().groupBy &&
        c.columnFilters === currentColumnFilters &&
        c.normalized === columns.columns()
      ) {
        return c.value;
      }
      const fresh = viewStateFromGridState<TRow>(
        {
          columns: columns.columnsState(),
          sort: query.committed().sort,
          ...(query.committed().groupBy !== undefined
            ? { groupBy: query.committed().groupBy }
            : {}),
          ...(currentColumnFilters !== undefined ? { columnFilters: currentColumnFilters } : {}),
        },
        columnIdsForView(),
      );
      const value = c && diffViewState(c.value, fresh).length === 0 ? c.value : fresh;
      viewStateCache = {
        columns: columns.columnsState(),
        sort: query.committed().sort,
        groupBy: query.committed().groupBy,
        columnFilters: currentColumnFilters,
        normalized: columns.columns(),
        value,
      };
      return value;
    },
    getDefaultViewState() {
      if (defaultViewStateCache?.normalized !== columns.columns()) {
        defaultViewStateCache = {
          normalized: columns.columns(),
          value: viewStateFromGridState<TRow>(
            buildDefaultState(columns.columns()),
            columnIdsForView(),
          ),
        };
      }
      return defaultViewStateCache.value;
    },
    applyViewState(state, options) {
      const guard = ensureNotDestroyed();
      if (guard && !guard.ok) return err(guard.error);
      const decoded = decodeViewState(state);
      if (!decoded.ok) return decoded;
      const { state: next, dropped } = resolveViewStateRefs(
        decoded.value.state,
        columnIdsForView(),
      );
      if (dropped.length > 0 && options?.onUnknownRef === "error") {
        const refs = dropped.map((d) => `${d.facet}:${d.ref}`).join(", ");
        return err(gridError("validation", `View state references unknown columns (${refs}).`));
      }
      const facets = diffViewState(api.getViewState(), next);
      if (facets.length === 0) return ok({ dropped });
      viewStateOrigin = "api";
      try {
        const applied = api.applyState(viewStateToPatch<TRow>(next, facets), { partial: true });
        if (!applied.ok) return applied;
        notifyViewStateIfChanged();
      } finally {
        viewStateOrigin = "user";
      }
      return ok({ dropped });
    },
    resetViewState() {
      return api.applyViewState(api.getDefaultViewState());
    },
    subscribeViewState(listener) {
      if (destroyed) return () => {};
      viewStateListeners.add(listener);
      if (!viewStateStoreUnsubscribe) {
        lastNotifiedViewState = api.getViewState();
        viewStateStoreUnsubscribe = subscriptionsStore.subscribe(notifyViewStateIfChanged);
      }
      return () => {
        viewStateListeners.delete(listener);
        if (viewStateListeners.size === 0 && viewStateStoreUnsubscribe) {
          viewStateStoreUnsubscribe();
          viewStateStoreUnsubscribe = undefined;
          lastNotifiedViewState = undefined;
        }
      };
    },
    ...selection.api,
    get status() {
      return lifecycle.status;
    },
    start() {
      if (lifecycle.isDestroyed()) return lifecycleErr(lifecycle.status, "start");
      // The machine flips to `running` before any side effect, so a re-entrant start() is a no-op.
      if (!lifecycle.start()) return ok(undefined);
      started = true;
      diagnostics.emitLifecycle({ kind: "started", gridId: diagnostics.gridId });
      if (!startedOnce) {
        startedOnce = true;
        emitColumnFilterWarnings(pendingInitialColumnFilterWarnings);
        pendingInitialColumnFilterWarnings = [];
      }
      if (subscriptionsStore.getSnapshot().queryState.kind === "idle") {
        dispatchQueryEvent({ kind: "start-query", viewQueryKey: query.rowKey() });
      }
      scheduleStartFetch();
      live.attach();
      groupTree.start();
      return ok(undefined);
    },
    stop() {
      if (lifecycle.isDestroyed()) return lifecycleErr(lifecycle.status, "stop");
      if (!lifecycle.stop()) return ok(undefined);
      started = false;
      diagnostics.emitLifecycle({ kind: "stopped", gridId: diagnostics.gridId });
      haltActivity();
      return ok(undefined);
    },
    setAdapter(next) {
      if (lifecycle.isDestroyed()) return lifecycleErr(lifecycle.status, "setAdapter");
      if (next === adapter) return ok(undefined);
      const nextCapabilities = next.capabilities;

      // Validate the current view state against the new schema before touching anything, so an
      // incompatible adapter leaves the grid exactly as it was (D-4).
      const groupValidation = validateGroupBy(
        query.committed().groupBy,
        next.columns,
        nextCapabilities.grouping,
      );
      if (!groupValidation.ok) return err(groupValidation.error);
      const aggregationValidation = validateAggregations(
        query.committed().aggregations,
        next.columns,
        nextCapabilities.aggregations,
      );
      if (!aggregationValidation.ok) return err(aggregationValidation.error);
      const renormalized = columns.normalizeFor(next.columns);
      if (!renormalized.ok) return err(renormalized.error);
      const nextNormalized = renormalized.value;
      // Every query reference (sort/filter/group/aggregation) must resolve in the new schema.
      const nextIds = new Set<string>(nextNormalized.map((column) => column.id));
      for (const column of next.columns) {
        if ("field" in column && typeof column.field === "string") nextIds.add(column.field);
      }
      const refs = extractStateRefs(api.getState());
      const missing = [...refs.sortIds, ...refs.filterIds, ...refs.groupIds, ...refs.aggIds].find(
        (id) => !nextIds.has(id),
      );
      if (missing !== undefined) {
        return err(
          gridError("validation", `setAdapter: the new schema has no column "${missing}".`),
        );
      }
      const nextFilters = processColumnFilters({
        columnFilters: currentColumnFilters,
        programmaticFilter: currentProgrammaticFilter,
        columns: nextNormalized,
        capabilities: nextCapabilities,
      });
      if (!nextFilters.ok) return err(nextFilters.error);
      const nextLayout = columns.layout(columns.columnsState(), nextNormalized);
      if (visibleColumnCount(nextLayout) === 0) {
        return err(gridError("validation", "At least one column must remain visible."));
      }
      const nextViewQuery: ViewQueryState = { ...currentViewQuery };
      if (nextFilters.value.filter !== undefined) nextViewQuery.filter = nextFilters.value.filter;
      else delete nextViewQuery.filter;
      let nextKey: string;
      try {
        nextKey = computeViewKey(nextViewQuery);
      } catch (e) {
        if (e instanceof GridConfigError) return err(e.gridError);
        throw e;
      }

      // Commit: stop everything bound to the old adapter, then swap.
      haltActivity();
      diagnostics.bumpEpoch();
      diagnostics.noteAdapterSwap(); // emits the "adapter-swapped" lifecycle event
      firstFetchReason = { kind: "adapter-swap" };
      adapter = next;
      capabilities = nextCapabilities;
      const nextMode = selectPlanner(nextCapabilities);
      if (nextMode !== plannerMode) {
        plannerMode = nextMode;
        rowCache = buildRowCache(nextMode);
      } else {
        rowCache.clear();
      }
      columns.commit(nextNormalized);
      currentColumnFilters = nextFilters.value.columnFilters;
      currentViewQuery = nextViewQuery;
      currentViewQueryKey = nextKey;
      resetData("adapter-swap");
      emitColumnFilterWarnings(nextFilters.value.warnings);

      subscriptionsStore.update((s) => {
        const nextSnapshot: GridSnapshot<TRow> = {
          ...s,
          queryState: started
            ? { kind: "loading", viewQueryKey: query.rowKey() }
            : { kind: "idle" },
          rows: [],
          rowsStartIndex: 0,
          rowsStartOffset: 0,
          rowIdByIndex: [],
          renderRowMetrics: computeRenderRowMetrics([], () => rowHeight),
          pinnedTop: projection.pinnedTop(),
          pinnedBottom: projection.pinnedBottom(),
          viewport: { ...s.viewport, scrollTop: 0 },
          columnLayout: nextLayout,
        };
        if (currentColumnFilters === undefined) delete nextSnapshot.columnFilters;
        else nextSnapshot.columnFilters = currentColumnFilters;
        return nextSnapshot;
      });
      subscriptionsStore.notifyViewport();
      // Selection belongs to the old dataset (D-4): clear it (emits selectionChange when non-empty).
      selection.set(emptySelection<TRow>(), "api");

      if (started) {
        live.attach();
        scheduleStartFetch();
      }
      return ok(undefined);
    },
    refetch() {
      const guard = ensureNotDestroyed() ?? ensureRunning("refetch");
      if (guard) return guard;
      // Re-fetch currently visible/loaded ranges by clearing them and replanning.
      diagnostics.bumpEpoch();
      notePlanReason({ kind: "refresh", mode: "reset", source: "api" });
      resetData("refresh");
      subscriptionsStore.update((s) => ({
        ...s,
        queryState: invalidateQueryState(s),
        pinnedTop: projection.pinnedTop(),
        pinnedBottom: projection.pinnedBottom(),
      }));
      schedulePlanAndFetch();
      return ok(undefined);
    },
    invalidate(reason) {
      const guard = ensureNotDestroyed() ?? ensureRunning("invalidate");
      if (guard) return guard;
      return invalidate(reason);
    },
    destroy() {
      if (!lifecycle.destroy()) return;
      destroyed = true;
      diagnostics.emitLifecycle({ kind: "destroyed", gridId: diagnostics.gridId });
      started = false;
      // Aborts row-range AND group-children requests (childGroupInFlight leak fix, INV-13).
      haltActivity();
      clearMeasuredRenderRowHeights();
      live.dispose();
      subscriptionsStore.destroy();
      groupTree.dispose();
      diagnostics.dispose(); // INV-13: 0 listeners after destroy
    },
    setViewport(viewport) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const base = liveViewport(subscriptionsStore.getSnapshot());
      const next: ViewportState = { ...base, ...viewport };
      if (
        next.scrollTop === base.scrollTop &&
        next.scrollLeft === base.scrollLeft &&
        next.containerHeight === base.containerHeight &&
        next.containerWidth === base.containerWidth &&
        next.rowHeight === base.rowHeight
      ) {
        return ok(undefined);
      }
      const geometryChanged =
        next.containerHeight !== base.containerHeight ||
        next.containerWidth !== base.containerWidth ||
        next.rowHeight !== base.rowHeight;
      if (geometryChanged) {
        pendingViewport = undefined;
        subscriptionsStore.update((s) => ({ ...s, viewport: next }));
      } else {
        // Scroll offsets: published by this frame's projection (≤ 1 publication per frame).
        pendingViewport = next;
      }
      subscriptionsStore.notifyViewport();
      scheduleScrollEmit();
      fetch.demand();
      return ok(undefined);
    },
    scrollToRow(rowId, opts) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const id = subscriptionsStore.nextIntentId();
      const request = opts !== undefined ? { id, rowId, opts } : { id, rowId };
      const snap = subscriptionsStore.getSnapshot();

      // In-projection (already in the visible window): a mounted node exists; usePendingIntents
      // DOM-refines it. `rowIdByIndex` is the visible projection, not the whole cache.
      if (snap.rowIdByIndex.includes(rowId)) {
        subscriptionsStore.update((s) => ({ ...s, pendingScrollRequest: request }));
        return ok(undefined);
      }

      // Cached off-projection: resolve the projected (detail-inclusive) pixel top by mirroring
      // projectVisibleRange's entry walk, set scrollTop so the row mounts, then DOM-refine via the
      // pending request. Mapping through the same projection absorbs inserted detail rows (which
      // findAbsoluteIndexByRowId's leaf coordinates miss for flat entries) and variable detail-row
      // heights, so the target reliably lands inside the projected window before the DOM refine.
      const projected = projection.resolveScroll(rowId);
      if (projected === undefined) {
        return err(
          gridError("validation", `scrollToRow: row "${rowId}" is not in the loaded window.`),
        );
      }
      // computeVisibleRange recovers the first visible row as floor(scrollTop / rowHeight) in
      // PROJECTED-index space (uniform rowHeight). Anchoring on the projected index — not the leaf
      // index, and not the raw pixel top (which detail-row heights would overshoot) — lands the
      // target inside the projected window so it mounts; the pending request's scrollIntoView then
      // pixel-refines for variable detail-row heights.
      const targetScrollTop = Math.max(0, projected.index * snap.viewport.rowHeight);
      nextScrollEmitSource = "api";
      const scrolledViewport = { ...liveViewport(snap), scrollTop: targetScrollTop };
      pendingViewport = undefined;
      subscriptionsStore.update((s) => ({
        ...s,
        viewport: scrolledViewport,
        pendingScrollRequest: request,
      }));
      subscriptionsStore.notifyViewport();
      scheduleScrollEmit();
      fetch.demand();
      return ok(undefined);
    },
  };

  // No gridKey exists before the P0 lifecycle work; the grid id stands in for it.
  diagnostics.emitLifecycle({
    kind: "created",
    gridId: diagnostics.gridId,
    gridKey: diagnostics.gridId,
  });

  // Boot.
  if (enabled) {
    api.start();
  }

  return api;
};
