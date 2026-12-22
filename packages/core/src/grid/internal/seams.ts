/**
 * P1 module seams (phase v2-01 §3). Types only: the contract the P1 streams code against.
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
import type { ColumnDef } from "../../columns/column-def";
import type {
  DiagnosticsController,
  TrackedRequest,
  TrackedRequestInit,
} from "../../diagnostics/diagnostics";
import type { FetchReason, QueryFacet } from "../../diagnostics/fetch-reason";
import type { ColumnFiltersState } from "../../filtering/column-filter-model";
import type { ExpansionDefault } from "../../group-tree/group-tree";
import type { GroupScopePart } from "../../grouping/group-rows";
import type { LastChange, Patch } from "../../live/patch";
import type { Selection } from "../../selection/sel";
import type { AuxRequest } from "../../selection/selection-host";
import type { ColumnLayoutState } from "../column-layout";
import type { NormalizedColumn } from "../column-overlay";
import type { SelectionChangeEvent } from "../events";
import type { GridApi } from "../grid-api";
import type { GridSnapshot } from "../grid-snapshot";
import type { GridState } from "../grid-state";
import type { GridQueryState, StateEvent } from "../grid-state-machine";
import type { PlannerMode } from "../range-planner";
import type { RenderRow } from "../render-row";
import type { RowCacheEntry } from "../row-cache";
import type { Scheduler } from "../scheduler";
import type { SubscriptionsStore } from "../subscriptions";
import type { GridEventChannels } from "./events";
import type { VirtualWindow } from "../../virtualizer/virtualizer";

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
 * live invalidation of the current key. `refresh`: `refetch()`. `adapter-swap`: `setAdapter`.
 */
export type ResetKind = "query" | "invalidate" | "refresh" | "adapter-swap";

export interface Resettable {
  reset(kind: ResetKind): void;
  dispose(): void;
}

export interface GridContext<TRow> {
  /** Never capture the result: P0's `setAdapter` swaps it in place. */
  adapter(): Adapter<TRow>;
  capabilities(): AdapterCapabilities;
  readonly getRowId: (row: TRow) => string;
  readonly scheduler: Scheduler;
  readonly diagnostics: DiagnosticsController;
  readonly events: GridEventChannels<TRow>;
  /** `started && !destroyed`. */
  isLive(): boolean;
}

export interface ApiFragment<TRow, K extends keyof GridApi<TRow>> {
  readonly api: Pick<GridApi<TRow>, K>;
}

/** A value with a monotonically increasing version and change listeners. */
export interface VersionedChannel<T> {
  get(): T;
  version(): number;
  subscribe(listener: () => void): () => void;
}

// ─── Store ─────────────────────────────────────────────────────────────────────

/**
 * The window's structure (P2 `StructureView`). Identity is reused while the window ids, the
 * non-data render rows, the offsets and the column layout are unchanged: a replaced DATA row
 * object (a live patch) is a content change, read through the row/cell channels.
 */
export interface StructureView<TRow> {
  readonly version: number;
  readonly windowRowIds: readonly string[];
  readonly rows: readonly RenderRow<TRow>[];
  readonly firstIndex: number;
  readonly startOffset: number;
  readonly scrollHeight: number;
  readonly columnLayout: ColumnLayoutState<TRow>;
  readonly columnLayoutVersion: number;
}

