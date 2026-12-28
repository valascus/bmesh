/**
 * Child (tree) rows as an option (master plan §7.2, D-25): what `createGrid({ childRows })` receives
 * and what the rest of the grid asks of it. A grid without the option bundles only this file.
 */
import type { AdapterResult } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { Block, BlockCacheCore } from "../fetch/block-cache";
import type { FlightsDeps } from "../fetch/flights";
import type { Query } from "../adapter/query";
import type { GridApi } from "../grid/grid-api";
import type { InternalGridApi } from "../grid/internal-grid-api";
import type {
  BlockCacheView,
  FetchScheduler,
  GridContext,
  GroupedRows,
  QueryController,
  ResetKind,
} from "../grid/internal/seams";
import { refuses, warnsMissing } from "../grid/internal/missing-option";
import type { LivePatch } from "../live/patch";
import type { ChildRenderRow, DataRenderRow, RenderRow } from "../grid/render-row";
import type { VisibleRange } from "../grid/viewport";
import type { NodeStatus } from "../group-tree/group-tree";
import type { InternalKeepOnTopApi, KeepOnTopApi } from "./keep-on-top-model";

export interface ChildRowsState {
  /** `unloaded`: expanded, but not on display since. `stale`: read again when on display. */
  readonly status: NodeStatus;
  readonly count: number;
}

export interface ChildRowsApi {
  /**
   * Expands or collapses the child rows of a loaded parent. The lines are requested while the parent
   * is on display. An error without the `childRows` option.
   */
  toggleChildren(parentId: string, expanded?: boolean): AdapterResult<void>;
  /** Requests the lines of a parent again after a failure. */
  retryChildren(parentId: string): AdapterResult<void>;
  /** Drops the cached child rows of a parent; requests them again if it is expanded. */
  invalidateRow(rowId: string): AdapterResult<void>;
  /** `undefined` for a parent that is collapsed and has no cached lines. */
  getChildRowsState(parentId: string): ChildRowsState | undefined;
}

/** What the packages of bmesh ask of the child rows. */
export interface InternalChildRowsApi {
  /**
   * Child rows on display, for `aria-rowcount`: -1 while some are unknown, `undefined`
   * when the grid has no child rows.
   */
  _childRowCount(): number | undefined;
}

/** @internal What a child rows model gets from its grid. */
export interface ChildRowsDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "diagnostics" | "getRowId" | "isLive">;
  readonly query: { isGrouped(): boolean; committed(): Omit<Query<TRow>, "range"> };
  readonly fetch: {
    readonly cache: Pick<BlockCacheView<TRow>, "row" | "blocks">;
    readonly aux: FetchScheduler<TRow>["aux"];
    announced(patch: LivePatch<TRow>): void;
    /** The request path that the blocks use (`fetch/flights.ts`). */
    readonly flightDeps: FlightsDeps<TRow>;
    /** Rows are only passing by (a fling): nothing is requested. */
    passing(): boolean;
    /** Plans within a frame: what is loaded is published, and what is missing requested. */
    demand(): void;
  };
  readonly groupTree: Pick<GroupedRows<TRow>, "row"> & {
    /** The number of rows under a parent changed: resizes its slot. */
    syncChildren(rowId: string): void;
    readonly api: Pick<InternalGridApi<TRow>, "_groupedRowCount" | "_parentGroupId">;
  };
  /** Late-bound: it reads the child rows. */
  projection(): {
    indexOf(rowId: string): number | undefined;
    /** The published window. */
    window(): readonly RenderRow<TRow>[];
    republish(): void;
    expandedDetail(): readonly string[];
  };
  /** A row that the grid did not know, and that nobody told it of: counts are in doubt (INV-7). */
  news(patch: Extract<LivePatch<TRow>, { kind: "row-insert" }>): void;
  /** A row has other values than before: notifies the cells that changed. */
  rowReplaced(rowId: string, previous: TRow, next: TRow): void;
  isDestroyed(): boolean;
}

/**
 * @internal What `create-grid.ts` passes in fact, for a model that also decides when the list is read again: the
 * edit channel of `@bmesh/editing` (`Adapter.over`).
 */
