/**
 * Deferred live mode as an option (master plan §7.14, D-21): what `createGrid({ live })` receives
 * and what the rest of the grid asks of it. A grid without the option applies live patches at once
 * and bundles only this file.
 */
import type { AdapterResult } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { GetRowsResult } from "../adapter/adapter";
import type { OffsetRange, Range } from "../adapter/query";
import type { Block } from "../fetch/block-cache";
import type { GridFetchScheduler } from "../fetch/fetch-scheduler";
import type { VisibleRange } from "../grid/viewport";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type {
  GridContext,
  LiveController,
  RequestOptions,
  ResetKind,
  TrackedRequestInit,
} from "../grid/internal/seams";
import { missingOption } from "../grid/internal/missing-option";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { LivePatch } from "./patch";

export interface LiveOptions {
  /** `defer`: live changes wait until `applyPending()`. `apply`: they show at once. */
  readonly mode: "apply" | "defer";
  /**
   * The class put on the rows that `applyPending()` changed, and for how long. Default
   * `{ className: "bmesh-row-changed", ttlMs: 8000 }`; `false` turns it off.
   */
  readonly changedHighlight?: { readonly className: string; readonly ttlMs: number } | false;
  /** More waiting patches than this become one pending invalidate. Default 5000. */
  readonly maxPending?: number;
}

/** `GridSnapshot.live`: whether the list is out of date, and why. */
export interface LiveState {
  readonly mode: "apply" | "defer";
  readonly stale: boolean;
  /** Changes that wait. Several changes of one cell count once, an invalidate counts as 1. */
  readonly pendingCount: number;
  /** Epoch ms. */
  readonly staleSince?: number | undefined;
  /** `patches`: they are applied. `invalidate` and `marked`: the rows are read again. */
  readonly reason?: "patches" | "invalidate" | "marked" | undefined;
}

export interface LiveApi {
  /** An error without the `live` option. Switching to `apply` applies what waits. */
  setLiveMode(
    mode: LiveOptions["mode"],
    /** @internal The option of a framework shell: it is the only writer from then on. */
    byOption?: boolean,
  ): AdapterResult<void>;
  /**
   * Says that the list is out of date when no patch does (a push message of the app). `reason` is
   * for the reader of the code; `live.reason` is `marked`.
   */
  markStale(reason?: string): void;
  /**
   * Shows the changes that wait: applies the patches, or reads the rows again (reason
   * `apply-pending`) after an invalidate or a mark. The first visible row, the selection, the focus
   * and the expansion stay. Resolves with the loaded rows whose values or place changed. After a
   * failure the list stays stale and `retry()` repeats it. An error of kind `aborted` when a reset,
   * a query change or a stop came in between. Adapter-bound like `refresh`.
   */
  applyPending(): Promise<AdapterResult<{ readonly changedRowIds: readonly string[] }>>;
}

/** Options of `GridApi.highlight`. */
export interface HighlightOptions {
  /** Removes the class after this time. Needs the `live` option. */
  readonly ttlMs?: number;
}

/** A patch with its issue number: a request that reached the adapter later has the change. */
export interface WaitingPatch<TRow> {
  readonly patch: LivePatch<TRow>;
  readonly issued: number;
}

export interface DeferredLiveDeps<TRow> {
  readonly ctx: Pick<
    GridContext<TRow>,
    "adapter" | "capabilities" | "events" | "getRowId" | "isLive" | "scheduler"
  >;
  readonly query: { isGrouped(): boolean };
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  };
  readonly fetch: Pick<
    GridFetchScheduler<TRow>,
    | "askAgain"
    | "blockGeometry"
    | "blockCache"
    | "demand"
    | "hasData"
    | "outdateViews"
    | "refresh"
    | "stamp"
    | "totals"
  >;
  readonly live: Pick<LiveController<TRow>, "apply" | "flushNow" | "forgetRow" | "notePatch">;
  readonly selection: { countsStale(): void; pruneDeleted(rowId: string): void };
  readonly projection: { readonly api: { getLoadedRows(): readonly TRow[] } };
  readonly marks: {
    highlight(rowIds: readonly string[], className: string): void;
    clearHighlight(className: string, rowIds: readonly string[]): void;
  };
  /** INV-8: rows whose block is never evicted. */
  retained(rowId: string): boolean;
  readonly groupTree: Pick<GroupTreeController<TRow>, "group" | "hasRoot" | "isListed" | "tree">;
}

