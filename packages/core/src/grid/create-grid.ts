/**
 * `createGrid`: the composition root (phase P1 §1). It reads the options, wires the modules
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
import { noChildRowsApi, type ChildRows, type ListRowsDeps } from "../rows/child-rows-model";
import { createProjection, type LegacyProjection } from "../projection/projection";
import { nothingSelected, EMPTY_SELECTION_STATE } from "../selection/sel";
import { noSelection } from "../selection/no-selection";
import { createRangeCorners } from "../selection/range-corners";
import { defaultColumnsState } from "./column-layout";
import type { RowFormatConfig } from "./conditional-format";
import { createDiagnostics } from "../diagnostics/diagnostics";
import { createGridEventChannels, gridEventObservables } from "./internal/events";
import { definedProps } from "./internal/defined-props";
import { createTaskScope } from "./internal/task-scope";
import type { GridContext, LiveController, ResetKind } from "./internal/seams";
import type { CreateGridOptions, GridApi } from "./grid-api";
import type { GridSnapshot } from "./grid-snapshot";
import { versionError } from "./grid-state";
import { deepValueEquals } from "./state-codec";
import { createGridExport } from "../export/grid-export";
import { createFetchScheduler } from "../fetch/fetch-scheduler";
import { mergeBlockCachePolicy } from "../fetch/block-cache";
import { attachedInteractionOf } from "../interaction/open-row";
import { attachedEditSeamsOf } from "../editing/edit-seams";
import { createApplyState } from "../query/apply-state";
import { createQueryController, DEFAULT_FILTER_DEBOUNCE_MS } from "../query/query-controller";
import {
  noQuerySurfaceApi,
  type QuerySurface,
  type QuerySurfaceApi,
} from "../query/query-surface-model";
import { createColumnValues } from "../values/column-values";
import { createLiveController } from "../live/live-controller";
import { noLiveApi } from "../live/live-model";
import { namedBy } from "../live/names-field";
import { changedFields } from "./internal/equality";
import { createDefaultScheduler } from "./scheduler";
import {
  createGridStore,
  createGridStoreApi,
  invalidateQueryState,
  startQueryState,
} from "../store/grid-store";
import { computeRenderRowMetrics } from "./render-row";
import type { ViewportState } from "./viewport";
import {
  createViewportController,
  type ViewportController,
} from "../virtualizer/viewport-controller";
import { noTotalsApi } from "../totals/totals-model";
import { noViewStateApi } from "../view-state/view-state-model";
import { noCopyCells, warnsMissing } from "./internal/missing-option";
import { noKeepOnTopApi } from "../rows/keep-on-top-model";
import { createLifecycleMachine, lifecycleErr } from "../lifecycle/lifecycle";
import { valueOrThrow } from "./grid-config-error";

export { GridConfigError } from "./grid-config-error";

const DEFAULT_DETAIL_ROW_ESTIMATED_HEIGHT = 96;

export const createGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> => {
  // ─── Options ──────────────────────────────────────────────────────────────────
  // `let`: replaced in place by `setAdapter` (D-4). Every module reads it through `ctx`.
  let adapter = options.adapter;
  let capabilities: AdapterCapabilities = adapter.capabilities;
  const getRowId = options.getRowId;
  const enabled = options.enabled !== false;
  /** The row formats of the options, or nothing when there are none. */
  const rowFormatOf = ({
    rowClassName,
    rowClassRules,
    rowStyle,
  }: Pick<CreateGridOptions<TRow>, "rowClassName" | "rowClassRules" | "rowStyle">):
    | RowFormatConfig<TRow>
    | undefined =>
    (rowClassName ?? rowClassRules ?? rowStyle)
      ? definedProps({ rowClassName, rowClassRules, rowStyle })
      : undefined;
  const rowFormat = rowFormatOf(options);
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
    mergeBlockCachePolicy({
      overscanRows: prefetchRows,
      ...blockCacheOverrides,
    }),
  );
  const scheduler = options.scheduler ?? createDefaultScheduler();
  const now = (): number => (options.clock ?? Date).now();
  const refusal = options.initialState && versionError(options.initialState);
  if (refusal) console.warn(`[bmesh] initialState was ignored. ${refusal}`);
  const initialState = definedProps((!refusal && options.initialState) || {});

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
    named: (patch, counts): string | undefined =>
      namedBy(patch, query.names(), projection.row, counts),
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

  const queryTasks = createTaskScope(scheduler);
  const fetchTasks = createTaskScope(scheduler);
  const viewportTasks = createTaskScope(scheduler);
  const selectionTasks = createTaskScope(scheduler);

  // ─── Modules ──────────────────────────────────────────────────────────────────
  /** The store for the modules that are made before it. */
  const lateStore = {
    getSnapshot: () => store.getSnapshot(),
    update: (updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>) => store.update(updater),
    mutate: (mutator: (draft: GridSnapshot<TRow>) => void) => store.mutate(mutator),
    subscribe: (listener: () => void) => store.subscribe(listener),
    notifyAllCells: () => store.notifyAllCells(),
    notifyAllRows: () => store.notifyAllRows(),
    notifyViewport: () => store.notifyViewport(),
    nextIntentId: () => store.nextIntentId(),
  };
  const columns = valueOrThrow(
    createColumnValues<TRow>({
      ctx,
      overlays: options.columns ?? [],
      initialState,
      locale: options.locale ?? "en-US",
      messages: options.messages ?? {},
      now,
      store: lateStore,
      projection: () => projection,
      isDestroyed,
    }),
  );

  /**
   * For a state that comes with a query change. Its plan runs at the end of this task: when the adapter
   * answers in the same task, renderers go straight to its rows (one commit); otherwise they get this
   * state on the next frame, before that frame paints.
   */
  const updateOwed = (updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void => {
    store.updateOwed(updater);
    queryTasks.frame(store.flushOwed); // does nothing when it was told meanwhile
  };
  const query = createQueryController<TRow>({
    ctx,
    columns,
    surface,
    tasks: queryTasks,
    initialState,
    filterDebounceMs: options.filterDebounceMs ?? DEFAULT_FILTER_DEBOUNCE_MS,
    store: lateStore,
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
      updateOwed(toLoading);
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

  const viewport: ViewportController<TRow> = createViewportController<TRow>({
    store: lateStore,
    updateOwed,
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

  /**
   * A refresh answered a loaded row again. Notifies the cells whose value changed, then the row (its
   * host cells are written from the row channel). Identical data, compared by value, notifies nothing.
   */
  const rowReplaced = (rowId: string, previous: TRow, next: TRow): void => {
    const fields = changedFields(previous, next, deepValueEquals);
    for (const field of fields) store.notifyCell(rowId, field);
    if (fields.length > 0) store.notifyRow(rowId);
  };

  // Rows kept outside the cache (INV-8): the selected ids' and the open row's.
  const openRow = () => attachedInteractionOf(api);
  const rowsLanded = (rows: readonly TRow[], scope?: PathKey, offset?: number): void => {
    childRows?.landed?.(rows, offset);
    if (fetch.isOutdated()) return;
    selection.noteRows(rows, scope);
    openRow()?.noteRows(rows);
  };

  // INV-8: a block holding one of these rows is never evicted.
  const retained = (rowId: string): boolean => {
    const { cellRanges: [range] = [], focusedCell } = store.getSnapshot();
    const cells = [focusedCell, range?.anchor, range?.focus];
    if ([openRow()?.getOpenRow(), ...cells.map((cell) => cell?.rowId)].includes(rowId)) return true;
    const edit = attachedEditSeamsOf(api);
    if (edit?.getRetainedRowIds().has(rowId)) return true;
    if (childRows?.retains?.(rowId)) return true;
    return appRetained?.(rowId) === true;
  };
  const corners = createRangeCorners<TRow>({
    range: () => store.getSnapshot().cellRanges?.[0],
    indexOf: (rowId) => projection.indexOf(rowId),
    rowsIn: (first, last) => projection.rowsIn(first, last),
    groupOf: (rowId) => groupTree.api._parentGroupId(childRows?.parentOf(rowId) ?? rowId),
    // Both only grow.
    structure: () =>
      (query.isGrouped() ? groupTree.tree().cache : fetch.blockCache).structure() +
      (childRows?.version() ?? 0),
    named: (patch) => ctx.named(patch),
    end: () => api.setCellRanges([]),
  });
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
    rowReplaced,
    rowsLanded,
    resetForRefetch: (kind) => {
      resetData(kind);
      store.update((s) => ({ ...s, queryState: invalidateQueryState(s), ...pinnedBands() }));
    },
    applyHeard: () => live.flushNow(),
    isDestroyed,
    retained,
    options: {
      blockPolicy,
      requestScheduler: options.requestScheduler,
      maxRowsPerRequest,
      maxLoadedRows: options.maxLoadedRows,
      initialRange: options.initialRange,
      scrollOnQueryChange: options.scrollOnQueryChange,
    },
  });

  const groupTree: GroupTreeController<TRow> = createGroupTreeController<TRow>({
    ctx,
    query,
    blockSize: () => fetch.blockGeometry().blockSize,
    maxBlocks: blockPolicy.maxBlocks,
    retained,
    initialExpansion: initialState,
    isDestroyed,
    expansionChanged(kind) {
      api.setCellRanges([]); // R-PRO-04: other rows are between its corners
      fetch.expansionChanged(kind);
    },
    rowsLanded,
    groupsLanded: (scope, keys) => selection.noteGroups(scope, keys),
    children: () => childRows,
  });

  const rowsModel = options.keepOnTop?.over(options.childRows) ?? options.childRows;
  const childRows: ChildRows<TRow> | undefined = (
    adapter.over?.(rowsModel) ?? rowsModel
  )?.create<TRow>({
    ctx,
    query,
    fetch,
    groupTree,
    projection: () => projection,
    rowReplaced,
    news: (patch) => selection.notePatch(patch),
    isDestroyed,
  } satisfies ListRowsDeps<TRow>);

  const projection: LegacyProjection<TRow> = createProjection<TRow>({
    ctx,
    cache: fetch.cache,
    query,
    fetch,
    groups: groupTree,
    children: childRows,
    heights: viewport.heights,
    viewport,
    store: lateStore,
    detailRowsEnabled: options.detailRows === true,
    prefetchRows,
    pinnedTop: options.pinnedTop,
    pinnedBottom: options.pinnedBottom,
    initialExpandedDetail: initialState.expandedDetail,
    isDestroyed,
  });
  const { republish } = projection;
  /** A range that changed rows end is gone before they show. In place: the held rows of an editor do the same. */
  projection.republish = () => {
    corners.check();
    republish();
  };
  const pinnedBands = () => ({
    pinnedTop: projection.pinnedTop(),
    pinnedBottom: projection.pinnedBottom(),
  });
  /** What a grid shows of a query before it has rows. */
  const noRows = (isRunning: boolean) => ({
    queryState: isRunning
      ? ({ kind: "loading", viewQueryKey: query.rowKey() } as const)
      : ({ kind: "idle" } as const),
    ...definedProps({ columnFilters: query.columnFilters() }),
    rows: [],
    rowsStartIndex: 0,
    rowsStartOffset: 0,
    rowIdByIndex: [],
    renderRowMetrics: computeRenderRowMetrics([], viewport.rowHeight),
    ...pinnedBands(),
  });

  const initialSnapshot: GridSnapshot<TRow> = {
    locale: columns.locale(),
    ...noRows(enabled),
    viewport: initialViewport,
    columnLayout: initialColumnLayout,
    highlights: new Map(),
    messages: columns.messages(),
    ...definedProps({ rowFormat }),
    selection: nothingSelected(),
  };
  const store = createGridStore<TRow>({ initial: initialSnapshot });

  const selection = (options.selection ?? noSelection).create<TRow>({
    ctx,
    store,
    query,
    fetch,
    groupTree,
    projection,
    topIds: childRows?.topIds,
    tasks: selectionTasks,
    guard: (operation) => guard(operation),
    scopeError: () => surface?.scopeError(query.desired()),
    isDestroyed,
  });
  selection.init(initialState.selection ?? EMPTY_SELECTION_STATE, query.lostFilters());

  const live: LiveController<TRow> = createLiveController<TRow>({
    ctx,
    isDestroyed,
    patchQueue: options.patchQueue,
    query,
    fetch,
    projection,
    corners,
    notePatch(patch) {
      selection.notePatch(patch);
      openRow()?.notePatch(patch);
      childRows?.heard?.(patch);
    },
    store,
    updateGroup: groupTree.update,
    rowPatched: childRows?.patched,
    invalidate(reason, source, paced) {
      if (destroyed) return;
      // A patch of a grouped view: the rows kept for the selection have heard it.
      selection.countsStale(source === "grouped-row-move");
      fetch.invalidate(reason, source, paced);
    },
    countsStale: () => selection.countsStale(),
    whenClosed(rowId, run) {
      const edit = attachedEditSeamsOf(api);
      if (edit) edit.whenClosed(rowId, run);
      else run();
    },
    announced(patch) {
      fetch.announced(patch);
      if (patch) childRows?.heard?.(patch);
      selection.announced(patch);
    },
    demand: (reason) => fetch.demand(reason),
  });

  // ─── Reset coordinator (phase P1 §2) ───────────────────────────────────────
  const resetData = (kind: ResetKind, opts: { fromApplyState?: boolean } = {}): void => {
    // The rows between the corners are other ones now (R-PRO-04).
    if (kind !== "invalidate") api.setCellRanges([]);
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

  /** Adapter-bound methods (INV-2): only a `running` grid may talk to the adapter. */
  const guard = (operation: string): AdapterResult<void> | undefined => {
    if (destroyed) return err(gridError("lifecycle", "Grid has been destroyed."));
    return lifecycle.isRunning() ? undefined : lifecycleErr(lifecycle.status, operation);
  };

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

  const exportData = createGridExport<TRow>({
    ctx,
    guard: () => guard("exportData"),
    query,
    fetch,
    loadedRows: projection.api.getLoadedRows,
    textOf: columns.format,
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
    ctx,
    columns,
    query,
    store,
    surface,
    groupTree,
    loadedRows: projection.api.getLoadedRows,
    api: () => api,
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
    columnLayout: () => columns.layout(),
    rangeSet: corners.set,
    ttlRefused: warnsMissing(ctx, "live", "deferredLive()"),
  });

  ctx.deferred = options.live?.create<TRow>({
    ctx,
    query,
    store,
    fetch,
    live,
    selection,
    groupTree,
    retained,
    corners,
  });

  // ─── API ──────────────────────────────────────────────────────────────────────
  const api: GridApi<TRow> = {
    ...storeApi.api,
    _dragRange: corners.drag,
    ...noLiveApi(ctx),
    getCapabilities: () => ctx.capabilities(),
    ...columns.api,
    exportData,
    ...projection.api,
    getRowId: (row) => getRowId(row),
    getLastChange: (rowId, columnId) => live.lastChange(rowId, columnId),
    diagnostics: diagnostics.api,
    events: gridEventObservables(events),
    ...query.api,
    ...(surface?.api ?? (noQuerySurfaceApi as QuerySurfaceApi<TRow>)),
    ...groupTree.api,
    ...noKeepOnTopApi,
    ...(childRows?.api ?? noChildRowsApi(ctx)),
    ...applyState.api,
    ...(viewStateApi ?? noViewStateApi(ctx)),
    copyCells: noCopyCells,
    ...noTotalsApi,
    _now: now,
    _setShown(next, isQuiet) {
      if (destroyed) return;
      projection.setAppPinned(next.pinnedTop, next.pinnedBottom);
      const rowFormat = rowFormatOf(next);
      if (!isQuiet) return store.update((s) => ({ ...s, ...pinnedBands(), rowFormat }));
      // As `setLocale`: written into the snapshot, and only the rows and cells hear of it. The rules go
      // into the object that the rows have: no render hands them another one.
      store.mutate((s) => {
        Object.assign(s, pinnedBands());
        Object.assign(s.rowFormat ?? {}, rowFormat);
      });
      store.notifyAllRows();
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
    setAdapter(next, overlays) {
      if (lifecycle.isDestroyed()) return lifecycleErr(lifecycle.status, "setAdapter");
      if (next === adapter) return overlays ? api.setColumnOverlays(overlays) : ok(undefined);
      // As it was asked for: what waits for a debounce goes along.
      const before = query.desired();
      const expansion = groupTree.expansion();
      // First what can fail, before anything is touched: columns that do not fit the new schema leave the
      // grid exactly as it was (D-4), and so does a restriction of the app. Other clauses that do not fit
      // are left out.
      const renormalized = columns.normalizeFor(schemaOf(next), overlays);
      if (!renormalized.ok) return renormalized;
      const nextNormalized = renormalized.value;
      const defined = defaultColumnsState(nextNormalized);
      const visible = columns.validateVisible(nextNormalized, defined);
      if (!visible.ok) return visible;
      const nextQuery = query.prepare(
        { programmaticFilter: query.programmaticFilter(), columnFilters: query.columnFilters() },
        before,
        { adapter: next, columns: nextNormalized },
      );
      if (!nextQuery.ok) return nextQuery;

      // Commit: stop everything bound to the old adapter, then swap.
      viewport.toTop();
      haltActivity();
      diagnostics.bumpEpoch();
      diagnostics.noteAdapterSwap(); // emits the "adapter-swapped" lifecycle event
      adapter = next;
      capabilities = next.capabilities;
      fetch.swapAdapter(capabilities);
      columns.commit(nextNormalized, overlays);
      // The user hid each column that is left: the first one shows, rather than none.
      const state = columns.columnsState();
      if (!columns.validateVisible(nextNormalized, state).ok) {
        const first = defined.order.find((id) => !defined.hidden.includes(id));
        columns.setColumnsState({ ...state, hidden: state.hidden.filter((id) => id !== first) });
      }
      query.assign(nextQuery.value);
      resetData("adapter-swap");
      store.update(({ columnFilters: _, ...s }) => ({
        ...s,
        ...noRows(started),
        columnLayout: columns.layout(),
      }));
      // Selection belongs to the old dataset (D-4): clear it (emits selectionChange when non-empty).
      if (options.selection) api.clearSelection();
      if (started) {
        live.attach();
        fetch.start();
      }
      query.sayDropped(nextQuery.value.warnings);
      query.said(before, "state");
      groupTree.emitIfChanged(expansion, "state");
      return ok(undefined);
    },
    refresh(opts) {
      const refused = guard("refresh");
      if (refused) return refused;
      const mode = opts?.mode ?? "revalidate";
      // A search that still waits goes along: one request, for the rows that were asked for last.
      query.flush();
      if (opts?.selection === "clear") api.clearSelection();
      selection.countsStale();
      fetch.refresh(mode);
      if (mode === "reset") viewport.toTop();
      return ok(undefined);
    },
    retry() {
      const refused = guard("retry");
      if (refused) return refused;
      fetch.retry();
      return ok(undefined);
    },
    invalidate(reason) {
      const refused = guard("invalidate");
      if (refused) return refused;
      selection.countsStale();
      fetch.invalidate(reason);
      return ok(undefined);
    },
    destroy() {
      if (!lifecycle.destroy()) return;
      destroyed = true;
      diagnostics.emitLifecycle({ kind: "destroyed", gridId: diagnostics.gridId });
      // Aborts row-range AND group-children requests (INV-13).
      haltActivity();
      viewport.dispose();
      live.dispose();
      store.destroy();
      groupTree.dispose();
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

  const parts = { api, ctx, fetch, groupTree, query, selection, store };
  options.totals?.create(parts);
  options.openRow?.create(parts);
  options.exporter?.extend(api);
  options.copier?.extend(api);
  options.viewState?.open(api);
  if (enabled) api.start();
  ctx.deferred?.extend(api);
  return api;
};
