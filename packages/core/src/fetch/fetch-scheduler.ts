/**
 * Fetch scheduler (phase P1 §1 `fetch/fetch-scheduler.ts`, stream b2; master plan §6.4(a)).
 *
 * Owns the block cache of flat views (behind `BlockCacheView`), the in-flight requests, the plan
 * reason, the total tracking and the only `adapter.getRows` call site for rows (`request`, INV-1).
 * Nobody else aborts requests.
 *
 * One plan per frame: `demand(reason)` merges the reason into the pending plan reason and
 * schedules at most one plan frame, so every query change, invalidation and scroll of a frame
 * produces one plan (E-8). A query change does not wait for that frame: its plan runs at the end of
 * the current task (every change of the task merged), at most once per frame (`scheduleQueryPlan`).
 *
 * Staleness (INV-3, D-P1-1): a response applies unless the committed row key changed or the
 * diagnostics epoch was bumped (invalidate, refresh, query change, stop/destroy, adapter swap)
 * since it was requested. A later plan of the same key never makes an in-flight response stale.
 */
import { definedProps } from "../grid/internal/defined-props";
import { ascending } from "../grid/internal/equality";
import type { LivePatch } from "../live/patch";
import { namedBy, type QueryNames } from "../live/names-field";
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { listProblem, textOf } from "../adapter/check-answer";
import { err, gridError, invalid, type AdapterResult, type GridError } from "../adapter/errors";
import type { OffsetRange, Query, Range } from "../adapter/query";
import { trackedRequest } from "../diagnostics/diagnostics";
import type { FetchOutcome, FetchReason } from "../diagnostics/fetch-reason";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { StateEvent } from "../grid/grid-state-machine";
import type {
  BlockCacheView,
  FetchScheduler,
  GridContext,
  QueryController,
  ResetKind,
  StructuralPatch,
  TaskScope,
} from "../grid/internal/seams";
import type { LegacyProjection } from "../projection/projection";
import type { AuxRequest } from "../selection/selection-host";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { ChildRows } from "../rows/child-rows-model";
import type { ViewportController } from "../virtualizer/viewport-controller";
import {
  blocksForWindow,
  createBlockCacheCore,
  keepAliveSet,
  prefetchBlocks as prefetchBlocksIn,
  type Block,
  type BlockCacheCore,
  type BlockCachePolicy,
  type BlockKey,
  type BlockScope,
  type BlockState,
  type PrefetchDirection,
} from "./block-cache";
import {
  blocksOf,
  createFlights,
  isRequestable,
  isRestart,
  addLate,
  staleReason,
  withPatches,
  type BlockRun,
  type Flight,
  type FlightsDeps,
  type IssuedRequest,
} from "./flights";
import { createGroupFetch, type GroupFetch } from "./group-fetch";
import { applyPatchInPlace, makeRoom, patchedRange } from "./block-rows";
import { firstStartable, leadingTo, pageRange, walkCursors } from "./cursor-walk";
import {
  createExtent,
  knownEnd,
  notePage,
  reopenExtent,
  seenEnd,
  shiftExtent,
  type Extent,
} from "./extent";
import {
  createRequestScheduler,
  SchedulerCancelledError,
  type RequestScheduler,
} from "./request-scheduler";
import { completePage, countOf, isCutShort, itemsOf } from "./short-page";

export interface FetchSchedulerOptions {
  readonly maxRowsPerRequest: number;
  readonly maxLoadedRows?: number | undefined;
  readonly initialRange?: Range | undefined;
  readonly scrollOnQueryChange?: "top" | "keep" | undefined;
  /** Resolved block cache policy (§7.3). `blockSize` is capped at the maximum page per adapter. */
  readonly blockPolicy: BlockCachePolicy;
  /** App-shared scheduler (D-8); default a private one with `blockPolicy.maxConcurrent`. */
  readonly requestScheduler?: RequestScheduler | undefined;
}

/**
 * Seconds of scroll the read-ahead covers (speed-scaled prefetch, D-7 amended): at v rows/s the
 * policy prefetches `ceil(v * READ_AHEAD_SECONDS / blockSize)` blocks, at least `prefetchBlocks`,
 * and no more than half a request while that is less than one request.
 */
export const READ_AHEAD_SECONDS = 0.3;

/** The scroll speed is averaged over about this long: one short or long frame hardly moves it. */
const VELOCITY_WINDOW_MS = 100;
/** No row came or went for this long: a count that is read now is right. */
const COUNT_QUIET_MS = 1_000;
/**
 * While live patches keep coming, the groups are read again for them at most once a second (ADR-0003). The
 * requests go out with the frame after the decision: that one is in it. The timer alone tells when the
 * second is over: a clock may go back, and a timer may be early by it.
 */
const REGROUP_MS = 1_020;

export interface PlanBlockRunsInput {
  /** Window + overscan blocks, ascending. */
  readonly pinned: readonly number[];
  /** Blocks intersecting the visible rows. */
  readonly visible: readonly number[];
  readonly direction: PrefetchDirection;
  readonly prefetchBlocks: number;
  readonly maxBlocksPerRequest: number;
  readonly blockCount?: number | undefined;
  /** True when the block may be requested now (missing or stale; not loading, ready or errored). */
  isMissing(block: number): boolean;
}

/**
 * Block demand → requests (D-7 amended). Wanted = pinned ∪ prefetch in the scroll direction.
 * Contiguous missing wanted blocks coalesce into one request of at most `maxBlocksPerRequest`
 * blocks. On a sequential scroll the leading run reads ahead over missing blocks until it fills
 * one request. Ordered visible > overscan > prefetch, nearest the window first.
 */
export const planBlockRuns = (input: PlanBlockRunsInput): readonly BlockRun[] => {
  const { pinned, direction, blockCount, isMissing } = input;
  const max = Math.max(1, input.maxBlocksPerRequest);
  const prefetch = prefetchBlocksIn(pinned, direction, input.prefetchBlocks, blockCount);
  const wanted = ascending([...pinned, ...prefetch]);
  const needed = wanted.filter(isMissing);
  if (needed.length === 0) return [];
  const runs: { first: number; last: number }[] = [];
  for (const b of needed) {
    const run = runs.at(-1);
    if (run && run.last === b - 1) run.last = b;
    else runs.push({ first: b, last: b });
  }
  const up = direction === "up";
  // Read-ahead fills one request on a sequential scroll.
  if (direction !== "none") {
    const lead = runs.at(up ? 0 : -1)!;
    const [edge, step] = up ? (["first", -1] as const) : (["last", 1] as const);
    while ((lead.last - lead.first + 1) % max > 0) {
      const next = lead[edge] + step;
      if (next < 0 || next >= (blockCount ?? Infinity) || !isMissing(next)) break;
      lead[edge] = next;
    }
  }
  const out: Record<"visible" | "overscan" | "prefetch", BlockRun[]> = {
    visible: [],
    overscan: [],
    prefetch: [],
  };
  for (const { first, last } of runs) {
    // Split from the window side: downwards from `first`, upwards from `last`.
    for (let left = last - first + 1; left > 0; left -= max) {
      const count = Math.min(max, left);
      const chunk = { first: up ? first + left - count : last + 1 - left, count };
      const has = (blocks: readonly number[]) => blocksOf(chunk).some((b) => blocks.includes(b));
      const priority = has(input.visible) ? "visible" : has(pinned) ? "overscan" : "prefetch";
      out[priority].push({ ...chunk, priority });
    }
  }
  return Object.values(out).flat();
};

export interface FetchSchedulerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly query: Pick<
    QueryController<TRow>,
    "rowKey" | "toQuery" | "isGrouped" | "committed" | "names" | "shows"
  >;
  readonly tasks: TaskScope;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    dispatch(event: StateEvent<TRow>): void;
  };
  readonly viewport: Pick<
    ViewportController<TRow>,
    "withLive" | "planRange" | "publishPending" | "toTop"
  >;
  readonly projection: Pick<
    LegacyProjection<TRow>,
    "scrollExtent" | "setAdapterPinned" | "settle" | "republish" | "row"
  >;
  /** Late-bound: the tree reads the block geometry of this scheduler. */
  readonly groups: () => GroupTreeController<TRow>;
  /** Their requests have flights of their own, under the same rules. */
  readonly children?: (() => ChildRows<TRow> | undefined) | undefined;
  /** A placeholder that had the focus became this row (E-45). */
  moveFocus(rowId: string): void;
  /** A landing answered a loaded flat row again: notifies the cells and the row that changed. */
  rowReplaced(rowId: string, previous: TRow, next: TRow): void;
  /** Flat rows landed. `offset`: the place of the first one in the list of the server. */
  rowsLanded?(rows: readonly TRow[], scope: undefined, offset: number): void;
  /**
   * The coordinated data reset of an invalidate / refresh (`resetData(kind)` plus the store's
   * invalidated query state). The scheduler bumps the epoch and notes the reason first.
   */
  resetForRefetch(kind: "invalidate" | "refresh"): void;
  /** Changes that were heard, and wait for this frame: a request reads the rows with them. */
  applyHeard?(): void;
  isDestroyed(): boolean;
  /** INV-8: focused, open, editing and keep-on-top rows; never evicted with their block. */
  readonly retained?: ((rowId: string) => boolean) | undefined;
  readonly options: FetchSchedulerOptions;
}

