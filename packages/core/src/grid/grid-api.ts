import type { Adapter } from "../adapter/adapter";
import type { ChildRowsApi, ChildRowsModel } from "../rows/child-rows-model";
import type { KeepOnTopApi, KeepOnTopModel } from "../rows/keep-on-top-model";
import type { ViewStateModel } from "../view-state/view-state-model";
import type {
  QuerySurfaceApi,
  QuerySurfaceModel,
  SurfaceState,
} from "../query/query-surface-model";
import type { AggregateValue } from "../aggregates/aggregates";
import type { TotalsApi, TotalsModel } from "../totals/totals-model";
import type { OpenRowModel, RowRemovedEvent } from "../interaction/track-open-row";
import type { AdapterCapabilities, ExportFormat } from "../adapter/capabilities";
import type { AdapterResult } from "../adapter/errors";
import type { ExportDataResult } from "../adapter/export-request";
import type { ColumnDef, Field } from "../columns/column-def";
import type { CsvBuilderOptions } from "../export/build-csv";
import type { OutputType } from "../export/cell-text";
import type { CopyCellsOptions, CopyCellsResult } from "../export/copy-model";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Range,
  SortClause,
} from "../adapter/query";
import type { ColumnFilterModel } from "../filtering/column-filter-model";
import type { BMeshMessages } from "../i18n/messages";
import type { Selection, SelectionPolicy } from "../selection/sel";
import type { RangeSelection } from "../selection/selection";
import type {
  SelectionCount,
  SelectionModel,
  SelectRowsOptions,
} from "../selection/selection-store";
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";
import type { RowFormatConfig } from "./conditional-format";
import type { GridDiagnosticEvent } from "./diagnostic";
import type { DiagnosticsApi } from "../diagnostics/fetch-reason";
import type {
  GridWarningEvent,
  AggregationsChangeEvent,
  CellContextMenuEvent,
  ColumnsChangeEvent,
  ColumnsChangeOrigin,
  ContextMenuAnchor,
  DetailExpansionChangeEvent,
  GroupByChangeEvent,
  GroupExpansionChangeEvent,
  GridScrollEvent,
  HeaderContextMenuEvent,
  KeyModifiers,
  LiveBackpressureEvent,
  Observable,
  RowClickEvent,
  RowContextMenuEvent,
  RowFocusEvent,
  CellRangesChangeEvent,
  SelectionChangeEvent,
  SelectionNarrowedEvent,
  RangeSelectEvent,
  SelectionPrunedEvent,
  SortChangeEvent,
} from "./events";
import type {
  ClearableGridStatePatch,
  ColumnWidth,
  GridState,
  InitialGridState,
  PersistedGridState,
} from "./grid-state";
import type { HighlightOptions, LiveApi, LiveModel } from "../live/live-model";
import type { LastChange } from "../live/patch";
import type { DraftsState, GridSnapshot, ScrollToRowOptions } from "./grid-snapshot";
import type { RenderRow } from "./render-row";
import type { Scheduler } from "./scheduler";
import type { BlockCachePolicy } from "../fetch/block-cache";
import type { RequestScheduler } from "../fetch/request-scheduler";
import type { ViewportState } from "./viewport";
import type {
  AppliedView,
  ApplyViewStateOptions,
  ViewState,
  ViewStateListener,
} from "../view-state/view-state";
import type { LifecycleApi } from "../lifecycle/lifecycle";

