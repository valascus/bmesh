/**
 * P1 module seams (phase P1 §3). Types only: the contract the P1 streams code against.
 *
 * P1.0 implements each interface as a local facade inside `create-grid.ts`; each stream then
 * replaces its facade with a `createX(deps)` module. The names are the contract.
 */
import type { Adapter, GetRowsResponse, GetRowsResult } from "../../adapter/adapter";
import type { AdapterCapabilities } from "../../adapter/capabilities";
import type { AdapterResult } from "../../adapter/errors";
import type {
  AggregationClause,
  FilterExpr,
  GroupClause,
  Query,
  Range,
  SortClause,
} from "../../adapter/query";
import type {
  DiagnosticsController,
  TrackedRequest,
  TrackedRequestInit,
} from "../../diagnostics/diagnostics";
import type { FetchReason, QueryFacet } from "../../diagnostics/fetch-reason";
import type { Block, BlockState } from "../../fetch/block-cache";
import type { ColumnFiltersState } from "../../filtering/column-filter-model";
import type { ColumnDef } from "../../columns/column-def";
import type { SurfaceState } from "../../query/query-surface-model";
import type { ExpansionDefault } from "../../group-tree/group-tree";
import type { GroupScopePart } from "../../grouping/group-rows";
import type { DeferredLive } from "../../live/live-model";
import type { QueryNames } from "../../live/names-field";
import type { LivePatch, LastChange, Patch } from "../../live/patch";
import type { AuxRequest } from "../../selection/selection-host";
import type { NormalizedColumn } from "../column-overlay";
import type { ColumnsChangeOrigin } from "../events";
import type { InternalGridApi } from "../internal-grid-api";
import type { GridSnapshot } from "../grid-snapshot";
import type { GridState } from "../grid-state";
import type { StateEvent } from "../grid-state-machine";
import type { RenderRow } from "../render-row";
import type { Scheduler } from "../scheduler";
import type { SubscriptionsStore } from "../subscriptions";
import type { GridEventChannels } from "./events";

export type { GridEventChannels } from "./events";
export type { TrackedRequest, TrackedRequestInit } from "../../diagnostics/diagnostics";

// ─── Shared ────────────────────────────────────────────────────────────────────

export type Cancel = () => void;

/** Frames and timers owned by one module; `cancelAll` runs on stop / destroy / adapter swap. */
export interface TaskScope {
  frame(fn: () => void): Cancel;
  after(ms: number, fn: () => void): Cancel;
  /** Runs `fn` at the end of the current task, before the browser can paint. */
  microtask(fn: () => void): Cancel;
  cancelAll(): void;
}

/**
 * Why a data reset happens. `query`: the view query key changed. `invalidate`: an adapter or
 * live invalidation of the current key. `refresh`: `refresh()`. `adapter-swap`: `setAdapter`.
 */
export type ResetKind = "query" | "invalidate" | "refresh" | "adapter-swap";

export interface Resettable {
  reset(kind: ResetKind): void;
}
/** Has more to drop at the end than `reset` and `halt` do. */
export interface Disposable extends Resettable {
  dispose(): void;
}

export interface AutoWidths {
  /** Undefined while there is nothing to measure. */
  width(columnId: string): number | undefined;
  /** Another value once a width that was given, or not given, is another one now. */
  epoch(): unknown;
}

export interface GridContext<TRow> {
  /** Never capture the result: P0's `setAdapter` swaps it in place. */
  adapter(): Adapter<TRow>;
  capabilities(): AdapterCapabilities;
  /**
   * The adapter's columns, with the computed columns of the query surface. `loaded`: only those that
   * the rows of the committed query have a value for.
   */
  schema(loaded?: boolean): readonly ColumnDef<TRow>[];
  readonly getRowId: (row: TRow) => string;
  readonly scheduler: Scheduler;
  readonly diagnostics: DiagnosticsController;
  readonly events: GridEventChannels<TRow>;
  /** `started && !destroyed`. */
  isLive(): boolean;
  /**
   * Why a patch may change the rows of the committed query, their order or its groups; `counts`: how
   * many match, or are in a group. Undefined when it does not (`live/names-field.ts`).
   */
  named(patch: LivePatch<TRow>, counts?: boolean): string | undefined;
  /** The deferred live mode, with the `live` option. */
  deferred?: DeferredLive<TRow> | undefined;
  /** No refresh is being answered: with the `openRow` option. */
  settled?: (() => void) | undefined;
  /** The measured widths of `"auto"` columns, with the `viewState` option. */
  autoWidth?: AutoWidths | undefined;
}