export interface GridStore<TRow> extends Omit<SubscriptionsStore<GridSnapshot<TRow>>, "destroy"> {
  /** Runs `fn`; grid listeners are notified at most once, at the end of the outermost batch. */
  batch<T>(fn: () => T): T;
  /** Listeners that render: like `subscribe`, but they skip a state published by `updateOwed`. */
  subscribeRender(listener: () => void): () => void;
  /**
   * An `update` that render listeners are owed: they hear about it with the next `update`, or at
   * `flushOwed()`. `subscribe` listeners are notified synchronously as always. For a state that the
   * next publication of the same task is expected to replace (the loading state of a new query).
   */
  updateOwed(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  flushOwed(): void;
  readonly structure: VersionedChannel<StructureView<TRow>>;
  readonly chrome: VersionedChannel<{
    status: GridQueryState<TRow>["kind"];
    totalCount?: number;
    selectionCount?: number;
  }>;
  subscribeGroup(pathKey: string, l: () => void): () => void;
  notifyGroup(pathKey: string): void;
  readonly queryState: {
    start(key: string): void;
    invalidate(): void;
    dispatch(e: StateEvent<TRow>): void;
  };
  nextIntentId(): number;
  destroy(): void;
}

// ─── Query ─────────────────────────────────────────────────────────────────────

/** The committed view query (a `Query` without its range). */
export type ViewQuery<TRow> = Omit<Query<TRow>, "range">;

/** Input of a view-query change (today's `setViewQuery`). `hasX` marks a present facet. */
export interface SetViewQueryInput<TRow> {
  programmaticFilter?: FilterExpr<TRow> | undefined;
  columnFilters?: ColumnFiltersState | undefined;
  sort?: readonly SortClause<TRow>[] | undefined;
  groupBy?: readonly GroupClause<TRow>[] | undefined;
  aggregations?: readonly AggregationClause<TRow>[] | undefined;
  hasProgrammaticFilter?: boolean;
  hasColumnFilters?: boolean;
  hasSort?: boolean;
  hasGroupBy?: boolean;
  hasAggregations?: boolean;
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

export interface QueryController<TRow> extends Resettable {
  committed(): ViewQuery<TRow>;
  desired(): ViewQuery<TRow>;
  rowKey(): string;
  isGrouped(): boolean;
  toQuery(range: Range): Query<TRow>;
  programmaticFilter(): FilterExpr<TRow> | undefined;
  columnFilters(): ColumnFiltersState | undefined;
  change(input: SetViewQueryInput<TRow>, o: { debounceMs: number }): AdapterResult<void>;
  flush(): void;
}

// ─── Fetch ─────────────────────────────────────────────────────────────────────

export interface BlockCacheView<TRow> {
  entries(viewKey: string): readonly RowCacheEntry<TRow>[];
  /** P1.0 addition: insertion-order walk without the sort/allocation of `entries`. */
  forEach(viewKey: string, cb: (rangeKey: string, entry: RowCacheEntry<TRow>) => void): void;
  loadedRowCount(viewKey: string): number;
  /** O(1) once the patch map lands (b2); a scan over the view's entries until then. */
  locate(rowId: string): readonly { entry: RowCacheEntry<TRow>; index: number }[];
  /** In place + `entry.version++` (b2). P1.0: copy-on-write of the entry's rows array. */
  writeRow(rowId: string, row: TRow): boolean;
  applyStructural(viewKey: string, p: Patch<TRow>): { invalidatedRangeKeys: readonly string[] };
  clear(viewKey?: string): void;
}

export interface RequestOptions<TRow> {
  /** Calls `adapter.getGroupChildren` for this path instead of `getRows`. */
  readonly groupPath?: readonly GroupScopePart<TRow>[] | undefined;
  /** The request left the queue and reached the adapter. */
  readonly onStart?: (() => void) | undefined;
}

export interface FetchScheduler<TRow> extends Resettable {
  readonly cache: BlockCacheView<TRow>;
  readonly plannerMode: PlannerMode;
  /**
   * P1.0 addition: records why the next plan runs without scheduling it (a debounced query
   * change notes its reason at commit and demands the fetch when the debounce fires).
   */
  noteReason(reason: FetchReason): void;
  demand(reason?: FetchReason): void;
  initial(): void;
  request(
    init: TrackedRequestInit,
    q: Query<TRow>,
    signal: AbortSignal,
    opts?: RequestOptions<TRow>,
  ): { request: TrackedRequest; result: Promise<GetRowsResult<TRow>> };
  /** One tracked request outside the row and group windows (counts, materialise, paths, ...). */
  readonly aux: AuxRequest;
  totals(): { estimated?: number; observedTerminal?: number };
}

// ─── Projection ────────────────────────────────────────────────────────────────

export interface Projection<TRow> extends Resettable {
  version(): number;
  count(o?: { provisional?: boolean }): number;
  logicalTotal(): number | undefined;
  slice(first: number, last: number): { rows: readonly RenderRow<TRow>[]; ids: readonly string[] };
  indexOf(rowId: string): number | undefined;
  all(): readonly RenderRow<TRow>[];
  row(id: string): TRow | undefined;
  renderRow(id: string): RenderRow<TRow> | undefined;
  updateRow(id: string, row: TRow): void;
  heightOverrides(): ReadonlyMap<number, number>;
  markStructureChanged(): void;
  setAdapterPinned(r: GetRowsResponse<TRow>): void;
  buildWindow(prev: GridSnapshot<TRow>, w: VirtualWindow): GridSnapshot<TRow>;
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
  | "getNormalizedColumns"
  | "setLocale"
  | "setMessages"
> {
  columns(): readonly NormalizedColumn<TRow>[];
  byId(id: string): NormalizedColumn<TRow> | undefined;
  columnsState(): GridState<TRow>["columns"];
  setColumnsState(s: GridState<TRow>["columns"]): AdapterResult<void>;
  value(row: TRow, columnId: string): unknown;
  format(row: TRow, columnId: string): string;
  renormalize(schema: readonly ColumnDef<TRow>[]): AdapterResult<void>;
}

// ─── Live ──────────────────────────────────────────────────────────────────────

export interface LiveController<_TRow> extends Resettable {
  attach(): void;
  detach(): void;
  lastChange(rowId: string, col: string): LastChange | undefined;
  flushNow(): void;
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
  | "clearSelection"
  | "setCellRanges";

export interface SelectionStore<TRow> extends ApiFragment<TRow, SelectionApiKeys> {
  get(): Selection<TRow>;
  set(s: Selection<TRow>, source: SelectionChangeEvent<TRow>["source"]): void;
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
  /** Every loaded render row on display, in display order. */
  loaded(): readonly RenderRow<TRow>[];
  row(rowId: string): TRow | undefined;
  renderRow(rowId: string): RenderRow<TRow> | undefined;
  /** Expanded detail rows: each takes one extra display row inside its parent's slot. */
  setDetails(rowIds: readonly string[]): void;
}

export interface GroupTree<TRow>
  extends
    Resettable,
    ApiFragment<
      TRow,
      "toggleGroup" | "setGroupExpansion" | "expandAllGroups" | "collapseAllGroups"
    > {
  version(): number;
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