export interface CreateGridOptions<TRow> {
  adapter: Adapter<TRow>;
  /**
   * The id of a row. It has to stay the same for as long as the row exists. A row that gets another id
   * by a live change is read again and shows it, but it is a new row for everything that goes by ids:
   * its tick is gone, and under a select-all it is selected like any other, also when the row was left
   * out before.
   */
  getRowId: (row: TRow) => string;
  columns?: readonly ColumnOverlay<TRow>[];
  /** A saved state, or a part of one: `{ groupBy: [{ field: "status" }] }`. */
  initialState?: InitialGridState<TRow>;
  /**
   * Auto-start on construction (default `true`, kept for backward compatibility). Pass `false`
   * for a side-effect-free construction (INV-2): the grid stays `created` until `start()`.
   * `useGridApi` always constructs with `false` and starts in a layout effect.
   */
  enabled?: boolean;
  locale?: string;
  messages?: BMeshMessages;
  rowClassName?: RowFormatConfig<TRow>["rowClassName"];
  rowClassRules?: RowFormatConfig<TRow>["rowClassRules"];
  rowStyle?: RowFormatConfig<TRow>["rowStyle"];
  rowHeight?: number;
  detailRows?: boolean;
  detailRowEstimatedHeight?: number;
  /** Rows fetched ahead of/behind the visible rows (default 50). */
  prefetchRows?: number;
  /**
   * Rows rendered above/below the visible rows (default 10, capped at `prefetchRows`). Kept
   * separate from `prefetchRows` so the DOM stays small while the cache reads ahead.
   */
  overscanRows?: number;
  maxRowsPerRequest?: number;
  /**
   * Views without a count (cursor pages, `totalCount: "none"`): a lower bound than
   * `blockCache.maxBlocks`, in rows. The blocks around the visible rows are never dropped for it.
   */
  maxLoadedRows?: number;
  initialRange?: Range;
  initialViewport?: Partial<ViewportState>;
  /**
   * Where the list is after another sort, filter, search, grouping or param, whoever made the change:
   * at its top (default), or where it was. A refresh and the first query keep the place either way.
   */
  scrollOnQueryChange?: "top" | "keep";
  pinnedTop?: readonly TRow[];
  pinnedBottom?: readonly TRow[];
  /**
   * The debounce of input-driven filter changes (`{ debounce: true }`), in ms. Default 150.
   * API calls without that option commit immediately.
   */
  filterDebounceMs?: number;
  scheduler?: Scheduler;
  /** What `FormatContext.now()` returns, in epoch ms, for formats such as "overdue". Default: `Date`. */
  clock?: { now(): number };
  /**
   * Block cache policy overrides (master plan §7.3, D-7), for every view. `retained` adds app-owned INV-8 rows (keep-on-top) to the focused, open,
   * editing rows the grid already keeps from eviction.
   */
  blockCache?: Partial<BlockCachePolicy> & { readonly retained?: (rowId: string) => boolean };
  /**
   * App-shared request scheduler (D-8). Default: a private scheduler with `maxConcurrent` from the
   * block cache policy (4). `destroy` cancels this grid's queued and running requests.
   */
  requestScheduler?: RequestScheduler;
  /**
   * Row selection: `scopedSelection(policy?)`. Without it nothing can be selected (`setSelection`
   * and `selectAllMatching` return an error) and the selection code is not bundled. `useGridApi` passes it by itself.
   */
  selection?: SelectionModel;
  /**
   * Child (tree) rows: `childRows()`, with an adapter that has `getChildren`. Without it a grid has
   * none (`toggleChildren` returns an error) and their code is not bundled.
   */
  childRows?: ChildRowsModel;
  /**
   * Rows that stay on top until the next query or refresh, for items that were just created:
   * `keepOnTop()`. Without it `keepOnTop` returns an error, and the code is not bundled.
   */
  keepOnTop?: KeepOnTopModel;
  /**
   * Live changes that wait until the app shows them: `deferredLive()`. Without it a grid applies
   * live patches at once and the code is not bundled.
   */
  live?: LiveModel;
  /**
   * Views (what a user saves and shares): `viewState({ initial })`. Without it `getViewState` and
   * `getDefaultViewState` give undefined, `applyViewState` returns an error, and their code is not
   * bundled.
   */
  viewState?: ViewStateModel;
  /**
   * Search, filter slots, params and computed columns: `querySurface()`. Without it their setters
   * return an error and their code is not bundled.
   */
  querySurface?: QuerySurfaceModel<TRow>;
  /**
   * Sums over all rows that match the query, one per currency: `totals({ columns, by })`. Without it
   * `setTotals` returns an error and the code is not bundled.
   */
  totals?: TotalsModel;
  /**
   * What becomes of the row in the app's panel: `trackOpenRow()`. `api.events.rowRemoved` fires, and it asks
   * for the open row when a refresh or a query change did not bring it. Without it the grid keeps the row
   * object of the open row, and the code is not bundled.
   */
  openRow?: OpenRowModel;
  /**
   * Exports that the grid reads itself, in blocks: `blockExport()`. Without it `exportData` can write the
   * loaded rows, and needs `Adapter.exportRows` for the others.
   */
  exporter?: ApiExtension;
  /**
   * Copying real values, also of rows that are not loaded: `cellCopy()` of the react package. Without it
   * Ctrl+C copies the text on screen, of loaded rows only.
   */
  copier?: ApiExtension;
  patchQueue?: {
    maxQueueSize?: number;
    maxQueueAge?: number;
    maxStructuralPerTick?: number;
  };
}