export interface GridFetchScheduler<TRow> extends FetchScheduler<TRow> {
  /**
   * Invalidates the current key and replans (adapter `onInvalidate`, live patches, api). `paced`: not
   * sooner than a second after the last read for a live patch.
   */
  invalidate(
    reason?: string,
    source?: Extract<FetchReason, { kind: "invalidate" }>["source"],
    paced?: boolean,
  ): void;
  /**
   * `refresh({ mode })` (D-27). `revalidate`: every block of the current key goes stale and keeps
   * its rows; the window is refetched first, off-window blocks on re-entry (`stale-revalidate`).
   * `reset`: clears the current key's blocks.
   */
  refresh(mode?: "revalidate" | "reset", reason?: FetchReason): void;
  /** Drops what is on its way; the next plan asks for what is still missing. */
  askAgain(): void;
  /** `api.retry()` (INV-15): re-requests the errored blocks of the window on the next plan. */
  retry(): void;
  /** stop / destroy / adapter swap: cancels frames, aborts requests, drops `loading` blocks. */
  halt(): void;
  /** First fetch after start / adapter swap: the initial range when nothing is cached, else a plan. */
  start(): void;
  /** Adapter swap: another data set, with block geometry of its own. */
  swapAdapter(capabilities: AdapterCapabilities): void;
  /** The pure block cache (flat views; §7.3). Tests and diagnostics. */
  readonly blockCache: BlockCacheCore<TRow>;
  /** A group was expanded or collapsed: publish it and load what it revealed. */
  expansionChanged(kind: "single" | "bulk"): void;
  /** Leaf rows of a grouped match, as last reported by the group list. */
  groupedTotal(): number | undefined;
  /** Rows of the flat match; `sure` unless a refresh, an insert or a delete came after the count. */
  matches(): { readonly count: number | undefined; readonly sure: boolean };
  /** What the adapter says, when it says it: the count of the view may not hold any more. */
  announced(patch?: LivePatch<TRow>): void;
  /** A refresh, or a read for live patches, waits: what lands until then is out of date already. */
  isOutdated(): boolean;
  /** Gives up a read for live patches that waits for its second; true when there was one. */
  dropPaced(): boolean;
  /** What flights outside the blocks need to follow the same rules (child rows). */
  readonly flightDeps: FlightsDeps<TRow>;
  /** Rows above the window changed and it followed them: not a scroll, so nothing is read ahead. */
  shifted(delta: number): void;
  /** Rows are only passing by: a fling fetches nothing until it settles. */
  passing(): boolean;
  /** The block geometry in effect for the current adapter. */
  blockGeometry(): { blockSize: number; maxBlocksPerRequest: number };
}

const outcomeOf = (result: AdapterResult<unknown>): FetchOutcome =>
  result.ok ? "ok" : result.error.kind === "aborted" ? "aborted" : "error";

type MaybeBlock = Pick<Block<unknown>, "state" | "rows" | "error"> | undefined;
/** INV-15: every block failed and none has rows to show. */
export const allFailed = (blocks: readonly MaybeBlock[]): boolean =>
  blocks.length > 0 && blocks.every((b) => b?.state === "error" && b.rows.length === 0);
export const firstError = (blocks: readonly MaybeBlock[]): GridError | undefined =>
  blocks.find((b) => b?.state === "error")?.error;

