/**
 * `createGrid`: the composition root (phase v2-01 §1). It reads the options, wires the modules
 * (each a factory with an explicit dependency list), spreads their api fragments, coordinates the
 * data reset and owns the lifecycle (INV-2). Modules read the adapter only through `ctx`, so the
 * in-place `setAdapter` swap (D-4) stays correct.
 */
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ColumnDef } from "../columns/column-def";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import {
  createGroupTreeController,
  type GroupTreeController,
} from "../group-tree/group-tree-controller";
import type { PathKey } from "../group-tree/path-key";
import { noChildRowsApi, type ChildRows } from "../rows/child-rows-model";
import { createProjection, type LegacyProjection } from "../projection/projection";
import { nothingSelected, EMPTY_SELECTION_STATE } from "../selection/sel";
import { noSelection } from "../selection/no-selection";
import type { RowFormatConfig } from "./conditional-format";
import { createDiagnostics } from "../diagnostics/diagnostics";
import { createGridEventChannels, gridEventObservables } from "./internal/events";
import { createTaskScope } from "./internal/task-scope";
import type { GridContext, LiveController, ResetKind } from "./internal/seams";
import type { CreateGridOptions, GridApi } from "./grid-api";
import type { GridSnapshot } from "./grid-snapshot";
import { migrateGridState } from "./grid-state";
import { deepValueEquals } from "./state-codec";
import { createGridExport } from "../export/grid-export";
import { createFetchScheduler } from "../fetch/fetch-scheduler";
import { resolveBlockCachePolicy } from "../fetch/block-cache";
import { attachedInteractionOf } from "../interaction/open-row";
import { attachedEditSeamsOf } from "../editing/edit-seams";
import { createApplyState } from "../query/apply-state";
import { createQueryController, DEFAULT_FILTER_DEBOUNCE_MS } from "../query/query-controller";
import {
  noQuerySurfaceApi,
  type QuerySurface,
  type QuerySurfaceApi,
} from "../query/query-surface-model";
import { extractStateRefs } from "../query/state-refs";
import { createColumnValues, visibleColumnCount } from "../values/column-values";
import { createLiveController } from "../live/live-controller";
import type { LivePatch } from "../live/patch";
import { noLiveApi } from "../live/live-model";
import { createDefaultScheduler } from "./scheduler";
import {
  createGridStore,
  createGridStoreApi,
  invalidateQueryState,
  startQueryState,
} from "../store/grid-store";
import { validateAggregations, validateGroupBy } from "./group-validation";
import { computeRenderRowMetrics } from "./render-row";
import type { ViewportState } from "./viewport";
import {
  createViewportController,
  type ViewportController,
} from "../virtualizer/viewport-controller";
import { noViewStateApi } from "../view-state/view-state-model";
import { createLifecycleMachine, lifecycleErr } from "../lifecycle/lifecycle";
import { GridConfigError, valueOrThrow } from "./grid-config-error";

export { GridConfigError } from "./grid-config-error";

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

