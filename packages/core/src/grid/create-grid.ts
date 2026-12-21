import type { AdapterCapabilities } from "../adapter/capabilities";
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Query,
  Range,
  SortClause,
} from "../adapter/query";
import { getColumnValue } from "../columns/column-def";
import type { ExportRequest, ExportSelectionPayload } from "../adapter/export-request";
import { buildCsv } from "../export/build-csv";
import {
  extractColumnHeader,
  extractExportColumns,
  extractRowValuesRaw,
} from "../export/extract-row-values";
import type { ColumnFilterModel, ColumnFiltersState } from "../filtering/column-filter-model";
import {
  getColumnFilterOperators,
  normalizeColumnFilterModel,
} from "../filtering/column-filter-model";
import { processColumnFilters, type ColumnFilterWarning } from "../filtering/column-filter-process";
import type { BMeshMessages } from "../i18n/messages";
import type { LastChange, Patch, PatchObserver } from "../live/patch";
import type { GroupChildren, GroupRow } from "../grouping/group-rows";
import {
  deserializeSelection,
  serializeSelection,
  type GridStateSelection,
  type Selection,
} from "../selection/selection";
import { buildAllMatchingScope } from "../selection/all-matching-scope";
import { computeColumnLayout, type ColumnLayoutState } from "./column-layout";
import { normalizeColumns } from "./column-normalization";
import type { FormatContext, NormalizedColumn } from "./column-overlay";
import type { RowFormatConfig } from "./conditional-format";
import { clearIntlFormatterCaches, defaultFormatValue } from "./default-format-value";
import {
  createDiagnostics,
  trackedRequest,
  type TrackedRequest,
  type TrackedRequestInit,
} from "../diagnostics/diagnostics";
import type { FetchOutcome, FetchReason, QueryFacet } from "../diagnostics/fetch-reason";
import type { CellContextMenuEvent, HeaderContextMenuEvent, RowContextMenuEvent } from "./events";
import { createGridEventChannels, gridEventObservables } from "./internal/events";
import { createTaskScope } from "./internal/task-scope";
import type {
  BlockCacheView,
  FetchScheduler,
  GroupTree,
  LiveController,
  SelectionStore,
  GridContext,
  QueryController,
  ResetKind,
  SetViewQueryInput,
} from "./internal/seams";
import type { ApplyStateOptions, CreateGridOptions, ExportResult, GridApi } from "./grid-api";
import type { GridSnapshot } from "./grid-snapshot";
import {
  migrateGridState,
  type ClearableGridStatePatch,
  type GridState,
  type PersistedGridState,
} from "./grid-state";
import { reduceQueryState, type LastGoodSnapshot, type StateEvent } from "./grid-state-machine";
import { buildGroupScopeFilter, remainingGroupClauses } from "./group-scope";
import { createHighlightStore } from "./highlights";
import { mergeLastChange } from "./last-change";
import { createPatchQueue } from "./patch-queue";
import { canonicalizeQuery, canonicalizeRange, canonicalizeViewQuery } from "./query-key";
import {
  computeTotalForScrollExtent,
  planRanges,
  selectPlanner,
  type PlannerMode,
} from "./range-planner";
import { createRowCache, type RowCacheEntry } from "./row-cache";
import { createDefaultScheduler } from "./scheduler";
import { getDefaultState as buildDefaultState } from "./state-codec";
import { createSubscriptionsStore } from "./subscriptions";
import { validateAggregations, validateGroupBy } from "./group-validation";
import {
  computeRenderRowMetrics,
  flattenRenderRows,
  getRenderRowId,
  insertDetailRows,
  type RenderRow,
  type RenderRowMetrics,
} from "./render-row";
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
  groupClausesPrefix,
  selectionsEqual,
  sortClausesEqual,
  stringArraysEqual,
  uniqueStrings,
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

const defaultColumnsState = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
): GridState<TRow>["columns"] => ({
  order: normalized.map((c) => c.id),
  widths: {},
  hidden: [],
  pinned: {},
});

const visibleColumnCount = <TRow>(layout: ColumnLayoutState<TRow>): number =>
  layout.visibleStart.length + layout.visibleMain.length + layout.visibleEnd.length;

const readColumnValue = <TRow>(col: NormalizedColumn<TRow>, row: TRow): unknown => {
  if (col.kind === "schema") return getColumnValue(col.column, row);
  const valueGetter = col.overlay.valueGetter;
  return valueGetter ? valueGetter(row) : undefined;
};