export interface ApiFragment<TRow, K extends keyof InternalGridApi<TRow>> {
  readonly api: Pick<InternalGridApi<TRow>, K>;
}

// ─── Store ─────────────────────────────────────────────────────────────────────

export interface GridStore<TRow> extends Omit<SubscriptionsStore<GridSnapshot<TRow>>, "destroy"> {
  /** Listeners that render: like `subscribe`, but they skip a state published by `updateOwed`. */
  subscribeRender(listener: () => void): () => void;
  /**
   * An `update` that render listeners are owed: they hear about it with the next `update`, or at
   * `flushOwed()`. `subscribe` listeners are notified synchronously as always. For a state that the
   * next publication of the same task is expected to replace (the loading state of a new query).
   */
  updateOwed(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  flushOwed(): void;
  /** Runs `run`; however often it updates the store, listeners hear about it once, at its end. */
  batch<T>(run: () => T): T;
  readonly queryState: {
    dispatch(e: StateEvent<TRow>): void;
  };
  nextIntentId(): number;
  destroy(): void;
}

// ─── Query ─────────────────────────────────────────────────────────────────────

/** The committed view query (a `Query` without its range). */
export type ViewQuery<TRow> = Omit<Query<TRow>, "range">;

/** Input of a view-query change: what it names is replaced, by `undefined` too. */
export interface SetViewQueryInput<TRow> {
  programmaticFilter?: FilterExpr<TRow> | undefined;
  columnFilters?: ColumnFiltersState | undefined;
  sort?: readonly SortClause<TRow>[] | undefined;
  groupBy?: readonly GroupClause<TRow>[] | undefined;
  aggregations?: readonly AggregationClause<TRow>[] | undefined;
  /** The filter slots, search and params (`query/query-surface.ts`). */
  surface?: SurfaceState<TRow>;
}

export type CanonicalQueryKey = <TRow>(
  q: ViewQuery<TRow>,
  o?: { for?: "rows" | "groups" | "totals" },
) => AdapterResult<string>;

export interface QueryCommit {
  prevKey: string;
  nextKey: string;
  facets: readonly QueryFacet[];
  filterChanged: boolean;
}

export interface QueryController<TRow> {
  committed(): ViewQuery<TRow>;
  desired(): ViewQuery<TRow>;
  rowKey(): string;
  isGrouped(): boolean;
  /** The fields that the committed query names; worked out once. */
  names(): QueryNames;
  toQuery(range: Range): Query<TRow>;
  /** The query is the one on screen; true for none. */
  shows(of: ViewQuery<TRow> | undefined): boolean;
  programmaticFilter(): FilterExpr<TRow> | undefined;
  columnFilters(): ColumnFiltersState | undefined;
  change(input: SetViewQueryInput<TRow>, o: { debounceMs: number }): AdapterResult<void>;
  flush(): void;
}

// ─── Fetch ─────────────────────────────────────────────────────────────────────

/** The loaded rows of the committed flat view: what the projection and live patches read. */
export interface BlockCacheView<TRow> {
  /** The blocks that hold rows, in row order. */
  blocks(): readonly Block<TRow>[];
  /** State of the block that holds the server offset `offset`. */
  stateAt(offset: number): BlockState;
  /** Every copy of a row, O(1); the one that landed last comes last. */
  locate(rowId: string): readonly { readonly block: Block<TRow>; readonly index: number }[];
  /** The row itself, from the copy that landed last. */
  row(rowId: string): TRow | undefined;
  /** In place; bumps the version of each block that holds the row. */
  writeRow(rowId: string, row: TRow): boolean;
}

export interface RequestOptions<TRow> {
  /** Calls `adapter.getGroupChildren` for this path instead of `getRows`. */
  readonly groupPath?: readonly GroupScopePart<TRow>[] | undefined;
  /** The request left the queue and reached the adapter. */
  readonly onStart?: (() => void) | undefined;
  /** Block views: a page that stops inside a block is completed (see `fetch/short-page.ts`). */
  readonly blockSize?: number | undefined;
  /** The number of items the range is part of, for an answer that does not say it. */
  readonly expectedCount?: number | undefined;
  /** The fields of the group levels from this list on; none for a list of rows. */
  readonly fields?: readonly string[] | undefined;
  /** Asks the adapter for something else than rows or groups (the children of a row). */
  readonly send?: ((signal: AbortSignal) => Promise<GetRowsResult<TRow>>) | undefined;
}

export type StructuralPatch<TRow> = Extract<
  Patch<TRow>,
  { kind: "row-insert" | "row-delete" | "row-move" }
>;

export interface PatchedRow<TRow> {
  /** The patched row, when it is loaded. */
  readonly row: TRow | undefined;
  /** An answer that is on its way may bring the row. */
  readonly awaited: boolean;
}

export interface FetchScheduler<TRow> extends Resettable {
  readonly cache: BlockCacheView<TRow>;
  /**
   * P1.0 addition: records why the next plan runs without scheduling it (a debounced query
   * change notes its reason at commit and demands the fetch when the debounce fires).
   */
  noteReason(reason: FetchReason): void;
  /** `scrolled`: only the scroll position changed, so a window that is here needs no new plan. */
  demand(reason?: FetchReason, scrolled?: boolean): void;
  initial(): void;
  /**
   * Sends any request of the grid (rows, groups, the children of a row) through the shared
   * scheduler, with its reason and diagnostics. The caller ends it when it has settled.
   */
  track<T>(
    init: TrackedRequestInit,
    send: (signal: AbortSignal) => Promise<AdapterResult<T>>,
    signal: AbortSignal,
    complete?: (answer: AdapterResult<T>) => AdapterResult<T> | Promise<AdapterResult<T>>,
  ): { request: TrackedRequest; result: Promise<AdapterResult<T>> };
  request(
    init: TrackedRequestInit,
    q: Query<TRow>,
    signal: AbortSignal,
    opts?: RequestOptions<TRow>,
  ): { request: TrackedRequest; result: Promise<GetRowsResult<TRow>> };
  /** One tracked request outside the row and group windows (counts, materialise, paths, ...). */
  readonly aux: AuxRequest;
  /** Rows of the flat view: `known` once the end is known or estimated, `reached` so far. */
  totals(): { readonly known: number | undefined; readonly reached: number };
  /** False until the flat view has its first answer. */
  hasData(): boolean;
  /** The query that the adapter was asked for last. */
  askedFor(): Query<TRow> | undefined;
  /**
   * A value patch, of a grouped view too. Requests on their way may bring the row as it was before, so
   * their answers get the patch too (D-P3-23).
   */
  patchRow(
    source: Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" }>,
    patch: (row: TRow) => TRow,
  ): PatchedRow<TRow>;
  /** A `group-update`: a list of groups that was read before it is not right about its group (ADR-0003). */
  patchGroup(patch: Extract<LivePatch<TRow>, { kind: "group-update" }>): void;
  /** A live insert, delete or move on a flat view; the ranges it left out of date. */
  applyStructural(patch: StructuralPatch<TRow>): {
    readonly invalidatedRangeKeys: readonly string[];
  };
  /** Rows moved and nothing says where in the cached flat views: they are read again when shown. */
  outdateViews(): void;
}

// ─── Projection ────────────────────────────────────────────────────────────────

export interface Projection<TRow> extends Pick<Resettable, "reset"> {
  indexOf(rowId: string): number | undefined;
  row(id: string): TRow | undefined;
  renderRow(id: string): RenderRow<TRow> | undefined;
  setAdapterPinned(r: GetRowsResponse<TRow>): void;
}

// ─── Virtualizer ───────────────────────────────────────────────────────────────

// Owned by stream (c): `virtualizer/virtualizer.ts` (public API).
export type {
  Anchor,
  HeightModel,
  Virtualizer,
  VirtualWindow,
} from "../../virtualizer/virtualizer";

// ─── Columns ───────────────────────────────────────────────────────────────────

export interface ColumnValues<TRow> extends ApiFragment<
  TRow,
  | "getCellValue"
  | "getFormattedCellValue"
  | "setColumnOverlays"
  | "setColumnOrder"
  | "setColumnWidth"
  | "setColumnVisibility"
  | "setColumnPinning"
  | "applyColumnState"
  | "getNormalizedColumns"
  | "_sortField"
  | "_setDrafts"
  | "setLocale"
  | "setMessages"
> {
  columns(): readonly NormalizedColumn<TRow>[];
  byId(id: string): NormalizedColumn<TRow> | undefined;
  columnsState(): GridState<TRow>["columns"];
  setColumnsState(s: GridState<TRow>["columns"]): AdapterResult<void>;
  /** Emits `columnsChange` for every facet that differs from `previous`. */
  emitChange(previous: GridState<TRow>["columns"], origin: ColumnsChangeOrigin): void;
}

// ─── Live ──────────────────────────────────────────────────────────────────────

export interface LiveController<TRow> extends Disposable {
  attach(): void;
  detach(): void;
  lastChange(rowId: string, col: string): LastChange | undefined;
  flushNow(): void;
  /** Applies patches that waited, as one flush. */
  apply(patches: readonly LivePatch<TRow>[]): void;
  /** Writes a new value in every copy of its row, and asks for nothing. */
  applyValue(patch: Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" }>): void;
  /** Tells the rows kept outside the cache (selected ids, the open row) of a patch. */
  notePatch(patch: LivePatch<TRow>): void;
  /** The row is gone from the list: from the selection and the detail rows too. */
  forgetRow(rowId: string): void;
  /** Applies what is queued: its positions belong to the view that has just been replaced. */
  queryChanged(): void;
}

// ─── Selection ─────────────────────────────────────────────────────────────────

export type SelectionApiKeys =
  | "getSelection"
  | "getSelectionCount"
  | "getSelectedRows"
  | "isRowSelected"
  | "setSelection"
  | "selectAllMatching"
  | "setSelectionPolicy"
  | "getSelectionPolicy"
  | "selectRows"
  | "deselectRows"
  | "clearSelection";

export interface SelectionStore<TRow> extends ApiFragment<TRow, SelectionApiKeys> {
  onQueryCommitted(c: QueryCommit): void;
}

// ─── Group tree ────────────────────────────────────────────────────────────────

/** The expansion as public group ids; replaced, never mutated. */
export interface GroupExpansion {
  /** Groups expanded at levels that are collapsed by default, in the order they were opened. */
  readonly expandedGroups: readonly string[];
  /** Per-level defaults; present only while a level is expanded by default (expand-all). */
  readonly expansionDefaults?: readonly ExpansionDefault[];
  /** Groups the user closed at levels that are expanded by default. */
  readonly collapsedGroups?: readonly string[];
}

/** The grouped index space as render rows: what the projection reads while a query is grouped. */
export interface GroupedRows<TRow> {
  /** Display rows, unloaded slots included. */
  size(): number;
  /** False until the first top-level response (nothing to display yet). */
  hasRoot(): boolean;
  rowAt(displayIndex: number): RenderRow<TRow> | undefined;
  indexOf(rowId: string): number | undefined;
  /** Where the loaded rows on display are, in order; `isReady`: the block is up to date. */
  places(): readonly { readonly index: number; readonly isReady: boolean }[];
  /** Every loaded render row on display, in display order. */
  loaded(): readonly RenderRow<TRow>[];
  row(rowId: string): TRow | undefined;
  /** Changes the row in every loaded group list; `undefined` when it is in none. */
  patchRow(rowId: string, patch: (row: TRow) => TRow): TRow | undefined;
  renderRow(rowId: string): RenderRow<TRow> | undefined;
  /** Expanded detail rows: each takes one extra display row inside its parent's slot. */
  setDetails(rowIds: readonly string[]): void;
}

export interface GroupTree<TRow>
  extends
    Disposable,
    ApiFragment<
      TRow,
      | "toggleGroup"
      | "setGroupExpansion"
      | "expandAllGroups"
      | "collapseAllGroups"
      | "_groupedRowCount"
      | "_parentGroupId"
    > {
  expansion(): GroupExpansion;
  /** Silent replace (applyState emits after its other events); returns the previous expansion. */
  assign(next: GroupExpansion): GroupExpansion;
  /** Publishes and loads after a silent `assign` that did not change the query. */
  changed(): void;
  emitIfChanged(previous: GroupExpansion, source: "api" | "state"): boolean;
  /** Emits the expansion change that the last committed groupBy change caused, if any. */
  onGroupByChanged(): void;
  /** Marks every block stale and keeps its rows on screen (D-27). */
  revalidate(): void;
}