export const createGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> => {
  // ─── Options ──────────────────────────────────────────────────────────────────
  // `let`: replaced in place by `setAdapter` (D-4). Every module reads it through `ctx`.
  let adapter = options.adapter;
  let capabilities: AdapterCapabilities = adapter.capabilities;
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
  const prefetchRows = options.prefetchRows ?? 50;
  // Rows mounted above/below the visible rows (PF-OVERSCAN, D-7: 10). Fetching still reads
  // `prefetchRows` ahead, so the cache stays warm while the DOM stays small.
  const overscanRows = Math.min(options.overscanRows ?? 10, prefetchRows);
  const maxRowsPerRequest = options.maxRowsPerRequest ?? 500;
  const { retained: appRetained, ...blockCacheOverrides } = options.blockCache ?? {};
  // Fetch overscan: the blocks pinned around the visible rows cover `prefetchRows` (the DOM
  // overscan stays `overscanRows`).
  const blockPolicy = valueOrThrow(
    resolveBlockCachePolicy({
      overscanRows: prefetchRows,
      ...blockCacheOverrides,
    }),
  );
  const scheduler = options.scheduler ?? createDefaultScheduler();
  const initialState = options.initialState ? migrateGridState(options.initialState) : undefined;

  // ─── Lifecycle state (INV-2) ──────────────────────────────────────────────────
  // `destroyed`/`started` mirror the machine for the hot paths: `started` is true only while running.
  const lifecycle = createLifecycleMachine();
  let destroyed = false;
  let started = false;
  const isDestroyed = (): boolean => destroyed;

  // ─── Context ──────────────────────────────────────────────────────────────────
  const events = createGridEventChannels<TRow>();
  const diagnostics = createDiagnostics();
  const ctx: GridContext<TRow> = {
    adapter: () => adapter,
    capabilities: () => capabilities,
    schema: (loaded) => schemaOf(adapter, loaded),
    getRowId,
    scheduler,
    diagnostics,
    events,
    isLive: () => started && !destroyed,
  };
  /** The columns of an adapter, with the computed columns of the query surface. */
  const schemaOf = (from: Adapter<TRow>, loaded?: boolean): readonly ColumnDef<TRow>[] =>
    surface?.schemaFor(from, loaded) ?? from.columns;
  const surface: QuerySurface<TRow> | undefined = options.querySurface?.create(ctx, () => ({
    api,
    columns,
    options,
    query,
    store,
  }));

  valueOrThrow(validateGroupBy(initialState?.groupBy, ctx.schema(), capabilities.grouping));
  valueOrThrow(
    validateAggregations(initialState?.aggregations, ctx.schema(), capabilities.aggregations),
  );

  const queryTasks = createTaskScope(scheduler);
  const fetchTasks = createTaskScope(scheduler);
  const viewportTasks = createTaskScope(scheduler);
  const selectionTasks = createTaskScope(scheduler);

  // ─── Modules ──────────────────────────────────────────────────────────────────
  const columns = valueOrThrow(
    createColumnValues<TRow>({
      ctx,
      overlays: options.columns ?? [],
      initialState,
      initialStateRefs: extractStateRefs(initialState),
      locale: options.locale ?? "en-US",
      messages: options.messages ?? {},
      store: {
        update: (updater) => store.update(updater),
        mutate: (mutator) => store.mutate(mutator),
        notifyAllCells: () => store.notifyAllCells(),
        notifyAllRows: () => store.notifyAllRows(),
      },
      row: (rowId) => projection.row(rowId),
      isDestroyed,
      stateRefs: () => extractStateRefs(api.getState()),
    }),
  );

  let cancelOwedFrame: (() => void) | undefined;
  const query = createQueryController<TRow>({
    ctx,
    columns,
    surface,
    tasks: queryTasks,
    initialState,
    filterDebounceMs: options.filterDebounceMs ?? DEFAULT_FILTER_DEBOUNCE_MS,
    store: { update: (updater) => store.update(updater) },
    fetch: { noteReason: (r) => fetch.noteReason(r), demand: (r) => fetch.demand(r) },
    selection: { onQueryCommitted: (c) => selection.onQueryCommitted(c) },
    groupTree: { onGroupByChanged: () => groupTree.onGroupByChanged() },
    resetForQuery: (nextKey) => {
      resetData("query");
      const toLoading = (s: GridSnapshot<TRow>): GridSnapshot<TRow> => ({
        ...s,
        queryState: startQueryState(s, nextKey),
        ...pinnedBands(),
      });
      if (!ctx.isLive()) {
        store.update(toLoading);
        return;
      }
      // The plan runs at the end of this task. When the adapter answers in the same task, renderers
      // go straight to its rows (one commit); otherwise they get the loading state on the next
      // frame, before that frame paints.
      store.updateOwed(toLoading);
      cancelOwedFrame?.();
      cancelOwedFrame = queryTasks.frame(store.flushOwed);
    },
    isDestroyed,
  });

  const initialViewport: ViewportState = {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: rowHeight * 20,
    containerWidth: 0,
    rowHeight,
    ...options.initialViewport,
  };
  const initialColumnLayout = columns.layout();
  if (visibleColumnCount(initialColumnLayout) === 0) {
    throw new GridConfigError(gridError("validation", "At least one column must remain visible."));
  }

  const viewport: ViewportController<TRow> = createViewportController<TRow>({
    store: {
      getSnapshot: () => store.getSnapshot(),
      update: (updater) => store.update(updater),
      subscribe: (listener) => store.subscribe(listener),
      notifyViewport: () => store.notifyViewport(),
      nextIntentId: () => store.nextIntentId(),
    },
    events,
    tasks: viewportTasks,
    projection: () => projection,
    fetch: () => fetch,
    initialViewport,
    detailRowsEnabled: options.detailRows === true,
    detailRowEstimatedHeight:
      options.detailRowEstimatedHeight ?? DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT,
    overscanRows,
    isDestroyed,
    isLive: () => ctx.isLive(),
  });

  // INV-8: a block holding one of these rows is never evicted.
  const retained = (rowId: string): boolean => {
    if (store.getSnapshot().focusedCell?.rowId === rowId) return true;
    if (attachedInteractionOf(api)?.getOpenRow() === rowId) return true;
    const edit = attachedEditSeamsOf(api);
    if (edit?.getRetainedRowIds().has(rowId)) return true;
    if (edit?.getDraftSource()?.getRowIds().includes(rowId)) return true;
    return appRetained?.(rowId) === true;
  };
  const fetch = createFetchScheduler<TRow>({
    ctx,
    query,
    tasks: fetchTasks,
    store: {
      getSnapshot: () => store.getSnapshot(),
      dispatch: (event) => store.queryState.dispatch(event),
    },
    viewport,
    projection: {
      scrollExtent: (snap, o) => projection.scrollExtent(snap, o),
      setAdapterPinned: (response) => projection.setAdapterPinned(response),
      settle: () => projection.settle(),
      republish: () => projection.republish(),
      row: (rowId) => projection.row(rowId),
    },
    groups: () => groupTree,
    children: () => childRows,
    moveFocus: (rowId) =>
      store.update((s) =>
        s.focusedCell === undefined ? s : { ...s, focusedCell: { ...s.focusedCell, rowId } },
      ),
    rowReplaced: (rowId, previous, next) => rowReplaced(rowId, previous, next),
    rowsLanded: (rows) => rowsLanded(rows),
    resetForRefetch: (kind) => {
      resetData(kind);
      store.update((s) => ({ ...s, queryState: invalidateQueryState(s), ...pinnedBands() }));
    },
    isDestroyed,
    retained,
    options: {
      blockPolicy,
      requestScheduler: options.requestScheduler,
      maxRowsPerRequest,
      maxLoadedRows: options.maxLoadedRows,
      prefetchRows,
      initialRange: options.initialRange,
    },
  });

  /**
   * A refresh answered a loaded row again. Notifies the cells whose value changed, then the row (its
   * host cells are written from the row channel). Identical data, compared by value, notifies nothing.
   */
  const rowReplaced = (rowId: string, previous: TRow, next: TRow): void => {
    const before = previous as Record<string, unknown>;
    const after = next as Record<string, unknown>;
    let changed = false;
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (deepValueEquals(before[field], after[field])) continue;
      changed = true;
      store.notifyCell(rowId, field);
    }
    if (changed) store.notifyRow(rowId);
  };

  const groupTree: GroupTreeController<TRow> = createGroupTreeController<TRow>({
    ctx,
    query,
    blockSize: () => fetch.blockGeometry().blockSize,
    maxBlocks: blockPolicy.maxBlocks,
    retained,
    initialExpansion: initialState,
    isDestroyed,
    expansionChanged: (kind) => fetch.expansionChanged(kind),
    rowsLanded: (rows, scope) => rowsLanded(rows, scope),
    groupsLanded: (scope, keys) => selection.noteGroups(scope, keys),
    children: () => childRows,
  });

  const childRows: ChildRows<TRow> | undefined = options.childRows?.create<TRow>({
    ctx,
    query,
    fetch,
    groupTree,
    projection: () => projection,
    isDestroyed,
  });

  const projection: LegacyProjection<TRow> = createProjection<TRow>({
    ctx,
    cache: fetch.cache,
    query,
    fetch,
    groups: groupTree,
    children: childRows,
    heights: viewport.heights,
    viewport,
    store: { getSnapshot: () => store.getSnapshot(), update: (updater) => store.update(updater) },
    detailRowsEnabled: options.detailRows === true,
    prefetchRows,
    overscanRows,
    pinnedTop: options.pinnedTop,
    pinnedBottom: options.pinnedBottom,
    initialExpandedDetail: initialState?.expandedDetail,
    isDestroyed,
  });
  const pinnedBands = () => ({
    pinnedTop: projection.pinnedTop(),
    pinnedBottom: projection.pinnedBottom(),
  });

  const initialSnapshot: GridSnapshot<TRow> = {
    queryState: enabled ? { kind: "loading", viewQueryKey: query.rowKey() } : { kind: "idle" },
    locale: columns.locale(),
    rows: [],
    rowsStartIndex: 0,
    rowsStartOffset: 0,
    rowIdByIndex: [],
    renderRowMetrics: computeRenderRowMetrics([], () => initialViewport.rowHeight),
    ...pinnedBands(),
    viewport: initialViewport,
    columnLayout: initialColumnLayout,
    highlights: new Map(),
    messages: columns.messages(),
    ...(rowFormat !== undefined ? { rowFormat } : {}),
    selection: nothingSelected(),
  };
  const initialColumnFilters = query.columnFilters();
  if (initialColumnFilters !== undefined) initialSnapshot.columnFilters = initialColumnFilters;
  const store = createGridStore<TRow>({ initial: initialSnapshot, scheduler });

  const selection = (options.selection ?? noSelection).create<TRow>({
    ctx,
    store,
    query,
    fetch,
    groupTree,
    projection,
    tasks: selectionTasks,
    guard: (operation) => ensureNotDestroyed() ?? ensureRunning(operation),
    scopeError: () => surface?.scopeError(query.desired()),
    isDestroyed,
  });
  selection.init(initialState?.selection ?? EMPTY_SELECTION_STATE, query.lostFilters());

  // Rows kept outside the cache (INV-8): the selected ids' and the open row's.
  const openRow = () => attachedInteractionOf(api);
  const rowsLanded = (rows: readonly TRow[], scope?: PathKey): void => {
    if (fetch.isOutdated()) return;
    selection.noteRows(rows, scope);
    openRow()?.noteRows(rows);
  };

  const notePatch = (patch: LivePatch<TRow>): void => {
    selection.notePatch(patch);
    openRow()?.notePatch(patch);
  };
  const live: LiveController<TRow> = createLiveController<TRow>({
    ctx,
    isDestroyed,
    patchQueue: options.patchQueue,
    query,
    fetch,
    projection: {
      onRowDeleted: (rowId) => projection.onRowDeleted(rowId),
      republish: () => projection.republish(),
    },
    notePatch,
    store,
    updateGroup: (patch) => groupTree.update(patch),
    rowPatched: childRows?.patched,
    invalidate(reason, source) {
      if (destroyed) return;
      // A patch of a grouped view: the rows kept for the selection have heard it.
      selection.countsStale(source === "grouped-row-move");
      fetch.invalidate(reason, source);
    },
    countsStale: () => selection.countsStale(),
    announced(patch, waits) {
      if (!waits) fetch.announced(patch);
      selection.announced(patch, waits);
    },
    demand: (reason) => fetch.demand(reason),
  });

  // ─── Reset coordinator (phase v2-01 §2) ───────────────────────────────────────
  const resetData = (kind: ResetKind, opts: { fromApplyState?: boolean } = {}): void => {
    // Every data reset starts a new fetch epoch (INV-3): re-fetching afterwards is never a duplicate.
    diagnostics.bumpEpoch();
    projection.reset(kind); // first: it holds the rows on screen
    fetch.reset(kind);
    viewport.reset();
    if (kind === "query") live.queryChanged();
    // applyState keeps the live ledger (behaviour kept from before the extraction).
    if (!opts.fromApplyState) live.reset(kind);
    groupTree.reset(kind);
    childRows?.reset(kind);
    ctx.deferred?.reset(kind);
  };

  const ensureNotDestroyed = (): AdapterResult<void> | undefined =>
    destroyed ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;
  /** Adapter-bound methods (INV-2): only a `running` grid may talk to the adapter. */
  const ensureRunning = (operation: string): AdapterResult<void> | undefined =>
    lifecycle.isRunning() ? undefined : lifecycleErr(lifecycle.status, operation);

  /**
   * Stop every side effect (stop/destroy/setAdapter): pending frames and timers, in-flight row and
   * group requests, the live subscription and queued patches. State and cache are kept; `loading`
   * entries of aborted requests are dropped so a later start re-requests them. A pending
   * debounced query change is committed first (no fetch while not running), never lost.
   */
  const haltActivity = (): void => {
    if (!destroyed) query.flush();
    // Aborted requests may be re-issued by a later start(): a new epoch, not a duplicate (D-3).
    diagnostics.bumpEpoch();
    queryTasks.cancelAll();
    store.flushOwed(); // its frame was just cancelled
    viewportTasks.cancelAll();
    selectionTasks.cancelAll();
    selection.halt();
    viewport.halt();
    fetch.halt();
    childRows?.halt();
    live.detach();
    ctx.deferred?.halt();
  };

  const gridExport = createGridExport<TRow>({
    ctx,
    guard: () => ensureNotDestroyed() ?? ensureRunning("exportData"),
    query,
    loadedRows: () => api.getLoadedRows(),
    formattedCellValue: (rowId, columnId) => api.getFormattedCellValue(rowId, columnId),
    selectionPayload: selection.exportPayload,
  });
  const applyState = createApplyState<TRow>({
    ctx,
    columns,
    query,
    groupTree,
    projection,
    selection,
    store,
    fetch,
    resetData,
    isDestroyed,
  });
  const viewStateApi = options.viewState?.create<TRow>({
    columns,
    query,
    store,
    applyState: (state, o) => api.applyState(state, o),
    isDestroyed,
  });
  const storeApi = createGridStoreApi<TRow>({
    store,
    events,
    isDestroyed,
    // Group rows take the focus, and a placeholder does: it moves to the row that lands there (E-45).
    hasRow: (rowId) =>
      projection.hasRow(rowId) || (projection.renderRow(rowId)?.kind ?? "detail") !== "detail",
    visibleColumns: () => columns.visibleColumns(),
  });

  const deferred = options.live?.create<TRow>({
    ctx,
    query,
    store,
    fetch: {
      ...fetch,
      refresh(mode, reason) {
        selection.countsStale();
        fetch.refresh(mode, reason);
      },
      outdateViews() {
        selection.countsStale();
        fetch.outdateViews();
      },
    },
    live: {
      ...live,
      notePatch,
      forgetRow(rowId) {
        selection.pruneDeleted(rowId);
        live.forgetRow(rowId);
      },
    },
    rows: projection.api,
    marks: storeApi.api,
    groups: groupTree,
    retained,
  });
  ctx.deferred = deferred;

  // ─── API ──────────────────────────────────────────────────────────────────────
  const api: GridApi<TRow> = {
    ...storeApi.api,
    ...(deferred?.api ?? noLiveApi(ctx)),
    getCapabilities: () => ctx.capabilities(),
    ...columns.api,
    ...gridExport.api,
    ...projection.api,
    getRowId: (row) => getRowId(row),
    getLastChange: (rowId, columnId) => live.lastChange(rowId, columnId),
    diagnostics: diagnostics.api,
    events: gridEventObservables(events),
    ...query.api,
    ...(surface?.api ?? (noQuerySurfaceApi as QuerySurfaceApi<TRow>)),
    ...groupTree.api,
    ...(childRows?.api ?? noChildRowsApi(ctx)),
    ...applyState.api,
    ...(viewStateApi ?? noViewStateApi),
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
      query.emitInitialWarnings();
      if (store.getSnapshot().queryState.kind === "idle") {
        store.queryState.dispatch({ kind: "start-query", viewQueryKey: query.rowKey() });
      }
      fetch.start();
      live.attach();
      selection.start();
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
      // An immediate change: a pending debounced facet commits first.
      query.flush();
      const nextCapabilities = next.capabilities;
      const committed = query.committed();
      const nextSchema = schemaOf(next);
      // Validate the current view state against the new schema before touching anything, so an
      // incompatible adapter leaves the grid exactly as it was (D-4).
      const groupValidation = validateGroupBy(
        committed.groupBy,
        nextSchema,
        nextCapabilities.grouping,
      );
      if (!groupValidation.ok) return err(groupValidation.error);
      const aggValidation = validateAggregations(
        committed.aggregations,
        nextSchema,
        nextCapabilities.aggregations,
      );
      if (!aggValidation.ok) return err(aggValidation.error);
      const renormalized = columns.normalizeFor(nextSchema);
      if (!renormalized.ok) return err(renormalized.error);
      const nextNormalized = renormalized.value;
      // Every query reference (sort/filter/group/aggregation) must resolve in the new schema.
      const nextIds = new Set<string>(nextNormalized.map((column) => column.id));
      for (const column of nextSchema) {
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
      const nextLayout = columns.layout(columns.columnsState(), nextNormalized);
      if (visibleColumnCount(nextLayout) === 0) {
        return err(gridError("validation", "At least one column must remain visible."));
      }
      const nextQuery = query.prepare(
        { programmaticFilter: query.programmaticFilter(), columnFilters: query.columnFilters() },
        committed,
        { adapter: next, columns: nextNormalized },
      );
      if (!nextQuery.ok) return nextQuery;
      const nextKey = query.computeKey(nextQuery.value.viewQuery);
      if (!nextKey.ok) return err(nextKey.error);

      // Commit: stop everything bound to the old adapter, then swap.
      haltActivity();
      diagnostics.bumpEpoch();
      diagnostics.noteAdapterSwap(); // emits the "adapter-swapped" lifecycle event
      adapter = next;
      capabilities = nextCapabilities;
      fetch.swapAdapter(nextCapabilities);
      columns.commit(nextNormalized);
      query.assign(nextQuery.value);
      resetData("adapter-swap");
      query.emitColumnFilterWarnings(nextQuery.value.warnings);
      const columnFilters = query.columnFilters();
      store.update((s) => {
        const nextSnapshot: GridSnapshot<TRow> = {
          ...s,
          queryState: started
            ? { kind: "loading", viewQueryKey: query.rowKey() }
            : { kind: "idle" },
          rows: [],
          rowsStartIndex: 0,
          rowsStartOffset: 0,
          rowIdByIndex: [],
          renderRowMetrics: computeRenderRowMetrics([], () => viewport.rowHeight()),
          ...pinnedBands(),
          viewport: { ...s.viewport, scrollTop: 0 },
          columnLayout: nextLayout,
        };
        if (columnFilters === undefined) delete nextSnapshot.columnFilters;
        else nextSnapshot.columnFilters = columnFilters;
        return nextSnapshot;
      });
      store.notifyViewport();
      // Selection belongs to the old dataset (D-4): clear it (emits selectionChange when non-empty).
      if (options.selection) api.clearSelection();
      api.setCellRanges([]);
      if (started) {
        live.attach();
        fetch.start();
      }
      return ok(undefined);
    },
    refresh(opts) {
      const guard = ensureNotDestroyed() ?? ensureRunning("refresh");
      if (guard) return guard;
      const mode = opts?.mode ?? "revalidate";
      // A search that still waits goes along: one request, for the rows that were asked for last.
      query.flush();
      if (opts?.selection === "clear") api.clearSelection();
      deferred?.rereads();
      selection.countsStale();
      fetch.refresh(mode);
      if (mode === "reset" && store.getSnapshot().viewport.scrollTop !== 0) {
        api.setViewport({ scrollTop: 0 });
      }
      return ok(undefined);
    },
    refetch() {
      return api.refresh({ mode: "reset" });
    },
    retry() {
      const guard = ensureNotDestroyed() ?? ensureRunning("retry");
      if (guard) return guard;
      if (!deferred?.retry()) fetch.retry();
      return ok(undefined);
    },
    invalidate(reason) {
      const guard = ensureNotDestroyed() ?? ensureRunning("invalidate");
      if (guard) return guard;
      deferred?.rereads();
      selection.countsStale();
      fetch.invalidate(reason);
      return ok(undefined);
    },
    destroy() {
      if (!lifecycle.destroy()) return;
      destroyed = true;
      diagnostics.emitLifecycle({ kind: "destroyed", gridId: diagnostics.gridId });
      started = false;
      // Aborts row-range AND group-children requests (INV-13).
      haltActivity();
      query.dispose();
      viewport.dispose();
      live.dispose();
      store.destroy();
      groupTree.dispose();
      fetch.dispose();
      diagnostics.dispose(); // INV-13: 0 listeners after destroy
    },
    ...viewport.api,
  };

  // No gridKey exists before the P0 lifecycle work; the grid id stands in for it.
  diagnostics.emitLifecycle({
    kind: "created",
    gridId: diagnostics.gridId,
    gridKey: diagnostics.gridId,
  });

  options.viewState?.open(api);
  if (enabled) api.start();
  return api;
};
