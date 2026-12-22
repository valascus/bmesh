/**
 * Deferred live mode as an option (master plan §7.14, D-21): what `createGrid({ live })` receives
 * and what the rest of the grid asks of it. A grid without the option applies live patches at once
 * and bundles only this file.
 */
import type { AdapterResult } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { Block } from "../fetch/block-cache";
import type { PageFacts } from "../fetch/extent";
import type { Flight } from "../fetch/flights";
import type {
  BlockCacheView,
  GridContext,
  LiveController,
  ResetKind,
} from "../grid/internal/seams";
import { missingOption } from "../grid/internal/missing-option";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { RenderRow } from "../grid/render-row";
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
  readonly staleSince: number | undefined;
  /** `patches`: they are applied. `invalidate` and `marked`: the rows are read again. */
  readonly reason: "patches" | "invalidate" | "marked" | undefined;
}

export interface LiveApi {
  /** An error without the `live` option. Switching to `apply` applies what waits. */
  setLiveMode(mode: LiveOptions["mode"]): AdapterResult<void>;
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

/** What applying a patch that waited has to know about newer answers. */
export interface PatchAge {
  /** Its issue number: a request that reached the adapter later has the change already. */
  readonly issued: number;
  /** False when such a request brought the loaded row. */
  readonly loaded: boolean;
}

export interface DeferredLiveDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "events" | "getRowId" | "isLive" | "scheduler">;
  readonly query: { isGrouped(): boolean };
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  };
  readonly fetch: {
    readonly cache: Pick<BlockCacheView<TRow>, "blocks" | "locate">;
    /** The next issue number of requests and patches. */
    stamp(): number;
    refresh(mode: "revalidate", reason: FetchReason): void;
    outdateViews(): void;
  };
  readonly live: Pick<LiveController<TRow>, "apply" | "flushNow">;
  readonly rows: { getLoadedRows(): readonly TRow[] };
  readonly marks: {
    highlight(rowIds: readonly string[], className: string): void;
    clearHighlight(className: string, rowIds: readonly string[]): void;
  };
}

/** The deferred mode of a grid; made by `deferredLive()`. */
export interface DeferredLive<TRow> {
  readonly api: LiveApi & {
    highlight(rowIds: readonly string[], className: string, options?: HighlightOptions): void;
  };
  /** Live changes wait now: rows on screen keep their place and values until the app says so. */
  active(): boolean;
  /** Something waits. */
  waiting(): boolean;
  /** Takes what the adapter pushed; false when it is to be applied at once. */
  patches(patches: readonly LivePatch<TRow>[]): boolean;
  invalidated(): boolean;
  /** Where the server has the row that the list shows at `offset`: inserts and deletes wait. */
  offset(flight: Flight, offset: number): number;
  /** An answer is about to land; returns its rows, those on screen as they are shown. */
  landing(flight: Flight, rows: readonly TRow[]): readonly TRow[];
  /** What the answer tells about the end of the list; undefined when loaded rows are past it. */
  page(flight: Flight, facts: PageFacts, size: number): PageFacts | undefined;
  /** The end of a list that an answer has told, but never before the rows it shows. */
  end(flight: Flight, end: number, blocks: readonly Block<unknown>[], size: number): number;
  /** The landing answer repeats a loaded row. True: the list is marked, no block is read again. */
  holds(): boolean;
  /** The copy of a row that is on screen, when there are several. */
  shown<T extends { readonly block: Block<TRow>; readonly index: number }>(
    rowId: string,
    copies: readonly T[],
  ): T | undefined;
  /**
   * Leaves one copy of each row in the window from `first`: the one that is on screen. `visible` is
   * the first row in the viewport.
   */
  unique(
    rows: RenderRow<TRow>[],
    rowIds: string[],
    first: number,
    visible: number | undefined,
    placeholder: (slot: string) => RenderRow<TRow>,
  ): void;
  /** `refresh()` or `invalidate()`: everything is read again, nothing has to wait for it. */
  superseded(): void;
  /** No refresh is being answered, and none is about to be asked. */
  settled(): void;
  /** True when it repeats a failed `applyPending`. */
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