export interface ListRowsDeps<TRow> extends ChildRowsDeps<TRow> {
  readonly query: ChildRowsDeps<TRow>["query"] & Pick<QueryController<TRow>, "rowKey" | "names">;
  readonly fetch: ChildRowsDeps<TRow>["fetch"] & {
    readonly blockCache: Pick<
      BlockCacheCore<TRow>,
      "blocks" | "displayKey" | "locate" | "row" | "setRows"
    >;
    refresh(mode: "revalidate", reason: FetchReason): void;
    totals(): { readonly known: number | undefined };
  };
  projection(): ReturnType<ChildRowsDeps<TRow>["projection"]> & {
    readonly api: Pick<GridApi<TRow>, "getRow">;
    serverRange(range: VisibleRange): VisibleRange;
    renderRow(rowId: string): RenderRow<TRow> | undefined;
  };
}

/** @internal Calls `visit` with every loaded block of a flat view, its render rows and their first index. */
export type BlockWalk<TRow> = (
  visit: (block: Block<TRow>, rows: readonly RenderRow<TRow>[], start: number) => boolean | void,
) => void;

/** @internal The child rows of one grid, as the grid and `@bmesh/editing` use them. */
export interface ChildRows<TRow> {
  /** Also what `aria-rowcount` and the parent of a row are, now that there are child rows. */
  readonly api: ChildRowsApi &
    InternalChildRowsApi &
    Pick<InternalGridApi<TRow>, "_groupedRowCount" | "_parentGroupId"> &
    Partial<KeepOnTopApi<TRow> & InternalKeepOnTopApi>;
  /** Changes whenever any row under any parent does (projection memo key). */
  version(): number;
  /** True once a parent was expanded: rows can appear above the viewport. */
  active(): boolean;
  /** The render row with its `tree` part; the same object while that did not change. */
  mark(row: DataRenderRow<TRow>): DataRenderRow<TRow>;
  /**
   * Marks the parents and puts their lines below them (and below their detail rows). `start`: the server
   * offset of the block that the rows are of.
   */
  place(rows: readonly RenderRow<TRow>[], start: number): RenderRow<TRow>[];
  /** The lines, or the one status row, under a parent whose data row sits at `level`. */
  below(parentId: string, level: number): readonly ChildRenderRow<TRow>[];
  /** The parent of a line or status row. */
  parentOf(rowId: string): string | undefined;
  /** The data of a line on display. */
  row(rowId: string): TRow | undefined;
  /** An index range without the rows under other rows: server offsets. Grouped views have none. */
  serverRange(range: VisibleRange, walk: BlockWalk<TRow>): VisibleRange;
  /** The window was published: requests the lines on display and drops the requests that left. */
  published(): void;
  /** A live patch changed the values of a loaded row. */
  patched(rowId: string, row: TRow): void;
  /** A refresh or invalidate: the lines stay on screen and are read again (D-27). */
  outdate(): void;
  /** Lines are being read again after a refresh: the next refresh waits (D-P3-12). */
  restarting(): boolean;
  reset(kind: ResetKind): void;
  /** Stop / destroy: aborts the requests. Expanded parents stay expanded. */
  halt(): void;

  // Rows on top of the list (`keepOnTop()`).

  /** A row that shows above the first block, or the detail row or a line of one. */
  top?(rowId: string): { readonly index: number; readonly row: RenderRow<TRow> } | undefined;
  /** Their ids, in display order. */
  topIds?(): readonly string[];
  /** The block with this row stays loaded (INV-8). */
  retains?(rowId: string): boolean;
  /** A live value for a row on top; the changed row. */
  patch?(rowId: string, change: (row: TRow) => TRow): TRow | undefined;
  /**
   * What the server says of rows, when it says so: a patch can still be dropped, or cancelled by another
   * one, before the frame that applies it. The same patch may come twice.
   */
  heard?(patch: LivePatch<TRow> | { readonly kind: "row-delete"; readonly rowId: string }): void;
  /** Rows are about to be loaded. `offset`, of a flat view: the place of the first one. */
  landed?(rows: readonly TRow[], offset?: number): void;
  /** `refresh()` that keeps the rows until the new ones land. */
  refreshed?(): void;
}

/** The child rows of a grid; made by `childRows()`. */
export interface ChildRowsModel {
  create<TRow>(deps: ChildRowsDeps<TRow>): ChildRows<TRow>;
}

/** @internal The methods of a grid without the option: those that return no result warn in development. */
export const noChildRowsApi = (
  ctx: Pick<GridContext<unknown>, "diagnostics">,
): ChildRowsApi & InternalChildRowsApi => {
  const refused = refuses("childRows");
  const say = warnsMissing(ctx, "childRows");
  return {
    toggleChildren: refused,
    retryChildren: refused,
    invalidateRow: refused,
    getChildRowsState: () => void say(),
    _childRowCount: () => undefined,
  };
};
