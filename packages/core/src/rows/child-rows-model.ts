/**
 * Child (tree) rows as an option (master plan §7.2, D-25): what `createGrid({ childRows })` receives
 * and what the rest of the grid asks of it. A grid without the option bundles only this file.
 */
import { err, gridError, type AdapterResult } from "../adapter/errors";
import type { Block } from "../fetch/block-cache";
import type { FlightsDeps } from "../fetch/flights";
import type { GridApi } from "../grid/grid-api";
import type { BlockCacheView, GridContext, GroupedRows, ResetKind } from "../grid/internal/seams";
import type { ChildRenderRow, DataRenderRow, RenderRow } from "../grid/render-row";
import type { VisibleRange } from "../grid/viewport";
import type { NodeStatus } from "../group-tree/group-tree";

declare const process: { readonly env: Record<string, string | undefined> };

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
  /**
   * @internal Child rows on display, for `aria-rowcount`: -1 while some are unknown, `undefined`
   * when the grid has no child rows.
   */
  _childRowCount(): number | undefined;
}

export interface ChildRowsDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "getRowId" | "isLive">;
  readonly query: { isGrouped(): boolean };
  readonly fetch: {
    readonly cache: Pick<BlockCacheView<TRow>, "row">;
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
    readonly api: Pick<GridApi<TRow>, "_groupedRowCount" | "_parentGroupId">;
  };
  /** Late-bound: it reads the child rows. */
  projection(): {
    indexOf(rowId: string): number | undefined;
    /** The published window. */
    window(): readonly RenderRow<TRow>[];
    republish(): void;
  };
  isDestroyed(): boolean;
}

/** Calls `visit` with every loaded block of a flat view, its render rows and their first index. */
export type BlockWalk<TRow> = (
  visit: (block: Block<TRow>, rows: readonly RenderRow<TRow>[], start: number) => boolean | void,
) => void;

export interface ChildRows<TRow> {
  /** Also what `aria-rowcount` and the parent of a row are, now that there are child rows. */
  readonly api: ChildRowsApi & Pick<GridApi<TRow>, "_groupedRowCount" | "_parentGroupId">;
  /** Changes whenever any row under any parent does (projection memo key). */
  version(): number;
  /** True once a parent was expanded: rows can appear above the viewport. */
  active(): boolean;
  /** The render row with its `tree` part; the same object while that did not change. */
  mark(row: DataRenderRow<TRow>): DataRenderRow<TRow>;
  /** Marks the parents and puts their lines below them (and below their detail rows). */
  place(rows: readonly RenderRow<TRow>[]): RenderRow<TRow>[];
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
}

/** The child rows of a grid; made by `childRows()`. */
export interface ChildRowsModel {
  create<TRow>(deps: ChildRowsDeps<TRow>): ChildRows<TRow>;
}

const NO_CHILD_ROWS = "Pass `childRows: childRows()` to createGrid for child rows.";
const refused = (): AdapterResult<void> => err(gridError("validation", NO_CHILD_ROWS));

/** The methods of a grid without the option: those that return no result warn in development. */
export const noChildRowsApi = ({
  diagnostics,
}: Pick<GridContext<unknown>, "diagnostics">): ChildRowsApi => ({
  toggleChildren: refused,
  retryChildren: refused,
  invalidateRow: refused,
  getChildRowsState() {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      diagnostics.warn({ kind: "option-missing", option: "childRows", message: NO_CHILD_ROWS });
    }
    return undefined;
  },
  _childRowCount: () => undefined,
});