/** An option that adds methods to the api, or replaces them, when the grid is created. */
export interface ApiExtension {
  extend<TRow>(api: GridApi<TRow>): void;
}

export interface ExportDataOptions<TRow> {
  format: ExportFormat;
  /**
   * `all-filtered` (default): every row that matches, loaded or not, in the order of the view. `selection`:
   * exactly the rows that an action would get. `loaded`: what the grid has. The first two are made by
   * `Adapter.exportRows`; with the `exporter` option the grid reads the rows itself when it has to.
   */
  scope?: "all-filtered" | "selection" | "loaded";
  /** "raw" (default) emits native values; "formatted" emits display strings. */
  values?: "raw" | "formatted";
  /**
   * `visible` (default): what is shown, in display order. `all`: the hidden ones after them. Or these ids.
   * Checkbox, action and marker columns are never in a file. Needs the `exporter` option: without it a
   * file has every column of the adapter.
   */
  columns?: "visible" | "all" | readonly string[];
  includePinned?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { exported: number; total?: number }) => void;
  csv?: CsvBuilderOptions;
  /** Reserved for non-CSV writers (e.g. an injected workbook builder from @bmesh/export-excel). */
  buildContent?: ExportContentBuilder<TRow>;
}

/** The file of an export; `ExportDataResult` has queued jobs as well. */
export type ExportResult = Extract<ExportDataResult, { kind: "download" }>;

export interface ExportContentInput<TRow> {
  columns: readonly ColumnDef<TRow>[];
  header: readonly string[];
  rows: readonly TRow[];
  rawValues: readonly (readonly unknown[])[];
  /** What the values of each column are; `date` is a day, `datetime` a moment. With the `exporter` option. */
  columnTypes?: readonly OutputType[];
  /** The time zone that each `date` column shows, for a file that has no time zones. As `columnTypes`. */
  timeZones?: readonly (string | undefined)[];
  formattedValues: readonly (readonly string[])[];
}

/** Bytes of a builder may say which cells, `[row, column]` of `rawValues`, are amounts written as text. */
export interface TextAmounts {
  readonly textAmounts: readonly (readonly [row: number, column: number])[];
}

export type ExportContentBuilder<TRow> = (
  input: ExportContentInput<TRow>,
) => Promise<string | Blob | Uint8Array> | string | Blob | Uint8Array;

/** Options of the filter setters (master plan §6.4(b)). */
export interface FilterChangeOptions {
  /**
   * `true` for input-driven changes (a filter editor as the user types): the change waits
   * `filterDebounceMs` and only `getState` sees it meanwhile. Default `false`: commit now. An
   * immediate change, `exportData`, `selectAllMatching` and `getEffectiveFilter` flush it.
   */
  readonly debounce?: boolean;
}

export interface ApplyStateOptions {
  partial?: boolean;
  /**
   * What to do with a clause that this grid cannot have: of an unknown field, not declared by the
   * adapter, or a group by a column that is not `groupable`. `'drop'` (default): the clause is left out,
   * and `events.warning` names it (the console, while nobody listens); the filter of `setFilter` is one
   * clause. `'error'`: a `validation` error, and the grid stays as it is.
   */
  onUnknownRef?: "error" | "drop";
  /** @internal The filter slots of a view, applied in the same step. */
  surface?: SurfaceState<never> | undefined;
}