/** A page of the list on screen, read from a server whose list is another one by now. */
export interface DeferredPage<TRow> {
  /** The request reaches the adapter: the range to ask it for. */
  start(): Range;
  /** The answer as a page of the list on screen. */
  finish(answer: GetRowsResult<TRow>): Promise<GetRowsResult<TRow>>;
}

type MaybePromise<T> = T | Promise<T>;
/** Asks the server for ids. */
export type ReadIds = (range: OffsetRange) => Promise<AdapterResult<readonly string[]>>;

/** The deferred mode of a grid; made by `deferredLive()`. */
export interface DeferredLive<TRow> {
  readonly api: LiveApi & {
    highlight(rowIds: readonly string[], className: string, options?: HighlightOptions): void;
  };
  /**
   * True: rows on screen keep their place, and the view follows the one at its top. False for one that
   * a change which is being applied moves.
   */
  anchors(rowId?: string): boolean | undefined;
  /** Live changes that come now wait. */
  waits(): boolean;
  /** Where the server has a loaded row by the log; -1 when that does not tell. */
  placeNow(rowId: string, place: number, block: Pick<Block<unknown>, "state" | "ids">): number;
  /** The server may have another row, or none, for this id: a change waits that names it, or anything. */
  isBehind(rowId: string): boolean;
  /**
   * `size` ids of a list on screen from `offset`: `read` asks the server, at most `max` rows at once,
   * for the place where it has them. An error when what waits does not tell where that is.
   */
  readIds(
    offset: number,
    size: number,
    max: number,
    read: ReadIds,
  ): Promise<AdapterResult<readonly string[]>>;
  /** Takes what the adapter pushed; false when it is to be applied at once. */
  patches(patches: readonly LivePatch<TRow>[]): boolean;
  invalidated(): boolean;
  /** A request for `range` of the list; undefined while the list is the one of the server. */
  page(
    init: Pick<TrackedRequestInit, "reason" | "scope" | "block" | "queryKey">,
    range: Range,
    blockSize: number,
    options: RequestOptions<TRow>,
    /** Completes an answer that the server cut short. */
    whole: (answer: GetRowsResult<TRow>, of: Range) => MaybePromise<GetRowsResult<TRow>>,
    /** Sends another request for the page. */
    askRest: (of: Range) => Promise<GetRowsResult<TRow>>,
  ): DeferredPage<TRow> | undefined;
  /**
   * True when nothing is to be requested: what waits cannot be placed in the list any more. A place in
   * the viewport without a row of the list has the rows on screen read again, as a newer list.
   */
  stops(window: VisibleRange, scrolls?: boolean): boolean;
  /** The pages of a plan land together or not at all: they replace the list. */
  whole(): boolean;
  /** `refresh()` or `invalidate()`: once its answer has landed, nothing has to wait. */
  rereads(): void;
  /** No refresh is being answered, and none is about to be asked. */
  settled(): void;
  /** True when it reads again what failed or could not be placed. */
  retry(): boolean;
  reset(kind: ResetKind): void;
  /** Start, or another adapter. */
  start(): void;
  halt(): void;
}

/** The value of the `live` option; made by `deferredLive()`. */
export interface LiveModel extends LiveOptions {
  create<TRow>(deps: DeferredLiveDeps<TRow>): DeferredLive<TRow>;
}

/** The methods of a grid without the option. */
export const noLiveApi = (ctx: Pick<GridContext<unknown>, "diagnostics">): LiveApi => {
  const { refused, warn } = missingOption(ctx, "live");
  return { setLiveMode: refused, applyPending: async () => refused(), markStale: warn };
};