export const createFetchScheduler = <TRow>(
  deps: FetchSchedulerDeps<TRow>,
): GridFetchScheduler<TRow> => {
  const { ctx, query, tasks, store, viewport, projection, options } = deps;
  const { diagnostics } = ctx;
  const { maxRowsPerRequest } = options;

  /**
   * A view without a count to size it (cursor pages, or `totalCount: "none"`): it is as long as
   * what was read, and grows as the user nears its end (ADR-0002).
   */
  const isCursor = (): boolean => ctx.capabilities().pagination === "cursor";
  const grows = (): boolean => isCursor() || ctx.capabilities().totalCount === "none";

  // ─── Block cache (flat views; §7.3, D-7) ──────────────────────────
  const policy = options.blockPolicy;
  const owner = {};
  const requestScheduler =
    options.requestScheduler ??
    createRequestScheduler({ maxConcurrent: policy.maxConcurrent, startWhenIdle: true });
  const geometryFor = (caps: AdapterCapabilities) => {
    const maxPage = Math.max(1, Math.min(maxRowsPerRequest, caps.maxPageSize ?? maxRowsPerRequest));
    const blockSize = Math.max(1, Math.min(caps.pageSize ?? policy.blockSize, maxPage));
    return { blockSize, maxBlocksPerRequest: Math.max(1, Math.floor(maxPage / blockSize)) };
  };
  let geometry = geometryFor(ctx.capabilities());
  const blockCache: BlockCacheCore<TRow> = createBlockCacheCore<TRow>({
    policy: {
      // `maxLoadedRows` bounds the views that grow, in whole blocks.
      get maxBlocks() {
        const rows = grows() ? (options.maxLoadedRows ?? Infinity) : Infinity;
        return Math.min(policy.maxBlocks, Math.max(1, Math.ceil(rows / geometry.blockSize)));
      },
    },
    retained: (rowId) => deps.retained?.(rowId) === true,
    getRowId: ctx.getRowId,
    onOutdated: () => schedulePlan(),
  });
  const blockKey = (queryKey: string, blockIndex: number): BlockKey => ({
    queryKey,
    scope: "root",
    blockIndex,
  });
  const flatBlock = (b: number): BlockKey => blockKey(query.rowKey(), b);
  // Asked several times per frame, and by cell reads: walked once per change.
  let walked = { viewKey: "", structure: -1, blocks: [] as readonly Block<TRow>[] };
  const cache: BlockCacheView<TRow> = {
    blocks() {
      const viewKey = query.rowKey();
      const structure = blockCache.structure();
      if (walked.structure !== structure || walked.viewKey !== viewKey) {
        // Rows on top need the first block, also when the list is empty.
        const blocks = blockCache
          .blocks(viewKey, "root")
          .filter((b) => b.rows[0] || (deps.children?.()?.top && !b.start && b.landed));
        walked = { viewKey, structure, blocks };
      }
      return walked.blocks;
    },
    stateAt: (offset) => blockCache.stateOf(flatBlock(Math.floor(offset / geometry.blockSize))),
    locate: blockCache.locate,
    row: blockCache.row,
    writeRow: blockCache.writeRow,
  };
  // Blocks whose request a live patch already restarted: the next one lands first, so a stream of
  // patches faster than the server cannot starve the window.
  const restartedBlocks = new Set<number>();
  // Failed requests, so one retry covers all the blocks of each (D-P3-4).
  let failedRuns: { first: number; count: number }[] = [];
  // A refresh or an invalidate during another one: it runs when that one has landed.
  let queuedRestart: (() => void) | undefined;
  /** It is for a live patch of a grouped view: one a second. */
  let isPaced = false;
  /** The second after such a read is not over. */
  let cancelSecond: (() => void) | undefined;
  // The total the last plan went by (undefined: it knew none), to notice that an answer moved it.
  let plannedTotal: number | undefined;
  /** The same with the detail and child rows of the loaded rows. */
  let plannedRows = 0;
  // Fling (D-7): velocity in rows/s from scroll deltas between plans; one settle timer per grid.
  let velocity = 0;
  let lastScrollAt: number | undefined;
  let cancelSettle: (() => void) | undefined;
  // INV-15: the visible blocks of the last plan (undefined before the first plan).
  let lastVisible: readonly number[] | undefined;
  // Cursor views: what has to be read before them. A failure there keeps them from loading.
  let lastLeading: readonly number[] = [];
  /**
   * The place and the blocks of the last plan. A scroll that stays there while all of them are here
   * and up to date has nothing to plan (council budgets, X5). Any other cause for a plan forgets it.
   */
  let calm: { readonly spot: string; readonly blocks: readonly MaybeBlock[] } | undefined;
  // `api.retry()`: the next plan re-requests errored window blocks (D-P3-4: never automatic).
  let retryPending = false;
  let retryAttempt = 0;

  let pendingPlanCancel: (() => void) | undefined;
  let pendingQueryPlanCancel: (() => void) | undefined;
  /** A query plan already ran in this frame: the next one waits for the plan frame (INV-1). */
  let queryPlannedThisFrame = false;
  /** Between `start()` and its frame: the first fetch belongs to that frame. */
  let startPending = false;
  // Why the next plan runs. Unset means a viewport-driven `window` fetch.
  let pendingPlanReason: FetchReason | undefined;
  let lastPlannedScrollTop = 0;
  // The reason for the next "first block" fetch: "initial" until an adapter swap (D-4, §7.4).
  let firstFetchReason: FetchReason = { kind: "initial" };

  // What is known of each flat view next to its rows; kept with the rows, so undoing a query change
  // shows both. Grouped views count in `group-fetch.ts`.
  interface FlatView<T> extends Extent {
    /** Issue number of the last refresh, insert or delete: an answer from before it may miscount. */
    doubt?: number;
    /** The first count came while inserts and deletes did: it may be wrong until an answer in a quiet moment. */
    miscounted?: boolean;
    /** The pinned bands of the latest response. */
    pinned?: Pick<GetRowsResponse<T>, "pinnedTop" | "pinnedBottom">;
    /** Cursor views: the cursor that starts a block, learnt from the answer before it. */
    readonly cursors: Map<number, string>;
    readonly names: QueryNames;
  }
  const views = new Map<string, FlatView<TRow>>();
  const viewOf = (viewKey: string): FlatView<TRow> => {
    let of = views.get(viewKey);
    if (!of)
      views.set(viewKey, (of = { ...createExtent(), cursors: new Map(), names: query.names() }));
    return of;
  };
  /** Rows of the view: counted, estimated, or (a view that grows) once its end was seen. */
  const knownTotal = (viewKey: string): number | undefined => {
    const of = views.get(viewKey);
    return of && (grows() ? seenEnd(of) : knownEnd(of, 1));
  };

  const notePinned = (viewKey: string, response: GetRowsResponse<TRow>): void => {
    const { pinnedTop, pinnedBottom } = response;
    viewOf(viewKey).pinned = definedProps({ pinnedTop, pinnedBottom });
    projection.setAdapterPinned(response);
  };

  // Mounted cells take their text from the cell and row channels, not from the window: a row that
  // keeps its id is repainted only when it is notified.
  /** Rows as they were painted, until the publication that may change them. */
  let painted = new Map<string, TRow>();
  /** Call before rows are replaced: the ones on screen and `rowIds` are compared afterwards. */
  const rememberPainted = (rowIds: readonly string[] = []): void => {
    const snap = store.getSnapshot();
    const note = (rowId: string, fallback?: TRow): void => {
      const row = projection.row(rowId) ?? fallback;
      if (row !== undefined && !painted.has(rowId)) painted.set(rowId, row);
    };
    // The row map first: a live patch changes it without publishing a snapshot.
    for (const row of snap.rows) if (row.kind === "data") note(row.rowId, row.row);
    if (snap.focusedCell) note(snap.focusedCell.rowId);
    for (const rowId of rowIds) note(rowId);
  };
  /**
   * Rebuilds the row maps from the cache and publishes the window, then notifies the rows that
   * hold other values than the ones on screen.
   */
  const publishRows = (publish: () => void): void => {
    const previous = painted;
    painted = new Map();
    projection.settle();
    publish();
    if (previous.size === 0) return;
    const { rowIdByIndex, focusedCell } = store.getSnapshot();
    const mounted = new Set(rowIdByIndex).add(focusedCell?.rowId ?? "");
    for (const [rowId, before] of previous) {
      const next = projection.row(rowId);
      if (next !== undefined && next !== before) deps.rowReplaced(rowId, before, next);
      // Not here yet: another block of the window may still bring it.
      else if (next === undefined && mounted.has(rowId)) painted.set(rowId, before);
    }
  };

  const noteSuccess = (viewQueryKey: string): void =>
    store.dispatch({
      kind: "visible-range-success",
      viewQueryKey,
      fetchedAt: ctx.scheduler.now(),
    });
  const noteFailure = (viewQueryKey: string, error: GridError): void =>
    store.dispatch({ kind: "visible-range-error", viewQueryKey, error });

  /** Frees the rows of old queries: only the current key and the block cache's `lastGood` stay. */
  const pruneOldKeys = (viewKey: string): void => {
    for (const key of views.keys()) {
      if (key !== viewKey && blockCache.blocks(key).length === 0) views.delete(key);
    }
  };

  const noteReason = (reason: FetchReason): void => {
    const current = pendingPlanReason;
    if (current?.kind === "query-changed" && reason.kind === "query-changed") {
      const facets = [...new Set([...current.facets, ...reason.facets])];
      pendingPlanReason = { kind: "query-changed", facets };
      return;
    }
    // A query change outranks a refresh/invalidate of the old key; otherwise the latest wins.
    if (current?.kind === "query-changed" && reason.kind !== "initial") return;
    pendingPlanReason = reason;
  };

  /**
   * The one way a request reaches the adapter: with a reason (INV-1), through the shared scheduler
   * (D-8) and tracked by the diagnostics. A failure is a result, never a rejection. The caller ends
   * it, for instance with `settleRequest`. `complete` may ask for more before the answer counts.
   */
  const track: FetchScheduler<TRow>["track"] = (init, send, signal, complete) => {
    const tracked = trackedRequest(init);
    diagnostics.beginRequest(tracked);
    let taskSignal: AbortSignal | undefined;
    const run = (s: AbortSignal) => send((taskSignal = s));
    const failed = (error: unknown): AdapterResult<never> => {
      // Dropped while queued (scroll-away, cancelOwner), or an adapter that throws on abort.
      if (
        error instanceof SchedulerCancelledError ||
        signal.aborted ||
        taskSignal?.aborted === true
      ) {
        return err(gridError("aborted", "Request cancelled."));
      }
      // An adapter that rejects (or throws) instead of returning an error result: a failed
      // request like any other, so the blocks fail and can be retried. It may have been the
      // network or a fault in the code of the adapter: nobody says.
      const message = error instanceof Error ? error.message : "The adapter request rejected.";
      return err(gridError("unknown", message, error));
    };
    const result = requestScheduler
      .schedule(run, { owner, priority: init.priority, signal, label: init.reason.kind })
      .then((answer) => {
        // What an odd answer makes throw here is a failed request too, not one that never ends.
        try {
          if (answer?.ok ? answer.value == null : !answer?.error) {
            return err(gridError("adapter", "Expected { ok, value } or { ok, error }."));
          }
          const whole = complete ? complete(answer) : answer;
          return whole instanceof Promise ? whole.catch(failed) : whole;
        } catch (error) {
          return failed(error);
        }
      }, failed);
    return { request: tracked, result };
  };

  const aux: AuxRequest = async (op, priority, signal, run) => {
    let taskSignal: AbortSignal | undefined;
    const queryKey = query.rowKey();
    const reason: FetchReason = { kind: "aux", op };
    const { request: tracked, result } = track(
      { reason, queryKey, scope: "root", block: null, priority, dedupeKey: `${queryKey}|${op}` },
      (s) => run((taskSignal = s), reason),
      signal,
    );
    let answer = await result;
    // Stopped meanwhile: an adapter that ignores the abort must not be heard.
    if (taskSignal?.aborted) answer = err(gridError("aborted", "Request cancelled."));
    diagnostics.endRequest(tracked, outcomeOf(answer));
    return answer;
  };

  /** The number of items a page is part of, when it is exact; `expected` when it does not say. */
  const exactCount = (response: GetRowsResponse<TRow>, expected?: number): number | undefined =>
    ctx.capabilities().totalCount === "exact" ? (countOf(response) ?? expected) : undefined;

  let askedFor: Query<TRow> | undefined;
  /** Requests rows or groups; a page that a server cut short inside a block is completed. */
  const request: FetchScheduler<TRow>["request"] = (init, rowQuery, signal, opts) => {
    const { reason } = init;
    const { groupPath: path, blockSize, expectedCount, fields = [] } = opts ?? {};
    const { range } = rowQuery;
    const askRest = async (rest: Range): Promise<GetRowsResult<TRow>> => {
      const dedupeKey = `${init.dedupeKey}+${rest.limit}`;
      const more = request({ ...init, dedupeKey }, { ...rowQuery, range: rest }, signal, {
        groupPath: path,
        fields,
      });
      const result = await more.result;
      diagnostics.endRequest(more.request, outcomeOf(result));
      diagnostics.noteEvicted(dedupeKey);
      return result;
    };
    const wants = fields.length > 0 ? "grouped" : "flat";
    // Checked first: nothing is asked for because of an answer that is wrong. Lines of a row may have
    // an id twice. A page that a server cut short inside a block: one more request brings the rest of it.
    const whole = (
      answer: GetRowsResult<TRow>,
      of: Range = range,
    ): GetRowsResult<TRow> | Promise<GetRowsResult<TRow>> => {
      if (!answer.ok) return answer;
      const { kind } = answer.value;
      const problem =
        kind === wants
          ? listProblem(itemsOf(answer.value), ctx.getRowId, fields, !!opts?.send)
          : `Expected a "${wants}" answer, not "${textOf(kind)}".`;
      if (problem) return invalid(problem);
      if (blockSize === undefined) return answer;
      const count = exactCount(answer.value, expectedCount);
      if (!isCutShort(answer.value, of, count)) return answer;
      return completePage(answer.value, of, blockSize, count, askRest, !list && ctx.getRowId);
    };
    // While live changes wait, the list on screen is not the one of the server.
    const list =
      blockSize && ctx.deferred?.page(init, range, blockSize, opts!, whole, askRest, signal);
    const send = (s: AbortSignal): Promise<GetRowsResult<TRow>> => {
      opts?.onStart?.();
      if (opts?.send) return opts.send(s);
      const adapter = ctx.adapter();
      const of = list ? list.start() : range;
      const ranged = { ...rowQuery, range: of };
      if (init.scope === "root") askedFor = ranged; // the query of a group is not the one of the view
      return path && adapter.getGroupChildren
        ? // Its type says offsets; one with cursor pages gets a cursor.
          adapter.getGroupChildren({
            query: ranged,
            path,
            range: of as OffsetRange,
            signal: s,
            reason,
          })
        : adapter.getRows(ranged, { signal: s, reason });
    };
    return track(init, send, signal, list ? list.finish : whole);
  };

  /**
   * Ends an answered request for the diagnostics. True when the answer still applies (INV-3): the
   * grid is alive, the flight live, and neither the epoch nor the row key moved since.
   */
  const settleRequest = (issued: IssuedRequest, result: AdapterResult<unknown>): boolean => {
    const { tracked, epoch, viewKey, rangeKey, live } = issued;
    const end = (outcome: FetchOutcome): void => {
      if (tracked) diagnostics.endRequest(tracked, outcome);
    };
    const outcome = outcomeOf(result);
    if (deps.isDestroyed()) {
      end("cancelled");
      return false;
    }
    if (!live || epoch !== diagnostics.epoch() || viewKey !== query.rowKey()) {
      end(outcome === "aborted" ? outcome : "stale-dropped");
      ctx.events.diagnostic.emit({
        kind: "query-result-dropped-stale",
        details: { viewQueryKey: viewKey, rangeKey },
      });
      return false;
    }
    end(outcome);
    return true;
  };

  /** Frees blocks over the cap and notes them (refetchAfterEviction). */
  const evictBlocks = (): void => {
    for (const { key } of blockCache.evict()) noteRefetchable(key.queryKey, key.blockIndex);
  };

  /** The block is no longer up to date: fetching it again is not a duplicate (D-3). */
  const noteRefetchable = (viewKey: string, b: number, scope: BlockScope = "root"): void =>
    diagnostics.noteEvicted(`${viewKey}|${scope}|${b * geometry.blockSize}`);

  /** Marks the blocks `from`..`to` whose server offsets a live patch moved as stale. */
  const staleRange = (viewKey: string, from: number, to: number): boolean => {
    for (const { key } of blockCache.blocks(viewKey, "root")) {
      if (key.blockIndex >= from && key.blockIndex <= to) noteRefetchable(viewKey, key.blockIndex);
    }
    // The block `from` still starts where it did; the cursors after it point into moved rows.
    const { cursors } = viewOf(viewKey);
    for (const b of cursors.keys()) if (b > from) cursors.delete(b);
    return blockCache.markRangeStale(viewKey, "root", from, to);
  };

  /** After a shrink: drops what is cached past the end, so it is fetched again if the data grows. */
  const dropPastEnd = (viewKey: string): void => {
    // An estimate may be low, but it is never less than what was seen since the last refresh.
    const total = knownTotal(viewKey);
    if (total === undefined) return;
    const bs = geometry.blockSize;
    for (const { key, state, start, rows } of blockCache.blocks(viewKey, "root")) {
      const b = key.blockIndex;
      if (state === "loading" || (b + 1) * bs <= total) continue;
      if (b * bs >= total) {
        // An empty view keeps its empty first block: known to be empty, nothing to fetch.
        if (total === 0 && b === 0 && state === "ready") continue;
        blockCache.remove(key);
        noteRefetchable(viewKey, b);
      } else if (state === "stale" && start + rows.length > total) {
        blockCache.setRows(key, start, rows.slice(0, Math.max(0, total - start)));
      }
    }
  };

  // ─── Block flights ──────────────────────────────────────────────────────────────

  const flightDeps: FlightsDeps<TRow> = {
    ctx,
    query,
    request,
    blockSize: () => geometry.blockSize,
    settleRequest,
    noteRefetchable: (viewKey, scope, b) => noteRefetchable(viewKey, b, scope),
    idle: () => runQueuedRestart(),
  };
  const flights = createFlights<TRow>(flightDeps);
  const restarting = (): boolean =>
    flights.restarting(query.rowKey()) || deps.children?.()?.restarting() === true;
  /**
   * A refresh or an invalidate. While another one is being answered it waits for it, so a stream of
   * them faster than the server cannot keep the view from loading (D-P3-12).
   */
  const restart = (run: () => void, paced = false): void => {
    // One that can run now takes the place of one that waited: it reads everything (D-P3-37). So does
    // one that waits only for an answer: a live patch does not take its place.
    if (paced && queuedRestart && !isPaced) return;
    queuedRestart = run;
    isPaced = paced;
    runQueuedRestart();
  };
  /** The one that waits, if it can run now. The first list of a view lands before a read for a patch. */
  const dueRestart = (): (() => void) | undefined =>
    restarting() ||
    (isPaced && (cancelSecond || (flights.all.size > 0 && !deps.groups().hasRoot())))
      ? undefined
      : queuedRestart;
  /** Runs what arrived during the last refresh or invalidate, once that one is done. */
  const runQueuedRestart = (): boolean => {
    const run = dueRestart();
    if (!run) {
      checkSettled();
      return false;
    }
    queuedRestart = undefined;
    run();
    return true;
  };

  const checkSettled = (): void => {
    if (pendingPlanReason || cancelGroupedPublish || restarting()) return;
    ctx.deferred?.settled();
    ctx.settled?.();
  };

  /** After blocks landed: evict, project, publish, and plan again when the total changed. */
  const finishLanding = (viewKey: string, reason: FetchReason): void => {
    evictBlocks();
    dropPastEnd(viewKey);
    pruneOldKeys(viewKey);
    retryAttempt = 0;
    publishRows(() => {
      // INV-15: an off-window success does not clear a window that failed with nothing on screen.
      if (!windowFailedWithoutRows(viewKey)) {
        noteSuccess(viewKey);
        syncWindowError(viewKey);
      }
      projection.republish();
    });
    const total = knownTotal(viewKey);
    // The total moved: the window may cover rows it did not before. Plans fetch missing blocks only.
    const moved = plannedTotal !== undefined && plannedTotal !== total;
    // Rows that landed above the window can have others under them, and those they took the place of too:
    // with nothing on screen that keeps its place, the window is over other rows than the plan was for.
    const shifted =
      plannedTotal !== undefined && plannedRows !== projection.scrollExtent(store.getSnapshot());
    if (isRestart(reason) && (moved || grows())) noteReason(reason);
    // A view that grows may need the next page, or a cursor walk its next step. That goes out before
    // a refresh that waits for this one.
    if (grows()) planAndFetch();
    else if (moved || shifted) schedulePlan();
    runQueuedRestart();
  };

  /**
   * Issues one request for `count` contiguous blocks (D-7 amended) and splits the response back
   * into blocks. Each block applies only while loading at the request's epoch (INV-3).
   */
  const issueBlocks = (
    run: BlockRun,
    reason: FetchReason,
    o: { onApplied?: () => void; landing?: Set<Flight> } = {},
  ): void => {
    const bs = geometry.blockSize;
    const viewKey = query.rowKey();
    const rangeOf = ({ first, count }: Flight): Range =>
      pageRange(ctx.capabilities(), first * bs, count * bs, viewOf(viewKey).cursors.get(first));
    flights.issue({
      cache: blockCache,
      scope: "root",
      run,
      reason,
      landing: o.landing,
      landed: () => finishLanding(viewKey, reason),
      query: (flight) => query.toQuery(rangeOf(flight)),
      options: { blockSize: bs },
      fail(flight, error) {
        failedRuns.push({ first: flight.first, count: flight.count });
        // INV-15: the error belongs to these blocks. A failed revalidation keeps its rows.
        for (const b of blocksOf(flight)) {
          blockCache.reject(blockKey(viewKey, b), flight.epoch, error);
        }
        // Before the first plan the request itself is the window.
        lastVisible ??= blocksOf(flight);
        if (windowFailedWithoutRows(viewKey)) noteFailure(viewKey, error);
        else {
          syncWindowError(viewKey);
          projection.republish(); // the slots of these blocks no longer load
        }
      },
      apply(flight, response) {
        if (response.kind !== "flat") return;
        notePinned(viewKey, response);
        const rows = response.rows.map(withPatches(flight, ctx.getRowId));
        const range = rangeOf(flight);
        const offset = flight.first * bs;
        const cutShort = isCutShort(response, range, exactCount(response));
        const view = viewOf(viewKey);
        const { nextCursor } = response;
        const { dirty, first, count } = flight;
        if (dirty && view.asOf === 0) view.miscounted = true;
        notePage(view, {
          issued: flight.issued,
          offset,
          got: rows.length,
          limit: range.limit,
          last: isCursor() ? nextCursor === undefined : rows.length < range.limit,
          count: response.totalCount,
          exact: !grows() && ctx.capabilities().totalCount === "exact",
        });
        if (view.asOf === flight.issued && flight.issued > (view.doubt ?? 0)) delete view.doubt;
        if (view.asOf === flight.issued && !dirty) view.miscounted = false;
        if (nextCursor !== undefined) {
          view.cursors.set(flight.first + Math.floor(rows.length / bs), nextCursor);
        }
        rememberPainted(rows.map(ctx.getRowId));
        deps.rowsLanded?.(rows, undefined, offset);
        blocksOf(flight).forEach((b, i) => {
          const key = blockKey(viewKey, b);
          // A capped page did not reach this block: it is asked again.
          if (cutShort && (i + 1) * bs > rows.length) {
            blockCache.abort(key);
            schedulePlan();
            return;
          }
          const own = blockCache.get(key);
          if (own?.state !== "loading" || own.epoch !== flight.epoch) return; // INV-3
          const slice = rows.slice(i * bs, (i + 1) * bs);
          const landing = new Set(slice.map(ctx.getRowId));
          makeRoom(blockCache, viewKey, own, b * bs, (b + 1) * bs, landing);
          blockCache.resolve(key, flight.epoch, slice, b * bs);
        });
        // More blocks than are kept: the ones farthest down go first.
        blockCache.touch(
          blocksOf(flight)
            .reverse()
            .map((b) => blockKey(viewKey, b)),
        );
        if (dirty) {
          staleRange(viewKey, Math.max(first, dirty.from), Math.min(first + count - 1, dirty.to));
          // An end that this answer told was read before those inserts and deletes too.
          if (view.told === flight.issued && dirty.to === Infinity) shiftExtent(view, 0);
          noteReason({ kind: "invalidate", source: "row" });
          schedulePlan();
        } else for (const b of blocksOf(flight)) restartedBlocks.delete(b);
        o.onApplied?.();
      },
    });
  };

  let cancelCount: (() => void) | undefined;
  /** One request for the count, once no row came or went for a while: not one per change. */
  const countWhenQuiet = (viewKey: string): void => {
    cancelCount?.();
    cancelCount = tasks.after(COUNT_QUIET_MS, () => {
      const [block = 0] = lastVisible ?? [];
      if (query.rowKey() !== viewKey || !viewOf(viewKey).miscounted) return;
      // One that was sent before the last change cannot tell.
      if ([...flights.all].length > 0) return countWhenQuiet(viewKey);
      if (!staleRange(viewKey, block, block)) return;
      noteReason({ kind: "invalidate", source: "row" });
      schedulePlan();
    });
  };

  /**
   * A live insert, delete or move on a flat view. The loaded rows change in place; every
   * block whose server offsets moved is stale and the window's are fetched again. A request in
   * flight for such a block may answer with rows from before the patch: it is restarted once, and
   * after that it lands and is fetched again.
   */
  const applyStructural = (patch: StructuralPatch<TRow>) => {
    const viewKey = query.rowKey();
    const view = viewOf(viewKey);
    outdateViews((key) => key === viewKey);
    const edit = applyPatchInPlace(blockCache, viewKey, patch);
    const range = patchedRange(patch);
    const from = Math.min(range.from, edit.at ?? Infinity);
    // Past what a view that grows has read, a row is not known to it yet. A row deleted past the end
    // is one that the answer which told the end had left out already.
    const total = knownTotal(viewKey);
    if (patch.kind !== "row-move") {
      view.doubt = flights.stamp();
      const counted =
        patch.kind === "row-delete"
          ? patch.index < (total ?? view.reached)
          : total !== undefined || patch.index <= view.reached;
      // An answer brought the change already. It may have been a full page, which tells no new end.
      if (edit.total === 0) shiftExtent(view, from);
      else if (counted && hasData()) shiftExtent(view, from, edit.total, flights.stamp());
      if (view.miscounted) countWhenQuiet(viewKey);
    }
    recheck();
    // A cursor block starts where the one before it ended, so all that follow moved with it.
    const to = isCursor() ? Infinity : Math.max(range.to, edit.at ?? 0);
    const bs = geometry.blockSize;
    const fromBlock = Math.floor(from / bs);
    const toBlock = Math.floor(to / bs);
    const drop: Flight[] = [];
    let affected = false;
    // Without an answer there is no count to correct, and nobody can tell whether the one on its way has
    // the change: every request is out of date then, wherever the change is.
    const isCountOpen = patch.kind !== "row-move" && !hasData();
    for (const flight of flights.all) {
      const last = flight.first + flight.count - 1;
      if (flight.viewKey !== viewKey) continue;
      if (!isCountOpen && (last < fromBlock || flight.first > toBlock)) continue;
      affected = true;
      if (blocksOf(flight).some((b) => restartedBlocks.has(b))) {
        flight.dirty = {
          from: Math.min(fromBlock, last, flight.dirty?.from ?? last),
          to: Math.max(toBlock, flight.first, flight.dirty?.to ?? 0),
        };
      } else drop.push(flight);
    }
    for (const flight of drop) for (const b of blocksOf(flight)) restartedBlocks.add(b);
    flights.drop(drop);
    if (staleRange(viewKey, fromBlock, toBlock)) affected = true;
    if (affected) noteReason({ kind: "invalidate", source: "row", detail: patch.kind });
    schedulePlan();
    return {
      invalidatedRangeKeys: edit.block !== undefined ? [`offset|${edit.block * bs}|${bs}`] : [],
    };
  };

  /**
   * A value patch. The loaded row changes in place. A request that reached the server may have read
   * the row before the change, so its answer gets the patch as well (D-P3-23), also one for the rows of
   * a group: no request is needed, however fast patches come.
   */
  const sentBefore = (): Flight[] =>
    [...flights.all].filter(({ started, viewKey }) => started && viewKey === query.rowKey());
  const patchRow: FetchScheduler<TRow>["patchRow"] = (source, patch) => {
    const { rowId } = source;
    const current = query.rowKey();
    // The row may match another query now, or none. The current view keeps it until it is read again.
    outdateViews(
      (viewKey, { names }) => viewKey === current || !namedBy(source, names, blockCache.row),
    );
    const read = sentBefore();
    for (const { patched } of read) patched.set(rowId, addLate(patched.get(rowId), source));
    const awaited = read.length > 0;
    const at = cache.locate(rowId).at(-1);
    if (!at) return { row: undefined, awaited };
    const row = patch(at.block.rows[at.index]!);
    // A row with another id is not written: the one that is there keeps its place until the next answer.
    blockCache.writeRow(rowId, row);
    return { row, awaited };
  };

  /**
   * INV-15: the grid-level `error` state only when every visible block failed and nothing is on
   * screen for them (no revalidated rows, no `lastGood` of the previous key).
   */
  const windowFailedWithoutRows = (viewKey: string): boolean =>
    allFailed((lastVisible ?? []).map((b) => blockCache.get(blockKey(viewKey, b)))) &&
    blockCache.displayKey() === viewKey &&
    !showsLastGood();
  const showsLastGood = (): boolean => {
    const { queryState } = store.getSnapshot();
    return queryState.kind === "refreshing" && queryState.lastGood !== undefined;
  };

  /** The first error among the visible blocks (the inline "Try again" row), if any. */
  const windowErrorOf = (viewKey: string): GridError | undefined =>
    firstError(
      [...(lastVisible ?? []), ...lastLeading].map((b) => blockCache.get(blockKey(viewKey, b))),
    );

  /** Publishes (or clears) `queryState.blockError` for the window; no-op when unchanged. */
  const syncWindowError = (viewKey: string): void =>
    store.dispatch({
      kind: "block-error",
      viewQueryKey: viewKey,
      error: windowErrorOf(viewKey),
    });

  /** Velocity (rows/s). A scroll after more than settleMs of quiet is a new gesture (a jump). */
  const trackVelocity = (snap: GridSnapshot<TRow>, scrollDelta: number): void => {
    const now = ctx.scheduler.now();
    if (scrollDelta !== 0) {
      const dt = lastScrollAt === undefined ? 0 : now - lastScrollAt;
      const rowsMoved = Math.abs(scrollDelta) / Math.max(1, snap.viewport.rowHeight);
      if (dt > 0 && dt <= policy.settleMs) {
        const current = (rowsMoved / dt) * 1000;
        // The first frame of a scroll says little by itself.
        const weight = velocity === 0 ? 0.5 : dt / (dt + VELOCITY_WINDOW_MS);
        velocity += (current - velocity) * weight;
      } else velocity = 0;
      lastScrollAt = now;
    } else if (lastScrollAt !== undefined && now - lastScrollAt >= policy.settleMs) {
      velocity = 0;
    }
  };

  /**
   * A fling starts above `flingVelocity` and lasts until the speed drops below half of it or the
   * scroll stops. Speed is measured per frame: with one limit for both, a single slow frame in a
   * scroll near it would send a request, and the count would depend on the machine.
   */
  let inFling = false;
  const isFling = (): boolean => (inFling = velocity > policy.flingVelocity / (inFling ? 2 : 1));

  const armSettle = (): void => {
    cancelSettle?.();
    cancelSettle = tasks.after(policy.settleMs, () => {
      velocity = 0;
      schedulePlan();
    });
  };

  /**
   * True when this plan waits for a fling to settle (one timer, re-armed per scroll). Only
   * scrolling, and live patches during it, can wait. A query change, refresh, retry or invalidate
   * is fetched now, for the position the user is at.
   */
  const waitsForFling = (
    snap: GridSnapshot<TRow>,
    reason: FetchReason,
    scrollDelta: number,
  ): boolean => {
    trackVelocity(snap, scrollDelta);
    if (reason.kind !== "window" && !(reason.kind === "invalidate" && reason.source === "row")) {
      velocity = 0;
      cancelSettle?.();
    }
    if (!isFling()) return false;
    if (reason.kind !== "window") noteReason(reason);
    armSettle();
    return true;
  };

  /** Block-aligned plan (flat views): demand, prefetch, read-ahead, abort, fling. */
  const planBlocks = (
    snap: GridSnapshot<TRow>,
    viewKey: string,
    planReason: FetchReason,
    scrollDelta: number,
  ): boolean => {
    const bs = geometry.blockSize;
    const stateOf = (b: number): BlockState => blockCache.stateOf(blockKey(viewKey, b));
    // The current key even when nothing is fetched (an undone query change shows its cached rows).
    blockCache.setQueryKey(viewKey);
    const view = viewOf(viewKey);
    const total = knownTotal(viewKey);
    plannedTotal = total;
    // Only the window looks past an estimate: reading ahead ends there.
    const blockCount = total && Math.ceil(knownEnd(view)! / bs);
    // Before a new random-access view has a count: enough rows for the first visible request.
    const totalRows = projection.scrollExtent(snap, { provisional: true });
    plannedRows = totalRows;
    // Without a count there is nowhere to jump to yet: a view that grows starts at its top.
    const fresh = grows() && view.reached === 0;
    const at = fresh ? { ...snap.viewport, scrollTop: 0 } : snap.viewport;
    const w = viewport.planRange(at, totalRows, policy.overscanRows);
    const windowBlocks = (first: number, last: number): readonly number[] => {
      // The window reaches an end that is only a guess: the block that settles it is read, once
      // (D-P3-30). Its answer sees the end, or moves the guess.
      const settles = last + 1 >= view.guess!;
      const blocks = blocksForWindow({
        first,
        // A list without a count goes on behind its last row.
        last: settles ? Math.min(view.guess!, (view.empty ?? Infinity) - 1) : last + +grows(),
        overscanRows: 0,
        blockSize: bs,
        totalCount: settles ? undefined : total,
      });
      const b = blocks.at(-1)!;
      if (settles && stateOf(b) === "ready") staleRange(viewKey, b, b);
      return blocks;
    };
    const pinned = windowBlocks(w.firstIndex, w.lastIndex);
    const visible = windowBlocks(w.firstVisibleIndex, w.lastVisibleIndex);

    const flinging = waitsForFling(snap, planReason, scrollDelta);
    const sequential =
      planReason.kind === "window" && planReason.direction !== "jump" && scrollDelta !== 0;
    const direction: PrefetchDirection = !sequential ? "none" : scrollDelta > 0 ? "down" : "up";
    // Speed-scaled, but level at half a request until the speed asks for more than a whole one: in
    // that range the position alone decides when the next request goes out.
    const bySpeed = Math.ceil((velocity * READ_AHEAD_SECONDS) / bs);
    const perRequest = geometry.maxBlocksPerRequest;
    const prefetchCount = Math.max(
      policy.prefetchBlocks,
      bySpeed > perRequest ? bySpeed : Math.min(bySpeed, Math.ceil(perRequest / 2)),
    );
    const spot = `${pinned} ${visible} ${blockCache.structure()}${direction}${prefetchCount}`;
    if (
      sequential &&
      calm?.spot === spot &&
      !flinging &&
      flights.all.size === 0 &&
      calm.blocks.every((block) => block?.state === "ready")
    ) {
      ctx.deferred?.stops(w, true);
      return false;
    }

    lastVisible = visible;
    const canStart = (b: number): boolean => b === 0 || view.cursors.has(b);
    lastLeading = isCursor()
      ? leadingTo(visible, (b) => isRequestable(stateOf(b), false), canStart)
      : [];
    const pinnedKeys = pinned.map(flatBlock);
    blockCache.pin(pinnedKeys);
    // LRU touch on projection: the window's blocks are the projected ones.
    blockCache.touch(pinnedKeys);
    const withAhead = (n: number): readonly number[] => [
      ...pinned,
      ...prefetchBlocksIn(pinned, direction, n, blockCount),
    ];
    calm = { spot, blocks: withAhead(prefetchCount).map((b) => blockCache.get(flatBlock(b))) };

    // Abort / drop requests whose blocks all left window + overscan + prefetch + keepAlive. A request
    // further ahead was sent at a higher speed: the scroll still gets there.
    const keep = new Set(
      keepAliveSet(withAhead(prefetchCount + perRequest), policy.keepAliveBlocks, blockCount),
    );
    // A cursor walk is kept as long as it leads to the window.
    const target = isCursor() ? Math.max(...keep) : -1;
    const gone = [...flights.all].filter(
      (f) => f.first > target && !blocksOf(f).some((b) => keep.has(b)),
    );
    flights.drop(gone);
    // The refresh that another one was waiting for scrolled away: that one runs now.
    if (gone.length > 0 && runQueuedRestart()) return false;

    // Fling: nothing is fetched until the velocity settles.
    if (flinging) return false;
    if (ctx.deferred?.stops(w, scrollDelta !== 0)) return false;
    syncWindowError(viewKey);

    // A retry covers every block that failed in the same request as a block of the window.
    const retried = new Set<number>();
    if (retryPending) {
      const failed = (b: number): boolean => stateOf(b) === "error";
      const inWindow = new Set(pinned.filter(failed));
      failedRuns = failedRuns.filter((run) => {
        const blocks = blocksOf(run).filter(failed);
        if (!blocks.some((b) => inWindow.has(b))) return blocks.length > 0;
        for (const b of blocks) retried.add(b);
        return false;
      });
    }
    const isMissing = (b: number): boolean => isRequestable(stateOf(b), retryPending);
    let wanted = ascending([...pinned, ...retried]);
    if (isCursor()) {
      const walk = walkCursors(wanted, isMissing, (b) => stateOf(b) === "ready", canStart);
      if (walk.reread) blockCache.markRangeStale(viewKey, "root", walk.reread.from, walk.reread.to);
      wanted = [...walk.blocks];
    }
    let runs = planBlockRuns({
      pinned: wanted,
      visible,
      // A view that grows reads whole pages, whatever brought the user near its end.
      direction: direction === "none" && grows() ? "down" : direction,
      prefetchBlocks: direction === "none" ? 0 : prefetchCount,
      maxBlocksPerRequest: geometry.maxBlocksPerRequest,
      blockCount,
      isMissing,
    });
    if (isCursor()) runs = flights.all.size > 0 ? [] : firstStartable(runs, canStart);
    retryPending = false;
    const landing = new Set<Flight>();
    for (const run of runs) {
      issueBlocks(run, staleReason(run, stateOf, planReason) ?? planReason, { landing });
    }
    return runs.length > 0;
  };

  // ─── Grouped views (phase P4 a2): the window's group and row blocks ──────────
  let groupFetch: GroupFetch | undefined;
  const grouped = (): GroupFetch =>
    (groupFetch ??= createGroupFetch<TRow>({
      ctx,
      query,
      groups: deps.groups(),
      exactCount,
      flights,
      runQueuedRestart,
      noteRefetchable: (viewKey, scope, b) => noteRefetchable(viewKey, b, scope),
      geometry: () => geometry,
      keepAliveBlocks: policy.keepAliveBlocks,
      window() {
        const { initialRange } = options;
        const snap = viewport.withLive(store.getSnapshot());
        if (
          initialRange?.kind === "offset" &&
          !deps.groups().hasRoot() &&
          snap.viewport.scrollTop === 0
        ) {
          const firstIndex = initialRange.offset;
          const lastIndex = firstIndex + Math.max(1, initialRange.limit) - 1;
          return {
            firstIndex,
            lastIndex,
            firstVisibleIndex: firstIndex,
            lastVisibleIndex: lastIndex,
          };
        }
        const totalRows = projection.scrollExtent(snap, { provisional: true });
        return viewport.planRange(snap.viewport, totalRows, policy.overscanRows);
      },
      onRootResponse: (response) => {
        projection.setAdapterPinned(response);
        // Rows of the flat (or earlier) query this one replaced.
        blockCache.clear();
        views.clear();
      },
      beforeLanding: rememberPainted,
      isOld: ({ issued }) => issued < heard,
      landed(flight) {
        retryAttempt = 0;
        if (flights.all.size === 0) deps.groups().sweep();
        // The steps of a cursor walk belong to the refresh that began it: the next one waits.
        const walks = flight.restart && isCursor();
        const replaced = !walks && dueRestart() !== undefined;
        if (replaced || isFling()) {
          // The window is asked again right away, or the rows are passing by: only show them.
          grouped().seedInline();
          publishGrouped();
        } else {
          // Whatever the answer revealed (children of expanded groups) loads at once.
          const reason: FetchReason = walks ? restartReason : { kind: "window", direction: "down" };
          publishGroupedAfter(grouped().plan(reason, false));
        }
        runQueuedRestart();
      },
      failed() {
        publishGrouped();
        // Children that would have come with a list that failed are asked for by themselves (D-P3-36).
        schedulePlan();
      },
    }));

  /** A focus that sat on a placeholder moves to the row that landed there (E-45). */
  const focusLandedRow = (): void => {
    const focused = store.getSnapshot().focusedCell?.rowId;
    const index = focused === undefined ? undefined : deps.groups().indexOf(focused);
    const row = index === undefined ? undefined : deps.groups().rowAt(index);
    if (row !== undefined && row.rowId !== focused) deps.moveFocus(row.rowId);
  };

  let cancelGroupedPublish: (() => void) | undefined;
  const publishGrouped = (): void => {
    cancelGroupedPublish?.();
    cancelGroupedPublish = undefined;
    const viewKey = query.rowKey();
    const error = grouped().failedWithoutRows();
    if (error !== undefined && !showsLastGood()) {
      noteFailure(viewKey, error);
      viewport.publishPending();
      checkSettled();
      return;
    }
    const hasRoot = deps.groups().hasRoot();
    if (hasRoot && store.getSnapshot().queryState.kind !== "success") noteSuccess(viewKey);
    store.dispatch({
      kind: "block-error",
      viewQueryKey: viewKey,
      error: grouped().windowError(),
    });
    if (hasRoot) {
      focusLandedRow();
      publishRows(projection.republish);
    } else viewport.publishPending();
    checkSettled();
  };
  /**
   * Publishes now, or within a frame when rows on screen are still loading: an answer that comes
   * first is then published in one step, without a commit of placeholders before it.
   */
  const publishGroupedAfter = (outcome: ReturnType<GroupFetch["plan"]>): void => {
    if (outcome === "settled") publishGrouped();
    else cancelGroupedPublish ??= tasks.frame(publishGrouped);
  };

  /** Issue number of the last thing the adapter said that may change which rows a grouped view has. */
  let heard = 0;
  let restartReason: FetchReason = { kind: "invalidate", source: "adapter" };
  const planGrouped = (
    snap: GridSnapshot<TRow>,
    reason: FetchReason,
    scrollDelta: number,
  ): void => {
    if (isRestart(reason)) restartReason = reason;
    if (waitsForFling(snap, reason, scrollDelta)) {
      publishGrouped();
      return;
    }
    const retry = retryPending;
    retryPending = false;
    publishGroupedAfter(grouped().plan(reason, retry));
  };

  /** The view has had an answer, even if none of its rows are in the window (E-24). */
  const hasData = (): boolean => (views.get(query.rowKey())?.asOf ?? 0) > 0;

  /** No new fetches: project the cached visible range so the snapshot is up to date. */
  const publishCached = (snap: GridSnapshot<TRow>, viewKey: string): void => {
    const qs = snap.queryState;
    const stateKeyMatches = qs.kind !== "idle" && qs.viewQueryKey === viewKey;
    if (stateKeyMatches && hasData()) {
      // Already `success` for this key: nothing to transition (a new state object every frame
      // made every subscriber re-run and chrome re-render while scrolling).
      if (snap.queryState.kind !== "success") {
        // An undone query change: the reset dropped the pinned bands.
        const pinned = viewOf(viewKey).pinned;
        if (pinned) projection.setAdapterPinned({ kind: "flat", rows: [], ...pinned });
        publishRows(() => {
          noteSuccess(viewKey);
          projection.republish();
        });
      } else projection.republish();
    } else {
      viewport.publishPending();
    }
  };

  /** The user moved on: a block found out of date before may be found so again. */
  const recheck = (): void => {
    flights.renew();
    groupFetch?.renew();
    (query.isGrouped() ? deps.groups().tree().cache : blockCache).recheck();
  };

  let placedKey: string | undefined;
  /**
   * Another query starts at its top (§8.10.3). Not the first one, one that was undone before it was
   * asked for, or one that reads more of the same rows.
   */
  const placeQuery = (): void => {
    const key = query.rowKey();
    if (
      placedKey !== undefined &&
      placedKey !== key &&
      options.scrollOnQueryChange !== "keep" &&
      pendingPlanReason?.kind === "query-changed" &&
      pendingPlanReason.facets.some((f) => f !== "aggregations" && f !== "computedColumns")
    ) {
      viewport.toTop();
      lastPlannedScrollTop = 0;
    }
    placedKey = key;
  };

  const planAndFetch = (): void => {
    if (!ctx.isLive()) return;
    placeQuery();
    cancelPlan(); // this plan covers whatever else was scheduled
    if (pendingPlanReason?.kind === "query-changed" && !queryPlannedThisFrame) {
      queryPlannedThisFrame = true;
      tasks.frame(() => {
        queryPlannedThisFrame = false;
      });
    }
    const snap = viewport.withLive(store.getSnapshot());

    // FetchReason for every request of this plan (INV-1).
    const scrollTop = snap.viewport.scrollTop;
    const scrollDelta = scrollTop - lastPlannedScrollTop;
    lastPlannedScrollTop = scrollTop;
    if (scrollDelta !== 0) recheck();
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

    const viewKey = query.rowKey();
    if (query.isGrouped()) {
      planGrouped(snap, planReason, scrollDelta);
      return;
    }
    if (planBlocks(snap, viewKey, planReason, scrollDelta)) {
      // Read-ahead or a revalidation is in flight and the visible rows are here: show them now.
      const loaded = (b: number): boolean =>
        (blockCache.get(blockKey(viewKey, b))?.rows.length ?? 0) > 0;
      if (lastVisible?.length && lastVisible.every(loaded)) publishCached(snap, viewKey);
      else viewport.publishPending();
      return;
    }
    // INV-15: a window whose blocks all failed, with nothing on screen, is the grid error.
    const failed = windowFailedWithoutRows(viewKey) ? windowErrorOf(viewKey) : undefined;
    if (failed !== undefined) {
      noteFailure(viewKey, failed);
      viewport.publishPending();
      return;
    }
    publishCached(snap, viewKey);
    syncWindowError(viewKey);
  };

  const runPlan = (): void => {
    deps.applyHeard?.();
    planAndFetch();
    checkSettled();
  };
  const schedulePlan = (scrolled?: boolean): void => {
    if (!scrolled) calm = undefined;
    if (!ctx.isLive()) return;
    if (pendingPlanCancel) return;
    pendingPlanCancel = tasks.frame(runPlan);
  };
  const cancelPlan = (): void => {
    pendingPlanCancel?.();
    pendingPlanCancel = undefined;
    pendingQueryPlanCancel?.();
    pendingQueryPlanCancel = undefined;
  };
  /**
   * A query change plans at the end of the task that made it, so a response available in the same
   * task is published before the browser paints. The plan frame stays armed: whichever comes first
   * runs the one plan and cancels the other.
   */
  const scheduleQueryPlan = (): void => {
    schedulePlan();
    if (!ctx.isLive() || startPending || queryPlannedThisFrame || pendingQueryPlanCancel) return;
    pendingQueryPlanCancel = tasks.microtask(runPlan);
  };

  const initial = (): void => {
    if (!ctx.isLive()) return;
    placeQuery();
    viewport.publishPending(); // a scroll made while the grid was stopped
    const reason = firstFetchReason;
    firstFetchReason = { kind: "initial" };
    if (query.isGrouped()) {
      noteReason(reason);
      planAndFetch();
      return;
    }
    // Block-aligned first request: the blocks of the initial range, up to one maximum page.
    const bs = geometry.blockSize;
    const viewKey = query.rowKey();
    const { initialRange } = options;
    const offset = initialRange?.kind === "offset" && !isCursor() ? initialRange.offset : 0;
    const limit = Math.max(1, initialRange?.limit ?? maxRowsPerRequest);
    const cursor = initialRange?.kind === "cursor" ? initialRange.cursor : undefined;
    if (cursor !== undefined && isCursor()) viewOf(viewKey).cursors.set(0, cursor);
    const first = Math.floor(offset / bs);
    const last = Math.floor((offset + limit - 1) / bs);
    const count = Math.min(geometry.maxBlocksPerRequest, last - first + 1);
    // An answer with more blocks than are kept must not cost the ones on screen.
    const { viewport: size } = store.getSnapshot();
    const seen = Math.ceil(size.containerHeight / size.rowHeight) + policy.overscanRows;
    blockCache.pin(
      blocksForWindow({ first: offset, last: offset + seen, overscanRows: 0, blockSize: bs }).map(
        flatBlock,
      ),
    );
    issueBlocks({ first, count, priority: "visible" }, reason, { onApplied: schedulePlan });
  };

  /** Drops what belongs to the window and the requests of before a reset, stop or adapter swap. */
  const forgetWindow = (): void => {
    lastVisible = calm = undefined;
    lastLeading = [];
    plannedTotal = undefined;
    queuedRestart = undefined;
    failedRuns = [];
    restartedBlocks.clear();
  };

  const reset = (kind: ResetKind): void => {
    const viewKey = query.rowKey();
    rememberPainted();
    if (kind !== "adapter-swap") flights.abortAll();
    forgetWindow();
    if (kind === "adapter-swap") views.clear();
    // An invalidated grouped view keeps its rows and counts until the new ones land.
    if (kind !== "invalidate") groupFetch?.reset();
    if (kind === "invalidate") markStale();
    if (kind === "refresh") {
      blockCache.clear(viewKey);
      views.delete(viewKey);
    }
    if (kind === "query") {
      cancelPlan();
      cancelSecond?.(); // the first change of another view is read at once
      cancelSecond = undefined;
      // What is known of a view lives and dies with its cached rows.
      if (blockCache.blocks(viewKey, "root").length === 0) views.delete(viewKey);
      // An adapter tells of changes to the query it was asked for last. When that one is undone before
      // its answer, the rows kept for this one may have missed some: they are read again (D-P3-35).
      if (ctx.adapter().subscribe && !query.shows(askedFor)) outdateViews((key) => key !== viewKey);
    }
  };

  /**
   * Every cached flat view, or all but the current one, has to be read again: the rows of an earlier
   * query are kept for an undone change, and a refresh or a moved row concerns them as well.
   */
  const outdateViews = (
    keeps: (viewKey: string, view: FlatView<TRow>) => boolean = () => false,
  ): void => {
    for (const [viewKey, view] of views) {
      if (keeps(viewKey, view)) continue;
      blockCache.markAllStale(viewKey);
      // The end is read again too: a shrink (E-24) must not be held up by the old one.
      reopenExtent(view);
      view.cursors.clear();
      view.doubt = flights.stamp();
      // An empty view has no window: its first block is where the end is looked for.
      if (knownTotal(viewKey) === 0) view.guess = 0;
    }
  };

  /** Marks what is loaded stale and keeps it on screen (D-27, D-P3-20). */
  const markStale = (): void => {
    groupFetch?.outdate();
    deps.children?.()?.outdate();
    if (query.isGrouped()) deps.groups().revalidate();
    outdateViews();
  };
  /** Stale-while-revalidate (D-27): rows stay; in-flight responses of the old epoch drop. */
  const revalidate = (): void => {
    flights.abortAll();
    markStale();
    if (!query.isGrouped()) syncWindowError(query.rowKey());
  };

  return {
    cache,
    blockCache,
    blockGeometry: () => geometry,
    flightDeps,
    passing: () => inFling,
    shifted: (delta) => void (lastPlannedScrollTop += delta),
    noteReason,
    demand(reason, scrolled) {
      if (reason !== undefined) {
        flights.renew();
        noteReason(reason);
      }
      if (pendingPlanReason?.kind === "query-changed") scheduleQueryPlan();
      else schedulePlan(scrolled);
    },
    initial,
    track,
    request,
    aux,
    totals() {
      const viewKey = query.rowKey();
      return { known: knownTotal(viewKey), reached: views.get(viewKey)?.reached ?? 0 };
    },
    hasData,
    patchRow,
    applyStructural,
    patchGroup(patch) {
      for (const { regrouped } of sentBefore()) {
        regrouped.set(patch.pathKey, { ...regrouped.get(patch.pathKey), ...patch });
      }
    },
    dropPaced() {
      const had = isPaced && queuedRestart !== undefined;
      if (had) queuedRestart = undefined;
      return had;
    },
    outdateViews: () => outdateViews(),
    askedFor: () => askedFor,
    askAgain() {
      flights.drop([...flights.all]);
      schedulePlan();
    },
    announced(patch) {
      if (patch && !ctx.named(patch, true)) return;
      heard = flights.stamp();
      const view = views.get(query.rowKey());
      if (view) view.doubt = heard;
    },
    groupedTotal: () => groupFetch?.totalCount(),
    matches() {
      const view = viewOf(query.rowKey());
      let count = knownEnd(view);
      // An estimate is never less than what is loaded: a refresh keeps an older row right behind it.
      if (count !== undefined && ctx.capabilities().totalCount === "approximate") {
        const last = cache.blocks().at(-1);
        if (last) count = Math.max(count, last.start + last.rows.length);
      }
      return { count, sure: view.doubt === undefined };
    },
    isOutdated: () => queuedRestart !== undefined,
    expansionChanged(kind) {
      // Without groups there is nothing to show or load: the expansion waits for a `groupBy`.
      if (!query.isGrouped()) return;
      // Not running (INV-2): show the expansion; start() loads it. A pending plan loads it too.
      if (!ctx.isLive() || pendingPlanCancel || kind === "bulk") {
        if (deps.groups().hasRoot()) projection.republish();
      }
      if (!ctx.isLive() || pendingPlanCancel) return;
      recheck();
      publishGroupedAfter(grouped().plan({ kind: "window", direction: "down" }, false));
    },
    invalidate(reason, source = "adapter", paced) {
      restart(() => {
        if (paced) {
          cancelSecond = tasks.after(REGROUP_MS, () => {
            cancelSecond = undefined;
            runQueuedRestart();
          });
        }
        diagnostics.bumpEpoch();
        const detail = reason !== undefined ? { detail: reason } : {};
        noteReason({ kind: "invalidate", source, ...detail });
        deps.resetForRefetch("invalidate");
        schedulePlan();
      }, paced);
    },
    refresh(mode = "reset", reason = { kind: "refresh", mode, source: "api" }) {
      const run = (): void => {
        diagnostics.bumpEpoch();
        noteReason(reason);
        retryPending = false;
        if (reason.kind === "refresh") deps.children?.()?.refreshed?.();
        if (mode === "revalidate") revalidate();
        else deps.resetForRefetch("refresh");
        schedulePlan();
      };
      if (mode === "revalidate") restart(run);
      else run();
    },
    retry() {
      retryAttempt += 1;
      retryPending = true;
      flights.renew();
      const of: FetchReason = { kind: "window", direction: "down" };
      noteReason({ kind: "retry", attempt: retryAttempt, of });
      schedulePlan();
    },
    halt() {
      tasks.cancelAll();
      if (cancelGroupedPublish !== undefined) {
        cancelGroupedPublish = undefined;
        if (!deps.isDestroyed() && deps.groups().hasRoot()) projection.republish();
      }
      retryPending = false;
      cancelPlan();
      queryPlannedThisFrame = false;
      startPending = false;
      cancelSecond = undefined;
      velocity = 0;
      lastScrollAt = undefined;
      // The next start reads the window again when a refresh was still waiting, and when the
      // adapter sends live patches: none are heard while the grid is stopped.
      const missed = queuedRestart !== undefined || ctx.adapter().subscribe !== undefined;
      if (missed && !deps.isDestroyed()) markStale();
      flights.abortAll();
      forgetWindow();
      requestScheduler.cancelOwner(owner);
    },
    start() {
      startPending = true;
      tasks.frame(() => {
        startPending = false;
        const loaded = query.isGrouped()
          ? deps.groups().hasRoot()
          : blockCache.blocks(query.rowKey()).length > 0;
        if (loaded) runPlan();
        else initial();
      });
    },
    swapAdapter(capabilities) {
      firstFetchReason = { kind: "adapter-swap" };
      pendingPlanReason = undefined; // it was about the rows of the other adapter
      geometry = geometryFor(capabilities);
      blockCache.clear();
    },
    reset,
  };
};