export interface GridApi<TRow>
  extends
    LifecycleApi<TRow>,
    ChildRowsApi,
    QuerySurfaceApi<TRow>,
    LiveApi,
    TotalsApi,
    Pick<KeepOnTopApi<TRow>, "keepOnTop" | "releaseKeepOnTop" | "getKeepOnTopIds">,
    Partial<Pick<KeepOnTopApi<TRow>, "_awaitRows" | "_countHidden" | "_hasUnplacedRows">> {
  /**
   * Notified synchronously on every snapshot change. `render` is for code that renders the
   * snapshot: a new query's loading state is then announced only when the adapter does not answer
   * in the same task (on the next frame, before it paints), so a fast answer renders once.
   */
  subscribe(listener: () => void, options?: { readonly render?: boolean }): () => void;
  getSnapshot(): GridSnapshot<TRow>;
  getCapabilities(): AdapterCapabilities;

  subscribeCell(rowId: string, columnId: string, listener: () => void): () => void;
  /** With a `field` that value alone is new (a cell patch); without one anything of the row may be. */
  subscribeRow(rowId: string, listener: (field?: string) => void): () => void;
  subscribeViewport(listener: () => void): () => void;
  /**
   * Scroll channel (phase P1 stream c): the live scroll offsets in physical px — what the
   * scroll container should show. It runs ahead of `snapshot.viewport`, which is published with
   * the next row window (≤ 1 frame later). Corrections made by core (anchor restore after a
   * density change or a height-estimate correction, total-shrink clamp, `scrollToRow`, a
   * scaled-domain rebase) also arrive here. The returned object is identity-stable while the
   * offsets are unchanged.
   */
  getScroll(): { readonly top: number; readonly left: number };
  /** Notified when {@link GridApi.getScroll} changes. Returns the unsubscribe function. */
  subscribeScroll(listener: () => void): () => void;
  getCellValue(rowId: string, columnId: string): unknown;
  getRow(rowId: string): TRow | undefined;
  getRowId(row: TRow): string;
  getRenderRow(rowId: string): RenderRow<TRow> | undefined;
  getFormattedCellValue(rowId: string, columnId: string): string;
  getLoadedRows(): readonly TRow[];
  getLoadedRowIds(): readonly string[];
  exportData(opts: ExportDataOptions<TRow>): Promise<AdapterResult<ExportDataResult>>;
  /**
   * Copies the cell range, or the focused cell, to the clipboard: what Ctrl/Cmd+C does. Without the
   * `copier` option the outcome is `failed`, with the reason in `error`.
   */
  copyCells: {
    (options?: CopyCellsOptions): Promise<CopyCellsResult>;
    /** @internal No copier: Ctrl/Cmd+C copies the text on screen. */
    readonly _isOff?: true;
  };
  /**
   * @internal Of the `copier` option. Asked in each frame of a drag of a cell range, with the pointer event
   * that began it and the last one: scrolls when the pointer is near an edge.
   */
  _dragAt?(
    began: unknown,
    last: unknown,
  ): /** The element there; `isScrolling`: ask again in the next frame. */
    { readonly target: unknown; readonly isScrolling?: true } | undefined;
  /** @internal The user began or ended a drag of the cell range: meanwhile no change of the rows ends it. */
  _dragRange?(isDragged: boolean): void;
  getLastChange(rowId: string, columnId: string): LastChange | undefined;

  /**
   * Fetch and lifecycle diagnostics (§7.4): every adapter request carries a `FetchReason` and emits
   * `queued`/`start`/`end`. Always on; dev warnings via `subscribeWarnings` in dev builds only.
   */
  readonly diagnostics: DiagnosticsApi;

  events: {
    rowClick: Observable<RowClickEvent>;
    rowFocus: Observable<RowFocusEvent<TRow>>;
    scroll: Observable<GridScrollEvent>;
    selectionChange: Observable<SelectionChangeEvent<TRow>>;
    selectionNarrowed: Observable<SelectionNarrowedEvent>;
    selectionPruned: Observable<SelectionPrunedEvent>;
    rangeSelect: Observable<RangeSelectEvent>;
    cellRangesChange: Observable<CellRangesChangeEvent>;
    sortChange: Observable<SortChangeEvent<TRow>>;
    groupByChange: Observable<GroupByChangeEvent<TRow>>;
    aggregationsChange: Observable<AggregationsChangeEvent<TRow>>;
    groupExpansionChange: Observable<GroupExpansionChangeEvent>;
    detailExpansionChange: Observable<DetailExpansionChangeEvent>;
    /** Committed column changes only (a resize drag commits on release); never fetches. */
    columnsChange: Observable<ColumnsChangeEvent>;
    liveBackpressure: Observable<LiveBackpressureEvent>;
    diagnostic: Observable<GridDiagnosticEvent>;
    warning: Observable<GridWarningEvent>;
    cellContextMenu: Observable<CellContextMenuEvent>;
    rowContextMenu: Observable<RowContextMenuEvent>;
    /** A context menu opened on a group row (pointer or keyboard); `rowId` is the group id. */
    groupContextMenu: Observable<RowContextMenuEvent>;
    headerContextMenu: Observable<HeaderContextMenuEvent>;
    /**
     * After each `applyViewState` and `resetViewState` that was not refused: what the grid took, what it
     * dropped and what it ignored. Fires with the `viewState` option only.
     */
    viewApplied: Observable<AppliedView>;
    /**
     * Rows that are gone: deleted by a live patch (all of one flush at once, when it is applied). For the
     * open row also when it is no longer in the query, or on the server, after `refresh()`,
     * `invalidate()`, `applyPending()` or a query change. Fires with the `openRow` option only.
     */
    rowRemoved: Observable<RowRemovedEvent>;
  };

  /** Commits immediately; `{ debounce: true }` (filter editors) waits `filterDebounceMs`. */
  setFilter(filter?: FilterExpr<TRow>, options?: FilterChangeOptions): AdapterResult<void>;
  /** Commits immediately; `{ debounce: true }` (filter editors) waits `filterDebounceMs`. */
  setColumnFilter(
    columnId: string,
    model: ColumnFilterModel | null,
    options?: FilterChangeOptions,
  ): AdapterResult<void>;
  /** Commits immediately; `{ debounce: true }` waits `filterDebounceMs`. */
  clearAllColumnFilters(options?: FilterChangeOptions): AdapterResult<void>;
  getEffectiveFilterOperators(columnId: string): readonly ColumnFilterModel["op"][];
  getEffectiveFilter(): FilterExpr<TRow> | undefined;
  setSort(sort?: readonly SortClause<TRow>[]): AdapterResult<void>;
  setGroupBy(groupBy?: readonly GroupClause<TRow>[]): AdapterResult<void>;
  setAggregations(aggregations?: readonly AggregationClause<TRow>[]): AdapterResult<void>;
  toggleGroup(groupId: string): AdapterResult<void>;
  /** Expands exactly these groups and collapses every other one (ends expand-all). */
  setGroupExpansion(expanded: readonly string[]): AdapterResult<void>;
  /**
   * Expands every group, or every group of one 0-based level, in constant time: only groups in the
   * window load their children. Groups closed afterwards stay closed. Changing `groupBy` ends it.
   */
  expandAllGroups(level?: number): AdapterResult<void>;
  /** Collapses every group, or every group of one 0-based level, in constant time. */
  collapseAllGroups(level?: number): AdapterResult<void>;
  toggleDetail(rowId: string): AdapterResult<void>;
  setDetailExpansion(expanded: readonly string[]): AdapterResult<void>;
  setRenderRowHeight(rowId: string, height: number): AdapterResult<void>;

  setMessages(messages: BMeshMessages): AdapterResult<void>;
  setLocale(locale: string): AdapterResult<void>;

  setColumnOverlays(overlays: readonly ColumnOverlay<TRow>[]): AdapterResult<void>;
  setColumnOrder(order: readonly string[]): AdapterResult<void>;
  /** `"auto"` fits the column to its header and first rows, once; it needs the `viewState` option. */
  setColumnWidth(columnId: string, width: ColumnWidth): AdapterResult<void>;
  setColumnVisibility(columnId: string, visible: boolean): AdapterResult<void>;
  setColumnPinning(columnId: string, pin: "start" | "end" | null): AdapterResult<void>;
  /**
   * Replaces the given column facets in one update; absent facets are kept. Never fetches. Emits
   * `columnsChange` with `origin` (default `"api"`), and nothing when no value changed.
   */
  applyColumnState(
    patch: Partial<GridState<TRow>["columns"]>,
    opts?: { readonly origin?: ColumnsChangeOrigin },
  ): AdapterResult<void>;

  applyState(
    state: PersistedGridState<TRow>,
    opts?: { onUnknownRef?: "error" | "drop" },
  ): AdapterResult<void>;
  applyState(
    patch: ClearableGridStatePatch<TRow>,
    opts: ApplyStateOptions & { partial: true },
  ): AdapterResult<void>;
  getState(): GridState<TRow>;
  getDefaultState(): GridState<TRow>;
  /**
   * View state (ADR-0023): the saved-view subset of `GridState` (column layout, sort, groupBy,
   * column filters). Referentially stable until a view facet changes, so it is safe as a
   * `useSyncExternalStore` snapshot. Undefined without the `viewState` option.
   */
  getViewState(): ViewState | undefined;
  /** The view state of a freshly configured grid, derived from the current columns. */
  getDefaultViewState(): ViewState | undefined;
  /**
   * Applies a view as one step: at most one request (none for column-only changes) and one
   * publication; nothing at all when the view equals the current one, and nothing when it is refused.
   * What this grid cannot have is collected across every facet first: `'report'` (default) drops and
   * returns it, `'error'` refuses the view. Tell the user about a dropped ref with `widensResult`: they
   * see more rows than the view promised. Session state is never touched.
   */
  applyViewState(
    state: ViewState | unknown,
    options?: ApplyViewStateOptions,
  ): AdapterResult<AppliedView>;
  /** `applyViewState(getDefaultViewState())`. */
  resetViewState(): AdapterResult<AppliedView>;
  /** Fires once per effective view change; never on scroll, selection, focus or data. */
  subscribeViewState(listener: ViewStateListener): () => void;
  /** @internal Columns the grid was constructed with, for sensitive-filter detection by useUrlState. */
  getNormalizedColumns(): readonly NormalizedColumn<TRow>[];
  /** The row selection (master plan §7.1). Read it with `Sel.*`, or with the methods below. */
  getSelection(): Selection<TRow>;
  /**
   * Selected rows with precision (INV-7): `exact` only when every count behind it is known and
   * current; say "About N" for `approximate` and omit the number for `unknown`.
   */
  getSelectionCount(): SelectionCount;
  /** Effective state of a row, resident or not. */
  isRowSelected(rowId: string): boolean;
  /**
   * The rows of the ticked ids, kept fresh by fetches and patches and never evicted (INV-8).
   * `missingIds`: ticked ids whose row was never loaded (`materialiseSelection` loads them). A
   * select-all or a ticked group is not listed here.
   */
  getSelectedRows(): { readonly rows: readonly TRow[]; readonly missingIds: readonly string[] };
  /**
   * Replaces the selection. A select-all or group rules must be described under the active filter
   * (and groupBy); ids without a recorded group get the one the grid knows.
   */
  setSelection(selection: Selection<TRow>): AdapterResult<void>;
  /**
   * Selects every row that matches the active query, loaded or not, in constant time. Commits a
   * pending debounced filter first. Requires `capabilities.selectAllAcrossPages`.
   */
  selectAllMatching: {
    (): AdapterResult<void>;
    /** @internal No `selection`: nothing can be selected, so a shell keeps no room for it. */
    readonly _isOff?: true;
  };
  /** Merges into the current policy; applies from the next query change or gesture. */
  setSelectionPolicy(policy: Partial<SelectionPolicy>): AdapterResult<void>;
  getSelectionPolicy(): SelectionPolicy;
  /** Selects these rows, resident or not. Changes no other row and sends no request. */
  selectRows(ids: readonly string[], options?: SelectRowsOptions): AdapterResult<void>;
  deselectRows(ids: readonly string[]): AdapterResult<void>;
  clearSelection(): AdapterResult<void>;

  // Lifecycle (`start`, `stop`, `destroy`, `setAdapter`, `status`) comes from `LifecycleApi`.
  /**
   * Refreshes the data (D-27). Adapter-bound: returns `err({ kind: "lifecycle" })` unless the grid
   * is `running`.
   *
   * - `mode: "revalidate"` (default): stale-while-revalidate. Rows stay on screen, every cached
   *   block is marked stale, the window is refetched first (reason `refresh`/`revalidate`) and
   *   off-window blocks are refetched only when scrolled back into view (`stale-revalidate`).
   *   Expansion, focus, open row and scroll position are kept.
   * - `mode: "reset"`: the cache is cleared and the grid scrolls to the top.
   * - `selection: "clear"` also clears the selection (default `"keep"`).
   * - Live changes that wait (`live` option) are dropped: the refresh reads them. `live.stale` ends.
   */
  refresh(opts?: RefreshOptions): AdapterResult<void>;
  /**
   * INV-15: re-requests every errored block of the visible window (reason `retry`). Blocks are
   * never retried automatically (D-P3-4); this is the inline "Try again" of an errored block and
   * of the grid-level error state. Adapter-bound like `refresh`.
   */
  retry(): AdapterResult<void>;
  /** Adapter-bound: returns `err({ kind: "lifecycle" })` unless the grid is `running`. */
  invalidate(reason?: string): AdapterResult<void>;

  setViewport(viewport: Partial<ViewportState>): AdapterResult<void>;

  scrollToRow(rowId: string, opts?: ScrollToRowOptions): AdapterResult<void>;
  /**
   * Makes a cell the focused one and asks the renderer to move the DOM focus there.
   * `hasFocus` (internal): the renderer has moved it already, so nothing is asked.
   */
  focusCell(rowId: string, columnId?: string, hasFocus?: boolean): AdapterResult<void>;
  /** Replaces the cell ranges (independent of the row selection). */
  setCellRanges(ranges: readonly RangeSelection[]): AdapterResult<void>;
  /**
   * Adds the class to these rows. `ttlMs` needs the `live` option: without it the rows keep the class,
   * and the result is an error.
   */
  highlight(
    rowIds: readonly string[],
    className: string,
    options?: HighlightOptions,
  ): AdapterResult<void>;
  clearHighlight(className?: string): void;

  /** @internal */ _notifyRowClick(rowId: string, modifiers: KeyModifiers): void;
  /** @internal */ _notifyRowFocus(rowId: string, source: "keyboard" | "mouse" | "api"): void;
  /** @internal */ _notifyContextMenu(
    event:
      | { target: "cell"; rowId: string; columnId: string; anchor: ContextMenuAnchor }
      | { target: "row"; rowId: string; anchor: ContextMenuAnchor }
      | { target: "group"; rowId: string; anchor: ContextMenuAnchor }
      | { target: "header"; columnId: string; anchor: ContextMenuAnchor },
  ): boolean;
  /**
   * @internal Items are being created above the rows: they count in `aria-rowindex`, and these columns show
   * although the view hides them (no `columnsChange`, not in the view state). The rows stay as they are.
   * The same object again: the rows are projected now, and not in the next frame, for the room that
   * `setViewport` told. Only for a window whose rows are here: one that loads would show without them.
   */
  _setDrafts(drafts: DraftsState | undefined): void;
  /** @internal Display rows of the grouped index space; -1 while any size is unknown (INV-18). */
  _groupedRowCount(): number;
  /** @internal The display index space of the current view: groups, rows, detail rows, unloaded slots. */
  _displayRows(): DisplayRows<TRow>;
  /** @internal The id of the group a loaded group or row sits in. */
  _parentGroupId(rowId: string): string | undefined;
  /** @internal What `FormatContext.now()` returns. */ _now(): number;
  /**
   * @internal Takes over the pinned rows and the row formats of new options. No read. It publishes, and
   * what `setLocale` and `setMessages` wrote is heard with it; with `isQuiet` only the rows hear of it.
   */
  _setShown(
    next: Pick<
      CreateGridOptions<TRow>,
      "pinnedTop" | "pinnedBottom" | "rowClassName" | "rowClassRules" | "rowStyle"
    >,
    isQuiet: boolean,
  ): void;
  /** @internal What a sort by this column names; undefined when the adapter cannot sort by it. */
  _sortField(columnId: string): Field<TRow> | undefined;
  /** @internal With the `totals` option: the subtotal of a column it sums, as text. */
  _totalText?(columnId: string, value: AggregateValue): string | undefined;
  /** @internal */ _emitWarning(event: GridWarningEvent): void;
  /** @internal */ _ackScrollRequest(id: number): void;
  /** @internal */ _ackFocusRequest(id: number): void;
}

/** @internal See `GridApi._displayRows`. Indices are absolute, not relative to the mounted window. */
export interface DisplayRows<TRow> {
  size(): number;
  /** Undefined for a row that is not loaded, or inside a collapsed group. */
  indexOf(rowId: string): number | undefined;
  /** Undefined past the end, and for a flat row that is not loaded. */
  rowAt(displayIndex: number): RenderRow<TRow> | undefined;
}

/** Options of `GridApi.refresh` (D-27). */
export interface RefreshOptions {
  readonly mode?: "revalidate" | "reset";
  readonly selection?: "keep" | "clear";
}

export type { GridSnapshot, ScrollToRowOptions } from "./grid-snapshot";
export type { GridQueryState, LastGoodSnapshot } from "./grid-state-machine";
export type {
  DataRenderRow,
  DetailRenderRow,
  GroupRenderRow,
  RenderRow,
  RenderRowHeightGetter,
  RenderRowMetrics,
} from "./render-row";
export type { ViewportState } from "./viewport";
export type { ColumnLayoutState } from "./column-layout";