export const createGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> => {
  // `let`: replaced in place by `setAdapter` (D-4). Every closure reads the current binding.
  let adapter = options.adapter;
  const getRowId = options.getRowId;
  const enabled = options.enabled !== false;
  let locale = options.locale ?? "en-US";
  let messages: BMeshMessages = options.messages ?? {};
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
  let currentOverlays = options.columns ?? [];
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

  const stateRefs = extractStateRefs(initialState);
  const normalizeResult = normalizeColumns<TRow>({
    schema: adapter.columns,
    overlays: currentOverlays,
    stateRefs,
  });
  if (!normalizeResult.ok) throw new GridConfigError(normalizeResult.error);
  let normalized = normalizeResult.value;
  const indexColumns = (columns: readonly NormalizedColumn<TRow>[]) =>
    new Map(columns.map((column) => [column.id, column] as const));
  /** O(1) column lookup for the per-cell paths (getCellValue/getFormattedCellValue). */
  let normalizedById = indexColumns(normalized);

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

  const highlights = createHighlightStore();

  const formatContext: FormatContext = {
    get locale() {
      return locale;
    },
    get messages() {
      return messages;
    },
    now: () => scheduler.now(),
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
    const knownInitialIds = new Set(normalized.map((c) => c.id));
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
    columns: normalized,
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

  const initialColumnsState: GridState<TRow>["columns"] =
    initialState?.columns ?? defaultColumnsState(normalized);

  const initialColumnLayout: ColumnLayoutState<TRow> = computeColumnLayout(
    normalized,
    initialColumnsState,
    { defaultWidth: 120 },
  );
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

  const staticPinnedTop = [...(options.pinnedTop ?? [])];
  const staticPinnedBottom = [...(options.pinnedBottom ?? [])];
  let adapterPinnedTop: readonly TRow[] = [];
  let adapterPinnedBottom: readonly TRow[] = [];
  let mergedPinnedTopCache: readonly TRow[] | undefined;
  let mergedPinnedTopAdapterRef: readonly TRow[] | undefined;
  let mergedPinnedBottomCache: readonly TRow[] | undefined;
  let mergedPinnedBottomAdapterRef: readonly TRow[] | undefined;
  const mergedPinnedTop = (): readonly TRow[] => {
    if (mergedPinnedTopCache && mergedPinnedTopAdapterRef === adapterPinnedTop) {
      return mergedPinnedTopCache;
    }
    mergedPinnedTopAdapterRef = adapterPinnedTop;
    mergedPinnedTopCache =
      staticPinnedTop.length === 0
        ? adapterPinnedTop
        : adapterPinnedTop.length === 0
          ? staticPinnedTop
          : [...staticPinnedTop, ...adapterPinnedTop];
    return mergedPinnedTopCache;
  };
  const mergedPinnedBottom = (): readonly TRow[] => {
    if (mergedPinnedBottomCache && mergedPinnedBottomAdapterRef === adapterPinnedBottom) {
      return mergedPinnedBottomCache;
    }
    mergedPinnedBottomAdapterRef = adapterPinnedBottom;
    mergedPinnedBottomCache =
      adapterPinnedBottom.length === 0
        ? staticPinnedBottom
        : staticPinnedBottom.length === 0
          ? adapterPinnedBottom
          : [...adapterPinnedBottom, ...staticPinnedBottom];
    return mergedPinnedBottomCache;
  };
  const clearAdapterPinnedRows = (): void => {
    adapterPinnedTop = [];
    adapterPinnedBottom = [];
  };

  const initialSnapshot: GridSnapshot<TRow> = {
    queryState: enabled ? { kind: "loading", viewQueryKey: query.rowKey() } : { kind: "idle" },
    locale,
    rows: [],
    rowsStartIndex: 0,
    rowsStartOffset: 0,
    rowIdByIndex: [],
    renderRowMetrics: computeRenderRowMetrics([], () => rowHeight),
    pinnedTop: mergedPinnedTop(),
    pinnedBottom: mergedPinnedBottom(),
    viewport: initialViewport,
    columnLayout: initialColumnLayout,
    highlights: highlights.snapshot(),
    messages,
    ...(rowFormat !== undefined ? { rowFormat } : {}),
    selection: resolvedInitialSelection,
  };
  if (currentColumnFilters !== undefined) initialSnapshot.columnFilters = currentColumnFilters;

  const subscriptionsStore = createSubscriptionsStore<GridSnapshot<TRow>>(initialSnapshot);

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
  // Transient per-(rowId, field) live-update delta ledger. Never serialized.
  const lastChangeByCell = new Map<string, LastChange>();
  const lastChangeKey = (rowId: string, field: string): string => `${rowId}|${field}`;
  const clearLastChangeForRow = (rowId: string): void => {
    const prefix = `${rowId}|`;
    for (const key of lastChangeByCell.keys()) {
      if (key.startsWith(prefix)) lastChangeByCell.delete(key);
    }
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
  let adapterUnsubscribe: (() => void) | undefined;
  let nextRequestId = 1;

  // Latest totalCount sourced from adapter responses.
  let latestEstimatedTotalCount: number | undefined;
  let latestObservedTerminalCount: number | undefined;
  // Latest top-level group count sourced from grouped adapter responses (T0.9).
  // Drives the grouped scroll extent independently of the leaf totalCount.
  let latestGroupCount: number | undefined;
  let currentColumnsState = initialColumnsState;
  let expandedGroups: readonly string[] = [...(initialState?.expandedGroups ?? [])];
  let expandedDetail = uniqueStrings(initialState?.expandedDetail ?? []);
  const measuredRenderRowHeights = new Map<string, number>();
  const childGroupCache = new Map<string, GroupChildren<TRow>>();
  /** Group expansions requested while not running (INV-2); loaded on start(). */
  const deferredGroupLoads = new Map<
    string,
    { group: GroupRow<TRow>; childQuery: Query<TRow>; cacheKey: string }
  >();
  const childGroupInFlight = new Map<string, AbortController>();
  const abortChildGroupRequests = (): void => {
    childGroupInFlight.forEach((controller) => controller.abort());
    childGroupInFlight.clear();
  };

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

  const rowById = new Map<string, TRow>();
  const renderRowById = new Map<string, RenderRow<TRow>>();

  const clearRowMaps = (): void => {
    rowById.clear();
    renderRowById.clear();
  };

  const getRenderRowHeight = (row: RenderRow<TRow>): number =>
    row.kind === "detail"
      ? (measuredRenderRowHeights.get(row.rowId) ?? detailRowEstimatedHeight)
      : rowHeight;

  const getRenderRowMetrics = (rows: readonly RenderRow<TRow>[]) =>
    computeRenderRowMetrics(rows, getRenderRowHeight);

  /** Bumped on every measured-height change; part of the projection memo key. */
  let measuredHeightsVersion = 0;
  /** Bumped whenever cached group objects gain children in place (attachGroupChildren). */
  let groupChildrenVersion = 0;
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

  const flattenEntry = (entry: {
    rows?: readonly TRow[];
    groups?: readonly GroupRow<TRow>[];
  }): RenderRow<TRow>[] => {
    const bodyRows = flattenRenderRows({
      ...(entry.rows !== undefined ? { rows: entry.rows } : {}),
      ...(entry.groups !== undefined ? { groups: entry.groups } : {}),
      expanded: new Set(groupTree.expanded()),
      getRowId,
    });
    return detailRowsEnabled ? insertDetailRows(bodyRows, new Set(expandedDetail)) : bodyRows;
  };

  /**
   * Projection memo (council item 4): an entry's flattened render rows and metrics are reused
   * until something they depend on changes — the entry's rows/groups arrays, the expansion
   * arrays (replaced, never mutated), children attached in place, or measured detail heights.
   * Before, every projection (every scroll frame) re-flattened every cached entry.
   */
  interface EntryProjection {
    rows: readonly TRow[] | undefined;
    groups: readonly GroupRow<TRow>[] | undefined;
    expandedGroups: readonly string[];
    expandedDetail: readonly string[];
    childrenVersion: number;
    renderRows: RenderRow<TRow>[];
    metricsVersion: number;
    metrics: RenderRowMetrics | undefined;
  }
  const entryProjections = new WeakMap<object, EntryProjection>();
  const projectEntry = (entry: {
    rows?: readonly TRow[];
    groups?: readonly GroupRow<TRow>[];
  }): EntryProjection => {
    const cached = entryProjections.get(entry);
    if (
      cached &&
      cached.rows === entry.rows &&
      cached.groups === entry.groups &&
      cached.expandedGroups === groupTree.expanded() &&
      cached.expandedDetail === expandedDetail &&
      cached.childrenVersion === groupTree.version()
    ) {
      return cached;
    }
    const projection: EntryProjection = {
      rows: entry.rows,
      groups: entry.groups,
      expandedGroups: groupTree.expanded(),
      expandedDetail,
      childrenVersion: groupTree.version(),
      renderRows: flattenEntry(entry),
      metricsVersion: -1,
      metrics: undefined,
    };
    entryProjections.set(entry, projection);
    return projection;
  };

  const getEntryRenderRows = (entry: {
    rows?: readonly TRow[];
    groups?: readonly GroupRow<TRow>[];
  }): RenderRow<TRow>[] => projectEntry(entry).renderRows;

  const getEntryMetrics = (entry: {
    rows?: readonly TRow[];
    groups?: readonly GroupRow<TRow>[];
  }): RenderRowMetrics => {
    const projection = projectEntry(entry);
    if (projection.metrics === undefined || projection.metricsVersion !== measuredHeightsVersion) {
      projection.metrics = getRenderRowMetrics(projection.renderRows);
      projection.metricsVersion = measuredHeightsVersion;
    }
    return projection.metrics;
  };

  const refreshProjectionMetadata = (): void => {
    fetch.cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (entry.state !== "success" || !entry.groups) return;
      const renderRows = getEntryRenderRows(entry);
      entry.length = renderRows.length;
      entry.rowIdByIndex = renderRows.map(getRenderRowId);
    });
  };

  const refreshRowByIdFromCache = (): void => {
    clearRowMaps();
    fetch.cache.forEach(query.rowKey(), (_key, entry) => {
      if (entry.state !== "success") return;
      for (const renderRow of getEntryRenderRows(entry)) {
        renderRowById.set(renderRow.rowId, renderRow);
        if (renderRow.kind === "data") rowById.set(renderRow.rowId, renderRow.row);
      }
    });
  };

  const refreshDetailRuntimeFromCache = (): void => {
    refreshProjectionMetadata();
    refreshRowByIdFromCache();
  };

  const updateCachedDataRenderRow = (rowId: string, row: TRow): void => {
    const renderRow = renderRowById.get(rowId);
    if (renderRow?.kind === "data") renderRowById.set(rowId, { ...renderRow, row });
  };

  const buildLastGood = (snap: GridSnapshot<TRow>): LastGoodSnapshot<TRow> | undefined => {
    const qs = snap.queryState;
    if (qs.kind === "success") {
      const lg: LastGoodSnapshot<TRow> = {
        viewQueryKey: qs.viewQueryKey,
        rows: snap.rows,
        fetchedAt: qs.fetchedAt,
      };
      if (snap.totalCount !== undefined) lg.totalCount = snap.totalCount;
      return lg;
    }
    if (qs.kind === "refreshing" || qs.kind === "error") {
      return qs.lastGood;
    }
    return undefined;
  };

  const resetTotalTracking = (): void => {
    latestEstimatedTotalCount = undefined;
    latestObservedTerminalCount = undefined;
    latestGroupCount = undefined;
  };

  const computeScrollExtentRows = (
    snap: GridSnapshot<TRow>,
    opts?: { provisional?: boolean },
  ): number => {
    const totals = fetch.totals();
    const loadedExpandedDetailCount = (): number => {
      let count = 0;
      for (const rowId of expandedDetail) {
        if (rowById.has(rowId)) count += 1;
      }
      return count;
    };
    const provisionalRowsNeeded = (): number =>
      Math.ceil(
        (snap.viewport.scrollTop + snap.viewport.containerHeight) / snap.viewport.rowHeight,
      ) + prefetchRows;
    if (query.isGrouped()) {
      // Top-level group count reserves scroll space for not-yet-loaded top-level
      // groups (T0.9), while the loaded projected row count accounts for expanded
      // group children and detail rows. The extent is the larger of the two: the
      // group count is a floor for incremental scroll; expansion grows past it.
      const loaded = fetch.cache.loadedRowCount(query.rowKey());
      const extent = totals.groupCount !== undefined ? Math.max(totals.groupCount, loaded) : loaded;
      return opts?.provisional ? Math.max(extent, provisionalRowsNeeded()) : extent;
    }
    if (fetch.plannerMode !== "random-access") {
      return fetch.cache.loadedRowCount(query.rowKey()) + loadedExpandedDetailCount();
    }
    const known = computeTotalForScrollExtent({
      precision: ctx.capabilities().totalCount,
      ...(totals.estimated !== undefined ? { estimatedTotalCount: totals.estimated } : {}),
      ...(totals.observedTerminal !== undefined
        ? { observedTerminalCount: totals.observedTerminal }
        : {}),
    });
    if (known !== undefined) return known + loadedExpandedDetailCount();
    const loaded = fetch.cache.loadedRowCount(query.rowKey());
    if (!opts?.provisional) return loaded;
    return Math.max(loaded, provisionalRowsNeeded());
  };

  const computeLogicalTotalCount = (): number | undefined => {
    const totals = fetch.totals();
    if (ctx.capabilities().totalCount === "none") return undefined;
    if (query.isGrouped()) {
      // The logical count is the adapter's leaf totalCount (T0.9), not the projected
      // group-row count. Selection counts target leaf rows.
      const known = totals.estimated;
      if (known !== undefined) return known > 0 ? known : undefined;
      const loaded = fetch.cache.loadedRowCount(query.rowKey());
      return loaded > 0 ? loaded : undefined;
    }
    if (fetch.plannerMode !== "random-access") {
      const loaded = fetch.cache.loadedRowCount(query.rowKey());
      return loaded > 0 ? loaded : undefined;
    }
    const known = computeTotalForScrollExtent({
      precision: ctx.capabilities().totalCount,
      ...(totals.estimated !== undefined ? { estimatedTotalCount: totals.estimated } : {}),
      ...(totals.observedTerminal !== undefined
        ? { observedTerminalCount: totals.observedTerminal }
        : {}),
    });
    if (known !== undefined) return known > 0 ? known : undefined;
    const loaded = fetch.cache.loadedRowCount(query.rowKey());
    return loaded > 0 ? loaded : undefined;
  };

  const computeLoadedDetailHeightDelta = (): number => {
    if (!detailRowsEnabled) return 0;
    let total = 0;
    fetch.cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (entry.state !== "success") return;
      // Only detail rows differ from `rowHeight`, so the entry's extra height is the delta.
      const metrics = getEntryMetrics(entry);
      total += metrics.totalHeight - metrics.heights.length * rowHeight;
    });
    return total;
  };

  const sameRenderRows = (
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
  const reuseProjection = (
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
      snap.renderRowMetrics.totalHeight === next.renderRowMetrics.totalHeight &&
      sameRenderRows(snap.rows, next.rows)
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

  const projectVisibleRange = (current: GridSnapshot<TRow>): GridSnapshot<TRow> => {
    // Publishes the live viewport together with the window (one publication per frame).
    const snap = withLiveViewport(current);
    pendingViewport = undefined;
    // Compute visible range and project from row cache.
    const totalRows = computeScrollExtentRows(snap);
    const scrollHeight = Math.max(0, totalRows * rowHeight + computeLoadedDetailHeightDelta());
    const logicalTotalCount = computeLogicalTotalCount();
    const visible = computeVisibleRange(snap.viewport, { totalRows, prefetchRows: overscanRows });
    const rows: RenderRow<TRow>[] = [];
    const rowIds: string[] = [];
    let cursor = visible.firstIndex;
    let projectedIndexDelta = 0;
    let projectedHeightDelta = 0;
    let rowsStartOffset = visible.firstIndex * rowHeight;
    for (const entry of fetch.cache.entries(query.rowKey())) {
      if (entry.state !== "success") continue;
      const entryRenderRows = getEntryRenderRows(entry);
      if (entryRenderRows.length === 0) continue;
      const projectedStart = entry.startIndex + projectedIndexDelta;
      const entryTop = entry.startIndex * rowHeight + projectedHeightDelta;
      const entryMetrics = getEntryMetrics(entry);
      const entryEnd = projectedStart + entryRenderRows.length - 1;
      projectedIndexDelta += entryRenderRows.length - entry.length;
      projectedHeightDelta += entryMetrics.totalHeight - entry.length * rowHeight;
      if (entryEnd < cursor) continue;
      if (projectedStart > cursor) break;
      const offset = cursor - projectedStart;
      const take = Math.min(entryEnd, visible.lastIndex) - cursor + 1;
      if (take <= 0) continue;
      if (rows.length === 0) {
        rowsStartOffset = entryTop + (entryMetrics.offsets[offset] ?? 0);
      }
      const visibleRows = entryRenderRows.slice(offset, offset + take);
      rows.push(...visibleRows);
      rowIds.push(...visibleRows.map(getRenderRowId));
      cursor += take;
      if (cursor > visible.lastIndex) break;
    }
    if (rows.length === 0) {
      const next: GridSnapshot<TRow> = {
        ...snap,
        rows: [],
        rowsStartIndex: 0,
        rowsStartOffset: 0,
        scrollHeight,
        rowIdByIndex: [],
        renderRowMetrics: getRenderRowMetrics([]),
        pinnedTop: mergedPinnedTop(),
        pinnedBottom: mergedPinnedBottom(),
      };
      if (logicalTotalCount !== undefined) next.totalCount = logicalTotalCount;
      else delete (next as { totalCount?: number }).totalCount;
      return reuseProjection(current, next);
    }
    const next: GridSnapshot<TRow> = {
      ...snap,
      rows,
      rowsStartIndex: visible.firstIndex,
      rowsStartOffset,
      scrollHeight,
      rowIdByIndex: rowIds,
      renderRowMetrics: getRenderRowMetrics(rows),
      pinnedTop: mergedPinnedTop(),
      pinnedBottom: mergedPinnedBottom(),
    };
    if (logicalTotalCount !== undefined) next.totalCount = logicalTotalCount;
    else delete (next as { totalCount?: number }).totalCount;
    return reuseProjection(current, next);
  };

  /**
   * Resolves the PROJECTED (detail-inclusive, render-row) absolute index and cumulative pixel
   * top of a cached row by mirroring `projectVisibleRange`'s entry walk. Returns undefined when
   * the row is not in any cached entry's projected render rows.
   *
   * The leaf-coordinate `rowCache.findAbsoluteIndexByRowId` is short by the number of inserted
   * detail rows for flat entries (refreshProjectionMetadata skips flat entries), so a scroll
   * target computed from it would land outside the projected window and never mount. Walking the
   * same projection keeps the grouped path consistent and fixes flat+detail. The `top` is the
   * projected pixel offset (mirroring projectVisibleRange's projectedHeightDelta) for any
   * pixel-accurate consumer; the scroll path itself anchors on the index because
   * computeVisibleRange maps scrollTop→index with a uniform rowHeight.
   */
  const resolveProjectedScroll = (rowId: string): { index: number; top: number } | undefined => {
    let projectedIndexDelta = 0;
    let projectedHeightDelta = 0;
    for (const entry of fetch.cache.entries(query.rowKey())) {
      if (entry.state !== "success") continue;
      const entryRenderRows = getEntryRenderRows(entry);
      if (entryRenderRows.length === 0) continue;
      const projectedStart = entry.startIndex + projectedIndexDelta;
      const entryTop = entry.startIndex * rowHeight + projectedHeightDelta;
      const entryMetrics = getEntryMetrics(entry);
      const local = entryRenderRows.findIndex((row) => getRenderRowId(row) === rowId);
      if (local !== -1) {
        return {
          index: projectedStart + local,
          top: entryTop + (entryMetrics.offsets[local] ?? 0),
        };
      }
      projectedIndexDelta += entryRenderRows.length - entry.length;
      projectedHeightDelta += entryMetrics.totalHeight - entry.length * rowHeight;
    }
    return undefined;
  };

  /**
   * Flat list of every loaded projected render row in absolute (detail-inclusive) index order,
   * across ALL cached entries — not just the visible window. Mirrors `projectVisibleRange`'s entry
   * walk so the absolute index of a row here matches its scroll position, letting Shift-range row
   * selection resolve both endpoints even when the anchor has scrolled out of the mounted window.
   */
  const projectedRenderRowsAcrossCache = (): RenderRow<TRow>[] => {
    const all: RenderRow<TRow>[] = [];
    for (const entry of fetch.cache.entries(query.rowKey())) {
      if (entry.state !== "success") continue;
      const entryRenderRows = getEntryRenderRows(entry);
      if (entryRenderRows.length === 0) continue;
      all.push(...entryRenderRows);
    }
    return all;
  };

  const findGroupInGroups = (
    groups: readonly GroupRow<TRow>[],
    groupId: string,
  ): GroupRow<TRow> | undefined => {
    for (const group of groups) {
      if (group.id === groupId) return group;
      if (group.children?.kind === "groups") {
        const found = findGroupInGroups(group.children.groups, groupId);
        if (found) return found;
      }
    }
    return undefined;
  };

  const collectGroupIds = (
    groups: readonly GroupRow<TRow>[],
    ids: Set<string>,
    groupsWithLoadedChildren: Set<string>,
  ): void => {
    for (const group of groups) {
      ids.add(group.id);
      if (group.children) groupsWithLoadedChildren.add(group.id);
      if (group.children?.kind === "groups") {
        collectGroupIds(group.children.groups, ids, groupsWithLoadedChildren);
      }
    }
  };

  const parentGroupId = (groupId: string): string | undefined => {
    const lastSeparator = groupId.lastIndexOf("|");
    if (lastSeparator === -1) return undefined;
    return groupId.slice(0, lastSeparator);
  };

  const shouldKeepExpandedGroupId = (
    groupId: string,
    loadedGroupIds: ReadonlySet<string>,
    groupsWithLoadedChildren: ReadonlySet<string>,
  ): boolean => {
    if (loadedGroupIds.has(groupId)) return true;
    let ancestor = parentGroupId(groupId);
    while (ancestor !== undefined) {
      if (groupsWithLoadedChildren.has(ancestor)) return false;
      if (loadedGroupIds.has(ancestor)) return true;
      ancestor = parentGroupId(ancestor);
    }
    return false;
  };

  const pruneExpandedGroupsToLoadedGroups = (): void => {
    if (expandedGroups.length === 0) return;
    const loadedGroupIds = new Set<string>();
    const groupsWithLoadedChildren = new Set<string>();
    let sawGroups = false;
    fetch.cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (entry.state !== "success" || !entry.groups) return;
      sawGroups = true;
      collectGroupIds(entry.groups, loadedGroupIds, groupsWithLoadedChildren);
    });
    if (!sawGroups) return;
    const previousExpandedGroups = expandedGroups;
    expandedGroups = expandedGroups.filter((groupId) =>
      shouldKeepExpandedGroupId(groupId, loadedGroupIds, groupsWithLoadedChildren),
    );
    if (stringArraysEqual(previousExpandedGroups, expandedGroups)) return;
    events.groupExpansionChange.emit({
      expandedGroups,
      previousExpandedGroups,
      source: "state",
    });
    refreshProjectionMetadata();
  };

  const findCachedGroup = (groupId: string): GroupRow<TRow> | undefined => {
    let found: GroupRow<TRow> | undefined;
    fetch.cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (found || entry.state !== "success" || !entry.groups) return;
      found = findGroupInGroups(entry.groups, groupId);
    });
    return found;
  };

  const emitGroupExpansionIfChanged = (
    previousExpandedGroups: readonly string[],
    source: "api" | "state",
  ): void => {
    if (stringArraysEqual(previousExpandedGroups, expandedGroups)) return;
    events.groupExpansionChange.emit({
      expandedGroups,
      previousExpandedGroups,
      source,
    });
  };

  const reprojectAfterGroupExpansionChange = (): void => {
    refreshDetailRuntimeFromCache();
    subscriptionsStore.update((s) => projectVisibleRange(s));
  };

  const emitDetailExpansionIfChanged = (
    previousExpandedDetail: readonly string[],
    source: "api" | "state",
  ): void => {
    if (stringArraysEqual(previousExpandedDetail, expandedDetail)) return;
    events.detailExpansionChange.emit({
      expandedDetail,
      previousExpandedDetail,
      source,
    });
  };

  const reprojectAfterDetailExpansionChange = (): void => {
    refreshDetailRuntimeFromCache();
    subscriptionsStore.update((s) => projectVisibleRange(s));
  };

  const childCacheKey = (groupId: string, childQuery: Query<TRow>): AdapterResult<string> => {
    const key = canonicalizeQuery(childQuery);
    if (!key.ok) return key;
    return ok(`${query.rowKey()}|${groupId}|${key.value}`);
  };

  const attachGroupChildren = (groupId: string, children: GroupChildren<TRow>): boolean => {
    const group = findCachedGroup(groupId);
    if (!group) return false;
    group.children = children;
    groupChildrenVersion += 1;
    return true;
  };

  const loadGroupChildren = (
    group: GroupRow<TRow>,
    childQuery: Query<TRow>,
    cacheKey: string,
  ): void => {
    if (childGroupInFlight.has(cacheKey)) return;
    const controller = new AbortController();
    childGroupInFlight.set(cacheKey, controller);
    const requestForViewKey = query.rowKey();
    const { request, result: pending } = fetch.request(
      {
        reason: { kind: "group-expand", pathKey: group.id },
        queryKey: requestForViewKey,
        scope: group.id,
        block: childQuery.range.kind === "offset" ? childQuery.range.offset : null,
        priority: "group-expand",
        dedupeKey: cacheKey,
      },
      childQuery,
      controller.signal,
    );
    void pending.then((result) => {
      if (childGroupInFlight.get(cacheKey) === controller) childGroupInFlight.delete(cacheKey);
      const stale = destroyed || controller.signal.aborted || requestForViewKey !== query.rowKey();
      diagnostics.endRequest(request, stale ? staleOutcome(result) : fetchOutcome(result));
      if (stale) return;
      if (!result.ok) {
        events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: requestForViewKey, rangeKey: cacheKey },
        });
        return;
      }
      const response = result.value;
      const expectsGrouped = !!childQuery.groupBy?.length;
      if (expectsGrouped && response.kind !== "grouped") return;
      if (!expectsGrouped && response.kind !== "flat") return;
      const children: GroupChildren<TRow> =
        response.kind === "grouped"
          ? { kind: "groups", groups: response.groups }
          : { kind: "rows", rows: response.rows };
      childGroupCache.set(cacheKey, children);
      if (!expandedGroups.includes(group.id)) return;
      if (attachGroupChildren(group.id, children)) {
        pruneExpandedGroupsToLoadedGroups();
        reprojectAfterGroupExpansionChange();
      }
    });
  };

  // ─── Group tree facade (P1.0 seam: GroupTree interface over the legacy tree) ─────
  const groupTree: GroupTree<TRow> = {
    expanded: () => expandedGroups,
    version: () => groupChildrenVersion,
    findLoaded: (id) => findCachedGroup(id),
    prune: () => pruneExpandedGroupsToLoadedGroups(),
    onGroupByChanged(prev, next) {
      const previousExpandedGroups = expandedGroups;
      if (!groupClausesPrefix(prev, next)) expandedGroups = [];
      emitGroupExpansionIfChanged(previousExpandedGroups, "api");
    },
    setExpanded(ids, source) {
      const previousExpandedGroups = expandedGroups;
      expandedGroups = [...ids];
      emitGroupExpansionIfChanged(previousExpandedGroups, source);
    },
    assign(ids) {
      const previousExpandedGroups = expandedGroups;
      expandedGroups = ids;
      return previousExpandedGroups;
    },
    start() {
      for (const [groupId, pending] of deferredGroupLoads) {
        if (expandedGroups.includes(groupId) && !childGroupCache.has(pending.cacheKey)) {
          loadGroupChildren(pending.group, pending.childQuery, pending.cacheKey);
        }
      }
      deferredGroupLoads.clear();
    },
    halt: () => abortChildGroupRequests(),
    reset: (kind) => groupTreeReset(kind),
    dispose: () => deferredGroupLoads.clear(),
    api: {
      toggleGroup(groupId) {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        const group = findCachedGroup(groupId);
        if (!group) {
          return err(
            gridError("validation", `toggleGroup: group "${groupId}" is not in the loaded window.`),
          );
        }
        const previousExpandedGroups = expandedGroups;
        if (expandedGroups.includes(groupId)) {
          expandedGroups = expandedGroups.filter((id) => id !== groupId);
          emitGroupExpansionIfChanged(previousExpandedGroups, "api");
          reprojectAfterGroupExpansionChange();
          return ok(undefined);
        }

        if (group.children) {
          expandedGroups = [...expandedGroups, groupId];
          emitGroupExpansionIfChanged(previousExpandedGroups, "api");
          reprojectAfterGroupExpansionChange();
          return ok(undefined);
        }

        const remainingGroups = remainingGroupClauses(query.committed().groupBy, group.level);
        const childQuery: Query<TRow> = {
          range: { kind: "offset", offset: 0, limit: maxRowsPerRequest },
          groupBy: remainingGroups,
          ...(query.committed().sort !== undefined ? { sort: query.committed().sort } : {}),
          ...(query.committed().aggregations !== undefined
            ? { aggregations: query.committed().aggregations }
            : {}),
        };
        const scopedFilter = buildGroupScopeFilter(query.committed().filter, group.path);
        if (!scopedFilter.ok) return scopedFilter;
        if (scopedFilter.value !== undefined) childQuery.filter = scopedFilter.value;
        const cacheKey = childCacheKey(groupId, childQuery);
        if (!cacheKey.ok) return cacheKey;
        expandedGroups = [...expandedGroups, groupId];
        emitGroupExpansionIfChanged(previousExpandedGroups, "api");
        const cachedChildren = childGroupCache.get(cacheKey.value);
        if (cachedChildren) {
          attachGroupChildren(groupId, cachedChildren);
          pruneExpandedGroupsToLoadedGroups();
          reprojectAfterGroupExpansionChange();
          return ok(undefined);
        }
        reprojectAfterGroupExpansionChange();
        // INV-2: a created/stopped grid records the expansion but never fetches; start() loads it.
        if (lifecycle.isRunning()) loadGroupChildren(group, childQuery, cacheKey.value);
        else deferredGroupLoads.set(groupId, { group, childQuery, cacheKey: cacheKey.value });
        return ok(undefined);
      },
      setGroupExpansion(expanded) {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        groupTree.setExpanded(expanded, "api");
        return ok(undefined);
      },
    },
  };

  const updateAdapterPinnedRows = (response: GetRowsResponse<TRow>): void => {
    const hasPinnedRows =
      (response.pinnedTop !== undefined && response.pinnedTop.length > 0) ||
      (response.pinnedBottom !== undefined && response.pinnedBottom.length > 0);
    if (!ctx.capabilities().pinnedRows) {
      adapterPinnedTop = [];
      adapterPinnedBottom = [];
      if (hasPinnedRows) {
        events.warning.emit({
          kind: "adapter-pinned-rows-unsupported",
          reason: "capability-disabled",
          message: "Adapter returned pinned rows but pinnedRows capability is disabled.",
        });
      }
      return;
    }
    adapterPinnedTop = [...(response.pinnedTop ?? [])];
    adapterPinnedBottom = [...(response.pinnedBottom ?? [])];
  };

  const dispatchQueryEvent = (event: StateEvent<TRow>): void => {
    subscriptionsStore.update((s) => {
      const nextQuery = reduceQueryState(s.queryState, event);
      if (nextQuery === s.queryState) return s;
      return { ...s, queryState: nextQuery };
    });
  };

  const planAndFetch = (): void => {
    if (destroyed || !started) return;
    pendingPlanCancel = undefined;
    const localGen = ++generation;
    const snap = withLiveViewport(subscriptionsStore.getSnapshot());

    // Compute total rows for scroll-extent. Before a new random-access view has a count,
    // provision enough rows to issue the first visible request.
    const totalRows = computeScrollExtentRows(snap, { provisional: true });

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
        subscriptionsStore.update((s) => projectVisibleRange(s));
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
        updateAdapterPinnedRows(response);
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
          const renderRows = getEntryRenderRows({ groups: response.groups });
          successData.groups = response.groups;
          successData.rowIdByIndex = renderRows.map(getRenderRowId);
          successData.length = renderRows.length;
        }
        if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
        if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
        if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
        rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
        if (response.kind === "grouped") groupTree.prune();
        refreshDetailRuntimeFromCache();
        dispatchQueryEvent({
          kind: "visible-range-success",
          viewQueryKey: requestForViewKey,
          fetchedAt,
        });
        subscriptionsStore.update((s) => projectVisibleRange(s));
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
  const liveReset = (kind: ResetKind, opts: ResetOptions): void => {
    if (kind === "refresh" || opts.fromApplyState) return;
    lastChangeByCell.clear();
  };
  const groupTreeReset = (kind: ResetKind): void => {
    childGroupCache.clear();
    // On an adapter swap `haltActivity` has already aborted the group requests.
    if (kind !== "adapter-swap") abortChildGroupRequests();
  };
  const projectionReset = (): void => {
    clearAdapterPinnedRows();
    clearRowMaps();
  };
  const resetData = (kind: ResetKind, opts: ResetOptions = {}): void => {
    // Every data reset starts a new fetch epoch (INV-3): re-fetching afterwards is never a duplicate.
    diagnostics.bumpEpoch();
    fetchReset(kind, opts);
    heightsReset();
    if (!opts.fromApplyState) live.reset(kind);
    groupTree.reset(kind);
    projectionReset();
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

  // ─── Adapter subscribe (live updates) ────────────────────────────────────────
  const patchQueueOptions = options.patchQueue ?? {};
  const patchQueue = createPatchQueue<TRow>({
    scheduler,
    onFlush: (patches) => {
      if (destroyed) return;
      // Each RAF/flush is its own flash window (ADR-0003 / design §5 Phase 13 edge a):
      // the coalesced delta is first-previous vs last-value WITHIN a flush. Clear the
      // ledger before applying so getLastChange only ever reflects this flush's patches
      // and never a delta spanning earlier flush windows. (Per-(rowId,field) coalescing
      // that preserves the earliest previousValue lives in the patch queue, not here.)
      lastChangeByCell.clear();
      for (const patch of patches) applyPatchToCache(patch);
    },
    onInvalidate: (reason) => {
      if (destroyed) return;
      invalidate(reason, reason === "patch-queue-overwhelmed" ? "patch-backpressure" : "adapter");
    },
    onDiagnostic: (event) => {
      events.diagnostic.emit(event);
      if (event.kind === "patch-queue-overwhelmed") {
        events.liveBackpressure.emit({
          reason: "patch-queue-overwhelmed",
          rawCount: event.details.rawCount,
          coalescedCount: event.details.coalescedCount,
          structuralCount: event.details.structuralCount,
        });
      }
    },
    ...(patchQueueOptions.maxQueueSize !== undefined
      ? { maxQueueSize: patchQueueOptions.maxQueueSize }
      : {}),
    ...(patchQueueOptions.maxQueueAge !== undefined
      ? { maxQueueAge: patchQueueOptions.maxQueueAge }
      : {}),
    ...(patchQueueOptions.maxStructuralPerTick !== undefined
      ? { maxStructuralPerTick: patchQueueOptions.maxStructuralPerTick }
      : {}),
  });

  // ─── Selection facade (P1.0 seam: SelectionStore wrapper) ──────────────────────
  const emptySelection = (): Selection<TRow> => ({ kind: "explicit", rowIds: new Set<string>() });
  const selection: SelectionStore<TRow> = {
    get: () => subscriptionsStore.getSnapshot().selection,
    set(next, source) {
      const previousSelection = subscriptionsStore.getSnapshot().selection;
      if (selectionsEqual(previousSelection, next)) return;
      subscriptionsStore.update((s) => ({ ...s, selection: next }));
      events.selectionChange.emit({ selection: next, previousSelection, source });
    },
    pruneDeleted(deletedRowId) {
      const current = subscriptionsStore.getSnapshot().selection;
      if (current.kind === "explicit") {
        if (!current.rowIds.has(deletedRowId) && current.rowAnchorId !== deletedRowId) return;
        const rowIds = new Set(current.rowIds);
        rowIds.delete(deletedRowId);
        const next: Selection<TRow> = { kind: "explicit", rowIds };
        if (current.ranges) next.ranges = current.ranges;
        if (current.rowAnchorId !== undefined && current.rowAnchorId !== deletedRowId) {
          next.rowAnchorId = current.rowAnchorId;
        }
        selection.set(next, "patch");
        return;
      }
      if (!current.excludedRowIds.has(deletedRowId)) return;
      const excludedRowIds = new Set(current.excludedRowIds);
      excludedRowIds.delete(deletedRowId);
      selection.set({ kind: "all-matching", scope: current.scope, excludedRowIds }, "patch");
    },
    // A view-query change auto-clears an all-matching selection ONLY when the effective filter
    // actually changes (T0.3 / ADR-0011): the matched set depends solely on the effective filter,
    // so sort/groupBy/aggregations changes must NOT drop a select-all-across-pages selection.
    // Explicit selections are kept untouched.
    onQueryCommitted(commit) {
      if (commit.filterChanged && selection.get().kind === "all-matching") {
        selection.set(emptySelection(), "view-change");
      }
    },
    // All-matching ingress invariant (T0.3 + design §5 Phase 12 edge c): a restored all-matching
    // scope is only honored when (1) the adapter supports `selectAllAcrossPages` AND (2) its
    // filter canonically equals the effective filter; otherwise the restore auto-clears.
    resolveRestored(restored, filter) {
      if (
        restored.kind === "all-matching" &&
        (!ctx.capabilities().selectAllAcrossPages ||
          !filtersCanonicallyEqual(restored.scope.filter, filter))
      ) {
        return emptySelection();
      }
      return restored;
    },
    api: {
      setSelection(next) {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        if (next.kind === "all-matching") {
          if (!ctx.capabilities().selectAllAcrossPages) {
            return err(
              gridError(
                "validation",
                "Adapter does not support all-matching selection across pages.",
              ),
            );
          }
          if (!filtersCanonicallyEqual(next.scope.filter, query.committed().filter)) {
            return err(
              gridError(
                "validation",
                "All-matching selection scope filter must equal the active filter.",
              ),
            );
          }
        }
        selection.set(next, "api");
        return ok(undefined);
      },
      selectAllMatching() {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        if (!ctx.capabilities().selectAllAcrossPages) {
          return err(
            gridError(
              "validation",
              "Adapter does not support all-matching selection across pages.",
            ),
          );
        }
        const scope = buildAllMatchingScope<TRow>({
          getEffectiveFilter: () => query.committed().filter,
        });
        return api.setSelection({ kind: "all-matching", scope, excludedRowIds: new Set<string>() });
      },
    },
  };

  const applyPatchToCache = (patch: Patch<TRow>): void => {
    // Grouped views cannot be patched in place — the group tree and aggregations
    // are adapter-authoritative (ADR-0003/0007). Any live patch on a grouped view
    // is invalidate-only: drop the patch and refetch the grouped result.
    if (query.isGrouped()) {
      invalidate("Live patch on a grouped view.", "grouped-row-move");
      return;
    }
    if (patch.kind === "cell-update") {
      // Mutate cached row.
      let touchedRow = false;
      fetch.cache.forEach(query.rowKey(), (_key, entry) => {
        if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
        const idx = entry.rowIdByIndex.indexOf(patch.rowId);
        if (idx === -1) return;
        const rows = [...entry.rows];
        const existingRow = rows[idx];
        if (existingRow === undefined) return;
        rows[idx] = { ...existingRow, [patch.field]: patch.value } as TRow;
        (entry as { rows?: readonly TRow[] }).rows = rows;
        const newRow = rows[idx];
        if (newRow !== undefined) {
          rowById.set(patch.rowId, newRow);
          updateCachedDataRenderRow(patch.rowId, newRow);
        }
        touchedRow = true;
      });
      if (touchedRow) {
        const key = lastChangeKey(patch.rowId, patch.field);
        const merged = mergeLastChange(lastChangeByCell.get(key), patch.previousValue, patch.value);
        if (merged === undefined) lastChangeByCell.delete(key);
        else lastChangeByCell.set(key, merged);
        subscriptionsStore.notifyCell(patch.rowId, patch.field);
        subscriptionsStore.notifyRow(patch.rowId);
      } else {
        events.diagnostic.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
      }
      return;
    }

    if (patch.kind === "row-update") {
      const previousRow = patch.previousRow;
      const newRow = patch.row;
      const touchedRow = fetch.cache.writeRow(patch.rowId, newRow);
      if (touchedRow) {
        rowById.set(patch.rowId, newRow);
        updateCachedDataRenderRow(patch.rowId, newRow);
      }
      if (!touchedRow) {
        events.diagnostic.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
        return;
      }
      // Diff fields to notify per-cell subscribers only on changed fields.
      const prevRecord = previousRow as Record<string, unknown>;
      const newRecord = newRow as Record<string, unknown>;
      const keys = new Set([...Object.keys(prevRecord), ...Object.keys(newRecord)]);
      for (const key of keys) {
        if (prevRecord[key] !== newRecord[key]) {
          const cellKey = lastChangeKey(patch.rowId, key);
          const merged = mergeLastChange(
            lastChangeByCell.get(cellKey),
            prevRecord[key],
            newRecord[key],
          );
          if (merged === undefined) lastChangeByCell.delete(cellKey);
          else lastChangeByCell.set(cellKey, merged);
          subscriptionsStore.notifyCell(patch.rowId, key);
        }
      }
      subscriptionsStore.notifyRow(patch.rowId);
      return;
    }

    // Structural patches.
    const result = fetch.cache.applyStructural(query.rowKey(), patch);
    if (patch.kind === "row-delete") {
      clearLastChangeForRow(patch.rowId);
      selection.pruneDeleted(patch.rowId);
      if (expandedDetail.includes(patch.rowId)) {
        const previousExpandedDetail = expandedDetail;
        expandedDetail = expandedDetail.filter((rowId) => rowId !== patch.rowId);
        deleteMeasuredRenderRowHeight(`detail:${patch.rowId}`);
        events.detailExpansionChange.emit({
          expandedDetail,
          previousExpandedDetail,
          source: "state",
        });
      }
    }
    refreshDetailRuntimeFromCache();
    if (result.invalidatedRangeKeys.length > 0) {
      for (const rangeKey of result.invalidatedRangeKeys) {
        events.diagnostic.emit({
          kind: "structural-patch-invalidated-range",
          details: { viewKey: query.rowKey(), rangeKey, patchKind: patch.kind },
        });
      }
      fetch.demand({ kind: "invalidate", source: "row", detail: patch.kind });
    }
    subscriptionsStore.notifyRow(patch.rowId);
    // Structural changes affect row identity and visible window — emit a snapshot update.
    subscriptionsStore.update((s) => projectVisibleRange(s));
  };

  const attachAdapterSubscribe = (): void => {
    const currentAdapter = ctx.adapter();
    if (adapterUnsubscribe || !currentAdapter.subscribe) return;
    const observer: PatchObserver<TRow> = {
      onPatches: (patches) => {
        for (const p of patches) patchQueue.enqueue(p);
      },
      onInvalidate: (reason) => {
        patchQueue.enqueueInvalidate(reason ?? "adapter-invalidate");
      },
    };
    adapterUnsubscribe = currentAdapter.subscribe(observer);
  };

  const detachAdapterSubscribe = (): void => {
    adapterUnsubscribe?.();
    adapterUnsubscribe = undefined;
  };
  // ─── Live facade (P1.0 seam: LiveController) ──────────────────────────────────────
  const live: LiveController<TRow> = {
    attach: () => attachAdapterSubscribe(),
    detach() {
      detachAdapterSubscribe();
      patchQueue.discard();
    },
    lastChange: (rowId, col) => lastChangeByCell.get(lastChangeKey(rowId, col)),
    flushNow: () => patchQueue.flushNow(),
    reset: (kind) => liveReset(kind, {}),
    dispose() {
      lastChangeByCell.clear();
      patchQueue.dispose();
    },
  };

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
      columns: normalized,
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

    subscriptionsStore.update((s) => {
      const lastGood = buildLastGood(s);
      const event: StateEvent<TRow> = lastGood
        ? { kind: "start-query", viewQueryKey: nextKey, lastGood }
        : { kind: "start-query", viewQueryKey: nextKey };
      const nextQueryState = reduceQueryState(s.queryState, event);
      return {
        ...s,
        queryState: nextQueryState,
        pinnedTop: mergedPinnedTop(),
        pinnedBottom: mergedPinnedBottom(),
      };
    });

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

  const rerenderColumnLayout = (): void => {
    subscriptionsStore.update((s) => ({
      ...s,
      columnLayout: computeColumnLayout(normalized, currentColumnsState, { defaultWidth: 120 }),
    }));
  };

  const visibleColumnsForState = (
    columnsState: GridState<TRow>["columns"],
  ): readonly NormalizedColumn<TRow>[] => {
    const layout = computeColumnLayout(normalized, columnsState, { defaultWidth: 120 });
    return [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd];
  };

  const validateVisibleColumnCount = (
    columnsState: GridState<TRow>["columns"],
  ): AdapterResult<void> => {
    if (
      visibleColumnCount(computeColumnLayout(normalized, columnsState, { defaultWidth: 120 })) > 0
    ) {
      return ok(undefined);
    }
    return err(gridError("validation", "At least one column must remain visible."));
  };

  const knownFieldIds = (): ReadonlySet<string> => new Set(normalized.map((c) => c.id));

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
    const verify = normalizeColumns<TRow>({
      schema: ctx.adapter().columns,
      overlays: currentOverlays,
      stateRefs: refs,
    });
    if (!verify.ok) return err(verify.error);
    const known = knownFieldIds();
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
      columns: currentColumnsState,
      sort: viewQuery.sort,
      ...(viewQuery.filter !== undefined ? { filter: viewQuery.filter } : {}),
      ...(viewQuery.groupBy !== undefined ? { groupBy: viewQuery.groupBy } : {}),
      ...(viewQuery.aggregations !== undefined ? { aggregations: viewQuery.aggregations } : {}),
      expandedGroups: [],
      expandedDetail: [],
      selection: serializeSelection(selection.get()),
    });
    const verify = normalizeColumns<TRow>({
      schema: ctx.adapter().columns,
      overlays: currentOverlays,
      stateRefs: refs,
    });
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
      updateAdapterPinnedRows(response);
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
        const renderRows = getEntryRenderRows({ groups: response.groups });
        successData.groups = response.groups;
        successData.rowIdByIndex = renderRows.map(getRenderRowId);
        successData.length = renderRows.length;
      }
      if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
      if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
      if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
      rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
      if (response.kind === "grouped") groupTree.prune();
      refreshDetailRuntimeFromCache();
      dispatchQueryEvent({
        kind: "visible-range-success",
        viewQueryKey: requestForViewKey,
        fetchedAt,
      });
      subscriptionsStore.update((s) => projectVisibleRange(s));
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
    subscriptionsStore.update((s) => {
      const lastGood = buildLastGood(s);
      const event: StateEvent<TRow> = lastGood
        ? { kind: "invalidate", lastGood }
        : { kind: "invalidate" };
      const nextQueryState = reduceQueryState(s.queryState, event);
      return {
        ...s,
        queryState: nextQueryState,
        pinnedTop: mergedPinnedTop(),
        pinnedBottom: mergedPinnedBottom(),
      };
    });
    schedulePlanAndFetch();
    return ok(undefined);
  };

  const formatRowForExport = (row: TRow): readonly string[] => {
    const rowId = getRowId(row);
    return extractExportColumns(ctx.adapter().columns).map((column) =>
      api.getFormattedCellValue(rowId, column.id),
    );
  };

  const buildExportSelectionPayload = (
    effectiveFilter: FilterExpr<TRow> | undefined,
  ): AdapterResult<ExportSelectionPayload> => {
    const current = selection.get();
    if (current.kind === "explicit") {
      return ok({ kind: "explicit", rowIds: [...current.rowIds] });
    }
    // All-matching: the matched set is defined by request.filter; assert the originating
    // selection scope filter canonically equals the effective filter (T0.8 invariant).
    const selectionFilter = current.scope.filter;
    const left = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(selectionFilter !== undefined ? { filter: selectionFilter } : {}),
    });
    const right = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(effectiveFilter !== undefined ? { filter: effectiveFilter } : {}),
    });
    if (!left.ok) return left;
    if (!right.ok) return right;
    if (left.value !== right.value) {
      return err(
        gridError(
          "validation",
          "Export selection scope filter does not match the active view filter.",
        ),
      );
    }
    return ok({ kind: "all-matching", excludedRowIds: [...current.excludedRowIds] });
  };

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
  const columnIdsForView = (): readonly string[] => normalized.map((c) => c.id);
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

  const api: GridApi<TRow> = {
    subscribe(listener) {
      return subscriptionsStore.subscribe(listener);
    },
    getSnapshot() {
      return subscriptionsStore.getSnapshot();
    },
    getCapabilities() {
      return ctx.capabilities();
    },
    subscribeCell(rowId, columnId, listener) {
      return subscriptionsStore.subscribeCell(rowId, columnId, listener);
    },
    subscribeRow(rowId, listener) {
      return subscriptionsStore.subscribeRow(rowId, listener);
    },
    subscribeViewport(listener) {
      return subscriptionsStore.subscribeViewport(listener);
    },
    getCellValue(rowId, columnId) {
      const row = rowById.get(rowId);
      if (!row) return undefined;
      const col = normalizedById.get(columnId);
      if (!col) return undefined;
      return readColumnValue(col, row);
    },
    getRow(rowId) {
      return rowById.get(rowId);
    },
    getRowId(row) {
      return getRowId(row);
    },
    getRenderRow(rowId) {
      return renderRowById.get(rowId);
    },
    getLoadedRows() {
      return [...rowById.values()];
    },
    getLoadedRowIds() {
      return [...rowById.keys()];
    },
    getRowRangeIds(anchorId, focusId) {
      const projected = projectedRenderRowsAcrossCache();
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
        // Range row-selection targets data rows only; skip synthetic group/detail rows in the span.
        if (row.kind === "data") ids.push(row.rowId);
      }
      return ids;
    },
    async exportData(opts) {
      const guard = ensureNotDestroyed() ?? ensureRunning("exportData");
      if (guard && !guard.ok) return guard;
      if (opts.signal?.aborted) {
        return err(gridError("aborted", "The export was aborted."));
      }

      const currentAdapter = ctx.adapter();
      const scope = opts.scope ?? "all-filtered";
      const exportColumns = extractExportColumns(currentAdapter.columns);
      const header = exportColumns.map(extractColumnHeader);
      const values = opts.values ?? "raw";

      const finishWithRows = async (
        dataRows: readonly TRow[],
      ): Promise<AdapterResult<ExportResult>> => {
        if (opts.signal?.aborted) {
          return err(gridError("aborted", "The export was aborted."));
        }
        const rawValues = dataRows.map((row) => extractRowValuesRaw(row, exportColumns));
        opts.onProgress?.({ exported: dataRows.length, total: dataRows.length });

        if (opts.buildContent) {
          const formattedValues = values === "formatted" ? dataRows.map(formatRowForExport) : [];
          const content = await opts.buildContent({
            columns: exportColumns,
            header,
            rows: dataRows,
            rawValues,
            formattedValues,
          });
          return ok({ format: opts.format, content, rowCount: dataRows.length });
        }

        if (opts.format !== "csv") {
          return err(
            gridError("validation", `Export format "${opts.format}" requires a content builder.`),
          );
        }

        const csvRows = values === "formatted" ? dataRows.map(formatRowForExport) : rawValues;
        const content = buildCsv({
          header,
          rows: csvRows,
          ...(opts.csv !== undefined ? { options: opts.csv } : {}),
        });
        return ok({ format: opts.format, content, rowCount: dataRows.length });
      };

      if (scope === "loaded") {
        return finishWithRows(api.getLoadedRows());
      }

      if (!currentAdapter.exportRows) {
        return err(gridError("validation", "Adapter does not support server-side export."));
      }

      const request: ExportRequest<TRow> = {
        scope: scope === "selection" ? "selection" : "all-filtered",
        format: opts.format,
        ...(query.committed().filter !== undefined ? { filter: query.committed().filter } : {}),
        ...(query.committed().sort !== undefined ? { sort: query.committed().sort } : {}),
        ...(query.committed().groupBy !== undefined ? { groupBy: query.committed().groupBy } : {}),
        ...(query.committed().aggregations !== undefined
          ? { aggregations: query.committed().aggregations }
          : {}),
        ...(opts.includePinned !== undefined ? { includePinned: opts.includePinned } : {}),
      };

      if (scope === "selection") {
        const selectionPayload = buildExportSelectionPayload(query.committed().filter);
        if (!selectionPayload.ok) return selectionPayload;
        request.selection = selectionPayload.value;
      }

      const exportReason: FetchReason = { kind: "aux", op: "export" };
      const exportRequest = trackedRequest({
        reason: exportReason,
        queryKey: query.rowKey(),
        scope: "root",
        block: null,
        priority: "aux",
        dedupeKey: `${query.rowKey()}|export`,
      });
      diagnostics.beginRequest(exportRequest);
      let exportResult: Awaited<ReturnType<typeof currentAdapter.exportRows>>;
      try {
        exportResult = await currentAdapter.exportRows(
          request,
          opts.signal !== undefined
            ? { signal: opts.signal, reason: exportReason }
            : { reason: exportReason },
        );
      } catch (e) {
        diagnostics.endRequest(exportRequest, "error");
        throw e;
      }
      diagnostics.endRequest(
        exportRequest,
        exportResult.ok ? "ok" : exportResult.error.kind === "aborted" ? "aborted" : "error",
      );
      if (!exportResult.ok) return exportResult;
      // Adapter returns serialized content directly; the client cannot know the server-side
      // row count, so report -1 (callers treat a negative count as "unknown").
      return ok({ format: opts.format, content: exportResult.value, rowCount: -1 });
    },
    getFormattedCellValue(rowId, columnId) {
      const row = rowById.get(rowId);
      if (!row) return "";
      const col = normalizedById.get(columnId);
      if (!col) return "";
      return defaultFormatValue(readColumnValue(col, row), row, col, formatContext);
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
          const column = normalizedById.get(columnId);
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
      const column = normalizedById.get(columnId);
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
    toggleDetail(rowId) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!detailRowsEnabled) {
        return err(gridError("validation", "Detail rows are not enabled for this grid."));
      }
      if (!rowById.has(rowId)) {
        return err(
          gridError("validation", `toggleDetail: row "${rowId}" is not in the loaded window.`),
        );
      }
      const previousExpandedDetail = expandedDetail;
      if (expandedDetail.includes(rowId)) {
        expandedDetail = expandedDetail.filter((id) => id !== rowId);
        deleteMeasuredRenderRowHeight(`detail:${rowId}`);
      } else {
        expandedDetail = [...expandedDetail, rowId];
      }
      emitDetailExpansionIfChanged(previousExpandedDetail, "api");
      reprojectAfterDetailExpansionChange();
      return ok(undefined);
    },
    setDetailExpansion(expanded) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!detailRowsEnabled) {
        return err(gridError("validation", "Detail rows are not enabled for this grid."));
      }
      const previousExpandedDetail = expandedDetail;
      expandedDetail = uniqueStrings(expanded);
      for (const rowId of previousExpandedDetail) {
        if (expandedDetail.includes(rowId)) continue;
        deleteMeasuredRenderRowHeight(`detail:${rowId}`);
      }
      emitDetailExpansionIfChanged(previousExpandedDetail, "api");
      reprojectAfterDetailExpansionChange();
      return ok(undefined);
    },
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
      subscriptionsStore.update((s) => projectVisibleRange(s));
      return ok(undefined);
    },
    setColumnOverlays(newOverlays) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const refs = extractStateRefs(api.getState());
      const result = normalizeColumns<TRow>({
        schema: ctx.adapter().columns,
        overlays: newOverlays,
        stateRefs: refs,
      });
      if (!result.ok) return err(result.error);
      normalized = result.value;
      normalizedById = indexColumns(normalized);
      currentOverlays = newOverlays;
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnOrder(order) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      currentColumnsState = { ...currentColumnsState, order: [...order] };
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnWidth(columnId, width) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      currentColumnsState = {
        ...currentColumnsState,
        widths: { ...currentColumnsState.widths, [columnId]: width },
      };
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnVisibility(columnId, visible) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const set = new Set(currentColumnsState.hidden);
      if (visible) set.delete(columnId);
      else set.add(columnId);
      const nextColumnsState = { ...currentColumnsState, hidden: [...set] };
      const visibleValidation = validateVisibleColumnCount(nextColumnsState);
      if (!visibleValidation.ok) return visibleValidation;
      currentColumnsState = nextColumnsState;
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnPinning(columnId, pin) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const pinned = { ...currentColumnsState.pinned };
      if (pin === null) delete pinned[columnId];
      else pinned[columnId] = pin;
      currentColumnsState = { ...currentColumnsState, pinned };
      rerenderColumnLayout();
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
        const defaultColumns = defaultColumnsState(normalized);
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
        const known = knownFieldIds();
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
        columns: normalized,
        capabilities: ctx.capabilities(),
      });
      if (!processed.ok) return processed;
      const previousSort = query.committed().sort;
      const previousGroupBy = query.committed().groupBy;
      const previousAggregations = query.committed().aggregations;
      const previousExpandedGroups = groupTree.expanded();
      const previousExpandedDetail = expandedDetail;
      const previousKey = query.rowKey();
      const previousViewQuery = currentViewQuery;
      const previousSelection = selection.get();
      currentColumnsState = effectiveState.columns;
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
      expandedDetail = uniqueStrings(effectiveState.expandedDetail);
      for (const rowId of previousExpandedDetail) {
        if (expandedDetail.includes(rowId)) continue;
        deleteMeasuredRenderRowHeight(`detail:${rowId}`);
      }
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
          columnLayout: computeColumnLayout(normalized, currentColumnsState, { defaultWidth: 120 }),
          selection: resolvedSelection,
        };
        if (currentColumnFilters !== undefined) next.columnFilters = currentColumnFilters;
        else delete (next as { columnFilters?: ColumnFiltersState }).columnFilters;
        if (stateChangesViewQuery) {
          const lastGood = buildLastGood(s);
          const event: StateEvent<TRow> = lastGood
            ? { kind: "start-query", viewQueryKey: query.rowKey(), lastGood }
            : { kind: "start-query", viewQueryKey: query.rowKey() };
          next.queryState = reduceQueryState(s.queryState, event);
          next.pinnedTop = mergedPinnedTop();
          next.pinnedBottom = mergedPinnedBottom();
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
      if (!stringArraysEqual(previousExpandedDetail, expandedDetail)) {
        reprojectAfterDetailExpansionChange();
        events.detailExpansionChange.emit({
          expandedDetail,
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
        columns: currentColumnsState,
        sort: query.committed().sort,
        expandedGroups: groupTree.expanded(),
        expandedDetail,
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
      return buildDefaultState(normalized);
    },
    getViewState() {
      const c = viewStateCache;
      if (
        c &&
        c.columns === currentColumnsState &&
        c.sort === query.committed().sort &&
        c.groupBy === query.committed().groupBy &&
        c.columnFilters === currentColumnFilters &&
        c.normalized === normalized
      ) {
        return c.value;
      }
      const fresh = viewStateFromGridState<TRow>(
        {
          columns: currentColumnsState,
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
        columns: currentColumnsState,
        sort: query.committed().sort,
        groupBy: query.committed().groupBy,
        columnFilters: currentColumnFilters,
        normalized,
        value,
      };
      return value;
    },
    getDefaultViewState() {
      if (defaultViewStateCache?.normalized !== normalized) {
        defaultViewStateCache = {
          normalized,
          value: viewStateFromGridState<TRow>(buildDefaultState(normalized), columnIdsForView()),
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
    getNormalizedColumns() {
      return normalized;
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
      const renormalized = normalizeColumns<TRow>({
        schema: next.columns,
        overlays: currentOverlays,
        stateRefs: extractStateRefs(api.getState()),
      });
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
      const nextLayout = computeColumnLayout(nextNormalized, currentColumnsState, {
        defaultWidth: 120,
      });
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
      normalized = nextNormalized;
      normalizedById = indexColumns(normalized);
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
          pinnedTop: mergedPinnedTop(),
          pinnedBottom: mergedPinnedBottom(),
          viewport: { ...s.viewport, scrollTop: 0 },
          columnLayout: nextLayout,
        };
        if (currentColumnFilters === undefined) delete nextSnapshot.columnFilters;
        else nextSnapshot.columnFilters = currentColumnFilters;
        return nextSnapshot;
      });
      subscriptionsStore.notifyViewport();
      // Selection belongs to the old dataset (D-4): clear it (emits selectionChange when non-empty).
      selection.set(emptySelection(), "api");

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
      subscriptionsStore.update((s) => {
        const lastGood = buildLastGood(s);
        const event: StateEvent<TRow> = lastGood
          ? { kind: "invalidate", lastGood }
          : { kind: "invalidate" };
        return {
          ...s,
          queryState: reduceQueryState(s.queryState, event),
          pinnedTop: mergedPinnedTop(),
          pinnedBottom: mergedPinnedBottom(),
        };
      });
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
      const id = nextRequestId++;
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
      const projected = resolveProjectedScroll(rowId);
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
    focusCell(rowId, columnId) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!rowById.has(rowId)) {
        return err(
          gridError("validation", `focusCell: row "${rowId}" is not in the loaded window.`),
        );
      }
      const visibleColumns = visibleColumnsForState(currentColumnsState);
      let resolvedColumnId = columnId;
      if (!resolvedColumnId) {
        resolvedColumnId = visibleColumns[0]?.id;
      }
      if (!resolvedColumnId || !visibleColumns.some((column) => column.id === resolvedColumnId)) {
        return err(
          gridError("validation", `focusCell: column "${resolvedColumnId ?? ""}" is not visible.`),
        );
      }
      const id = nextRequestId++;
      const request =
        resolvedColumnId !== undefined ? { id, rowId, columnId: resolvedColumnId } : { id, rowId };
      subscriptionsStore.update((s) => ({
        ...s,
        focusedCell: { rowId, columnId: resolvedColumnId },
        pendingFocusRequest: request,
      }));
      return ok(undefined);
    },
    highlight(rowIds, className) {
      if (destroyed) return;
      highlights.add(rowIds, className);
      subscriptionsStore.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    clearHighlight(className) {
      if (destroyed) return;
      highlights.clear(className);
      subscriptionsStore.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    setMessages(next) {
      if (destroyed) return err(gridError("lifecycle", "Grid is destroyed."));
      messages = next;
      // ADR-0012: silently update the snapshot (so newly-mounted cells + getSnapshot() readers
      // see the new messages) WITHOUT firing grid listeners, then re-format mounted cells via the
      // imperative cell/row channel fan-out — no GridView/RowPool React re-render.
      subscriptionsStore.mutate((s) => {
        s.messages = next;
      });
      subscriptionsStore.notifyAllCells();
      subscriptionsStore.notifyAllRows();
      return ok(undefined);
    },
    setLocale(next) {
      if (destroyed) return err(gridError("lifecycle", "Grid is destroyed."));
      if (next.length === 0) {
        return err(gridError("validation", "Locale must be a non-empty BCP-47 string."));
      }
      locale = next;
      clearIntlFormatterCaches();
      // ADR-0012: silently update the snapshot (newly-mounted cells + getSnapshot() readers see
      // the new locale) WITHOUT firing grid listeners; mounted cells re-format via the imperative
      // cell/row channel fan-out — no GridView/RowPool React re-render.
      subscriptionsStore.mutate((s) => {
        s.locale = next;
      });
      subscriptionsStore.notifyAllCells();
      subscriptionsStore.notifyAllRows();
      return ok(undefined);
    },
    _notifyRowClick(rowId, modifiers) {
      if (destroyed) return;
      events.rowClick.emit({ rowId, modifiers });
    },
    _notifyRowFocus(rowId, source) {
      if (destroyed) return;
      events.rowFocus.emit({ rowId, source });
    },
    _notifyContextMenu(event) {
      if (destroyed) return false;
      const payloadBase = { anchor: event.anchor, preventDefault: false };
      if (event.target === "cell") {
        const payload: CellContextMenuEvent = {
          ...payloadBase,
          rowId: event.rowId,
          columnId: event.columnId,
        };
        events.cellContextMenu.emit(payload);
        return payload.preventDefault;
      }
      if (event.target === "row") {
        const payload: RowContextMenuEvent = { ...payloadBase, rowId: event.rowId };
        events.rowContextMenu.emit(payload);
        return payload.preventDefault;
      }
      const payload: HeaderContextMenuEvent = { ...payloadBase, columnId: event.columnId };
      events.headerContextMenu.emit(payload);
      return payload.preventDefault;
    },
    _emitWarning(event) {
      if (destroyed) return;
      events.warning.emit(event);
    },
    _ackScrollRequest(id) {
      subscriptionsStore.update((s) => {
        if (s.pendingScrollRequest?.id !== id) return s;
        const { pendingScrollRequest, ...rest } = s;
        void pendingScrollRequest;
        return rest as GridSnapshot<TRow>;
      });
    },
    _ackFocusRequest(id) {
      subscriptionsStore.update((s) => {
        if (s.pendingFocusRequest?.id !== id) return s;
        const { pendingFocusRequest, ...rest } = s;
        void pendingFocusRequest;
        return rest as GridSnapshot<TRow>;
      });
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
