/**
 * Fetch scheduler (phase v2-01 §1 `fetch/fetch-scheduler.ts`, stream b2; master plan §6.4(a)).
 *
 * Owns the row cache (behind `BlockCacheView`), the in-flight root requests, the plan reason,
 * the total tracking and the only `adapter.getRows` call site for rows (`request`, INV-1).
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
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, type AdapterResult, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import { trackedRequest } from "../diagnostics/diagnostics";
import type { FetchOutcome, FetchReason } from "../diagnostics/fetch-reason";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { StateEvent } from "../grid/grid-state-machine";
import type {
  FetchScheduler,
  GridContext,
  QueryController,
  ResetKind,
  TaskScope,
} from "../grid/internal/seams";
import { canonicalizeRange } from "../grid/query-key";
import { planIncremental, selectPlanner, type PlannerMode } from "../grid/range-planner";
import { createRowCache, type RowCache } from "../grid/row-cache";
import type { Patch } from "../live/patch";
import type { LegacyProjection } from "../projection/projection";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { ViewportController } from "../virtualizer/viewport-controller";
import { createBlockCacheView } from "./block-cache-view";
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
  singleRequest,
  staleReason,
  type BlockRun,
  type Flight,
  type IssuedRequest,
} from "./flights";
import { createGroupFetch, type GroupFetch } from "./group-fetch";
import { applyPatchInPlace, makeRoom, patchedRange } from "./block-rows";
import {
  createRequestScheduler,
  SchedulerCancelledError,
  type FetchPriority,
  type RequestScheduler,
} from "./request-scheduler";
import { completePage, countOf, isCutShort } from "./short-page";

export interface FetchSchedulerOptions {
  readonly maxRowsPerRequest: number;
  readonly maxLoadedRows?: number | undefined;
  readonly prefetchRows: number;
  readonly initialRange?: Range | undefined;
  /** Resolved block cache policy (§7.3). `blockSize` is capped at the maximum page per adapter. */
  readonly blockPolicy: BlockCachePolicy;
  /** App-shared scheduler (D-8); default a private one with `blockPolicy.maxConcurrent`. */
  readonly requestScheduler?: RequestScheduler | undefined;
}

/**
 * Seconds of scroll the read-ahead covers (speed-scaled prefetch, D-7 amended): at v rows/s the
 * policy prefetches `ceil(v * READ_AHEAD_SECONDS / blockSize)` blocks, at least `prefetchBlocks`.
 */
export const READ_AHEAD_SECONDS = 0.3;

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

const PRIORITY_ORDER: readonly FetchPriority[] = ["visible", "overscan", "prefetch"];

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
  const wanted = [...new Set([...pinned, ...prefetch])].sort((a, b) => a - b);
  const needed = wanted.filter(isMissing);
  if (needed.length === 0) return [];
  const runs: { first: number; last: number }[] = [];
  for (const b of needed) {
    const run = runs.at(-1);
    if (run && run.last === b - 1) run.last = b;
    else runs.push({ first: b, last: b });
  }
  // Read-ahead fills one request on a sequential scroll.
  if (direction === "down") {
    const lead = runs.at(-1)!;
    const target = Math.ceil((lead.last - lead.first + 1) / max) * max;
    while (lead.last - lead.first + 1 < target) {
      const next = lead.last + 1;
      if (blockCount !== undefined && next >= blockCount) break;
      if (!isMissing(next)) break;
      lead.last = next;
    }
  } else if (direction === "up") {
    const lead = runs[0]!;
    const target = Math.ceil((lead.last - lead.first + 1) / max) * max;
    while (lead.last - lead.first + 1 < target) {
      const prev = lead.first - 1;
      if (prev < 0 || !isMissing(prev)) break;
      lead.first = prev;
    }
  }
  const visible = new Set(input.visible);
  const pinnedSet = new Set(pinned);
  const out: BlockRun[] = [];
  for (const run of runs) {
    // Split from the window side: downwards from `first`, upwards from `last`.
    const chunks: { first: number; count: number }[] = [];
    if (direction === "up") {
      for (let hi = run.last; hi >= run.first; hi -= max) {
        const lo = Math.max(run.first, hi - max + 1);
        chunks.push({ first: lo, count: hi - lo + 1 });
      }
    } else {
      for (let lo = run.first; lo <= run.last; lo += max) {
        chunks.push({ first: lo, count: Math.min(max, run.last - lo + 1) });
      }
    }
    for (const chunk of chunks) {
      let priority: FetchPriority = "prefetch";
      for (let b = chunk.first; b < chunk.first + chunk.count; b += 1) {
        if (visible.has(b)) {
          priority = "visible";
          break;
        }
        if (pinnedSet.has(b)) priority = "overscan";
      }
      out.push({ ...chunk, priority });
    }
  }
  return out
    .map((run, i) => ({ run, i }))
    .sort(
      (a, b) =>
        PRIORITY_ORDER.indexOf(a.run.priority) - PRIORITY_ORDER.indexOf(b.run.priority) ||
        a.i - b.i,
    )
    .map((x) => x.run);
};

export interface FetchSchedulerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "toQuery" | "isGrouped" | "committed">;
  readonly tasks: TaskScope;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    dispatch(event: StateEvent<TRow>): void;
  };
  readonly viewport: Pick<ViewportController<TRow>, "withLive" | "planRange" | "publishPending">;
  readonly projection: Pick<
    LegacyProjection<TRow>,
    "scrollExtent" | "setAdapterPinned" | "refresh" | "republish" | "row"
  >;
  /** Late-bound: the tree reads the block geometry of this scheduler. */
  readonly groups: () => GroupTreeController<TRow>;
  /** A placeholder that had the focus became this row (E-45). */
  moveFocus(rowId: string): void;
  /** A landing answered a loaded flat row again: notifies the cells and the row that changed. */
  rowReplaced(rowId: string, previous: TRow, next: TRow): void;
  /**
   * The coordinated data reset of an invalidate / refresh (`resetData(kind)` plus the store's
   * invalidated query state). The scheduler bumps the epoch and notes the reason first.
   */
  resetForRefetch(kind: "invalidate" | "refresh"): void;
  isDestroyed(): boolean;
  /** INV-8: focused, open, editing, draft and keep-on-top rows; never evicted with their block. */
  readonly retained?: ((rowId: string) => boolean) | undefined;
  readonly options: FetchSchedulerOptions;
}

export interface GridFetchScheduler<TRow> extends FetchScheduler<TRow> {
  /** Invalidates the current key and replans (adapter `onInvalidate`, live patches, api). */
  invalidate(
    reason?: string,
    source?: Extract<FetchReason, { kind: "invalidate" }>["source"],
  ): void;
  /**
   * `refresh({ mode })` (D-27). `revalidate`: every block of the current key goes stale and keeps
   * its rows; the window is refetched first, off-window blocks on re-entry (`stale-revalidate`).
   * `reset`: clears the current key's blocks. Incremental (cursor) flat views always reset (D-P3-6).
   */
  refresh(mode?: "revalidate" | "reset"): void;
  /** `api.retry()` (INV-15): re-requests the errored blocks of the window on the next plan. */
  retry(): void;
  /** stop / destroy / adapter swap: cancels frames, aborts requests, drops `loading` blocks. */
  halt(): void;
  /** First fetch after start / adapter swap: the initial range when nothing is cached, else a plan. */
  start(): void;
  /** Adapter swap: rebuilds the cache for a new planner mode, else clears it. */
  swapAdapter(capabilities: AdapterCapabilities): void;
  /** The pure block cache (flat random-access views; §7.3). Tests and diagnostics. */
  readonly blockCache: BlockCacheCore<TRow>;
  /** A group was expanded or collapsed: publish it and load what it revealed. */
  expansionChanged(kind: "single" | "bulk"): void;
  /** Leaf rows of a grouped match, as last reported by the group list. */
  groupedTotal(): number | undefined;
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
  const { maxRowsPerRequest, prefetchRows } = options;

  let plannerMode: PlannerMode = selectPlanner(ctx.capabilities());

  // LRU/window eviction makes a later re-fetch legitimate (refetchAfterEviction, not a duplicate; D-3).
  const noteBlockEvicted = (viewKey: string, entry: { range: Range; startIndex: number }): void => {
    const key = canonicalizeRange(entry.range);
    const blockId = entry.range.kind === "offset" ? entry.range.offset : key.ok ? key.value : "";
    diagnostics.noteEvicted(`${viewKey}|root|${blockId}`);
  };
  const buildRowCache = (mode: PlannerMode): RowCache<TRow> =>
    createRowCache<TRow>({ mode, maxLoadedRows: options.maxLoadedRows, onEvict: noteBlockEvicted });
  // `let`: rebuilt by `swapAdapter` when the new adapter selects a different planner mode.
  let rowCache = buildRowCache(plannerMode);
  const cache = createBlockCacheView<TRow>({
    cache: () => rowCache,
    viewKey: () => query.rowKey(),
  });

  // ─── Block cache (flat random-access views; §7.3, D-7) ──────────────────────────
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
  const blockCache = createBlockCacheCore<TRow>({
    policy,
    retained: (rowId) => deps.retained?.(rowId) === true,
    getRowId: ctx.getRowId,
    onOutdated: () => schedulePlan(),
  });
  const blockKey = (queryKey: string, blockIndex: number): BlockKey => ({
    queryKey,
    scope: "root",
    blockIndex,
  });
  const blockRange = (b: number): Range => ({
    kind: "offset",
    offset: b * geometry.blockSize,
    limit: geometry.blockSize,
  });
  const blockRangeKey = (b: number): string =>
    `offset|${b * geometry.blockSize}|${geometry.blockSize}`;
  const blockMode = (): boolean => plannerMode === "random-access" && !query.isGrouped();
  // Blocks whose request a live patch already restarted: the next one lands first, so a stream of
  // patches faster than the server cannot starve the window.
  const restartedBlocks = new Set<number>();
  // Failed requests, so one retry covers all the blocks of each (D-P3-4).
  let failedRuns: { viewKey: string; first: number; count: number }[] = [];
  // A refresh or an invalidate during another one: it runs when that one has landed.
  let queuedRestart: (() => void) | undefined;
  // The total of the last landing, to notice a change.
  let publishedTotal: { viewKey: string; total: number | undefined } | undefined;
  // Fling (D-7): velocity in rows/s from scroll deltas between plans; one settle timer per grid.
  let velocity = 0;
  let lastScrollAt: number | undefined;
  let cancelSettle: (() => void) | undefined;
  // INV-15: the visible blocks of the last plan (undefined before the first plan).
  let lastVisible: readonly number[] | undefined;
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

  // Total tracking per flat view key (latest counts sourced from adapter responses). Grouped views
  // count in `group-fetch.ts`.
  // Kept with the key's cached rows, so undoing a query change shows both.
  interface Totals<T> {
    estimated?: number | undefined;
    observedTerminal?: number | undefined;
    /** `observedTerminal` is the offset of an empty page: the end is there or before. */
    observedIsBound?: boolean;
    /** A revalidate is due: an empty view asks for its first block again. */
    unconfirmed?: boolean;
    /** The pinned bands of the latest response. */
    pinned?: Pick<GetRowsResponse<T>, "pinnedTop" | "pinnedBottom">;
  }
  const totalsByKey = new Map<string, Totals<TRow>>();
  const totalsOf = (viewKey: string): Totals<TRow> => {
    let totals = totalsByKey.get(viewKey);
    if (!totals) totalsByKey.set(viewKey, (totals = {}));
    return totals;
  };
  const knownTotal = (viewKey: string): number | undefined => {
    const totals = totalsByKey.get(viewKey);
    return totals?.observedTerminal ?? totals?.estimated;
  };

  /**
   * The end of the data after a page of `got` rows (E-24). An exact count wins (D-P3-13). Without
   * one a short page is the end, an empty page past offset 0 only bounds it, and an estimate that
   * places it earlier than such a bound wins. The end can move both ways.
   */
  const noteBlockCount = (
    viewKey: string,
    offset: number,
    got: number,
    limit: number,
    count: number | undefined,
  ): void => {
    const totals = totalsOf(viewKey);
    delete totals.unconfirmed;
    if (count !== undefined) totals.estimated = count;
    let seen = totals.observedTerminal;
    if (count !== undefined && ctx.capabilities().totalCount === "exact") seen = undefined;
    else if (got === 0 && offset > 0) {
      seen = Math.min(offset, seen ?? offset);
      totals.observedIsBound = true;
    } else if (got < limit) {
      seen = offset + got;
      totals.observedIsBound = false;
    } else if (seen !== undefined && offset + got > seen) seen = undefined;
    if (totals.observedIsBound && (count ?? Infinity) <= (seen ?? 0)) seen = undefined;
    totals.observedTerminal = seen;
  };

  const notePinned = (viewKey: string, response: GetRowsResponse<TRow>): void => {
    const { pinnedTop, pinnedBottom } = response;
    totalsOf(viewKey).pinned = {
      ...(pinnedTop !== undefined ? { pinnedTop } : {}),
      ...(pinnedBottom !== undefined ? { pinnedBottom } : {}),
    };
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
    projection.refresh();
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
    for (const key of new Set([...rowCache.viewKeys(), ...totalsByKey.keys()])) {
      if (key === viewKey || blockCache.blocks(key).length > 0) continue;
      rowCache.clear(key);
      totalsByKey.delete(key);
    }
  };

  const noteReason = (reason: FetchReason): void => {
    const current = pendingPlanReason;
    if (current?.kind === "query-changed" && reason.kind === "query-changed") {
      const facets = [...current.facets];
      for (const f of reason.facets) if (!facets.includes(f)) facets.push(f);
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
    const result = requestScheduler
      .schedule(run, { owner, priority: init.priority, signal, label: init.reason.kind })
      .then(complete, (error: unknown) => {
        // Dropped while queued (scroll-away, cancelOwner), or an adapter that throws on abort.
        if (
          error instanceof SchedulerCancelledError ||
          signal.aborted ||
          taskSignal?.aborted === true
        ) {
          return err(gridError("aborted", "Request cancelled."));
        }
        // An adapter that rejects (or throws) instead of returning an error result: a failed
        // request like any other, so the blocks fail and can be retried.
        const message = error instanceof Error ? error.message : "The adapter's getRows rejected.";
        return err(gridError("network", message, error));
      });
    return { request: tracked, result };
  };

  /** The number of items a page is part of, when it is exact; `expected` when it does not say. */
  const exactCount = (response: GetRowsResponse<TRow>, expected?: number): number | undefined =>
    ctx.capabilities().totalCount === "exact" ? (countOf(response) ?? expected) : undefined;

  /** Requests rows or groups; a page that a server cut short inside a block is completed. */
  const request: FetchScheduler<TRow>["request"] = (init, rowQuery, signal, opts) => {
    const { reason } = init;
    const { groupPath: path, blockSize, expectedCount } = opts ?? {};
    const { range } = rowQuery;
    const askRest = async (rest: Range): Promise<GetRowsResult<TRow>> => {
      const dedupeKey = `${init.dedupeKey}+${rest.limit}`;
      const more = request({ ...init, dedupeKey }, { ...rowQuery, range: rest }, signal, {
        groupPath: path,
      });
      const result = await more.result;
      diagnostics.endRequest(more.request, outcomeOf(result));
      diagnostics.noteEvicted(dedupeKey);
      return result;
    };
    // A page that a server cut short inside a block: one more request brings the rest of it.
    const complete = (answer: GetRowsResult<TRow>) => {
      if (blockSize === undefined || !answer.ok) return answer;
      const count = exactCount(answer.value, expectedCount);
      if (!isCutShort(answer.value, range, count)) return answer;
      return completePage(answer.value, range, blockSize, count, askRest);
    };
    const send = (s: AbortSignal): Promise<GetRowsResult<TRow>> => {
      opts?.onStart?.();
      const adapter = ctx.adapter();
      return path && range.kind === "offset" && adapter.getGroupChildren
        ? adapter.getGroupChildren({ query: rowQuery, path, range, signal: s, reason })
        : adapter.getRows(rowQuery, { signal: s, reason });
    };
    return track(init, send, signal, complete);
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

  /** Removes evicted blocks' rows from the materialized entries and notes them (refetchAfterEviction). */
  const evictBlocks = (): void => {
    for (const block of blockCache.evict()) {
      const b = block.key.blockIndex;
      rowCache.delete(block.key.queryKey, blockRangeKey(b));
      noteRefetchable(block.key.queryKey, b);
    }
  };

  /** The block is no longer up to date: fetching it again is not a duplicate (D-3). */
  const noteRefetchable = (viewKey: string, b: number, scope: BlockScope = "root"): void =>
    diagnostics.noteEvicted(`${viewKey}|${scope}|${b * geometry.blockSize}`);

  /** Marks the blocks `from`..`to` whose server offsets a live patch moved as stale. */
  const staleRange = (viewKey: string, from: number, to: number): boolean => {
    for (const { key } of blockCache.blocks(viewKey, "root")) {
      if (key.blockIndex >= from && key.blockIndex <= to) noteRefetchable(viewKey, key.blockIndex);
    }
    return blockCache.markRangeStale(viewKey, "root", from, to);
  };

  /** After a shrink: drops what is cached past the end, so it is fetched again if the data grows. */
  const dropPastEnd = (viewKey: string): void => {
    const totals = totalsOf(viewKey);
    // An estimate may be low: only an exact count or an observed end removes rows.
    if (totals.observedTerminal === undefined && ctx.capabilities().totalCount !== "exact") return;
    const total = knownTotal(viewKey);
    if (total === undefined) return;
    const bs = geometry.blockSize;
    for (const block of blockCache.blocks(viewKey, "root")) {
      const b = block.key.blockIndex;
      if (block.state === "loading" || (b + 1) * bs <= total) continue;
      const rangeKey = blockRangeKey(b);
      if (b * bs >= total) {
        // An empty view keeps its empty first block: known to be empty, nothing to fetch.
        if (total === 0 && b === 0 && block.state === "ready") continue;
        blockCache.remove(block.key);
        rowCache.delete(viewKey, rangeKey);
        noteRefetchable(viewKey, b);
      } else if (block.state === "stale") {
        const entry = rowCache.get(viewKey, rangeKey);
        const keep = entry ? Math.max(0, total - entry.startIndex) : 0;
        if (entry?.rows && entry.rowIdByIndex && keep < entry.length) {
          rowCache.setRows(
            viewKey,
            rangeKey,
            entry.startIndex,
            entry.rows.slice(0, keep),
            entry.rowIdByIndex.slice(0, keep),
          );
        }
      }
    }
  };

  // ─── Block flights ──────────────────────────────────────────────────────────────

  const flights = createFlights<TRow>({
    ctx,
    query,
    request,
    blockSize: () => geometry.blockSize,
    settleRequest,
    noteRefetchable: (viewKey, scope, b) => noteRefetchable(viewKey, b, scope),
    idle: () => runQueuedRestart(),
  });
  const restarting = (): boolean => flights.restarting(query.rowKey());
  /**
   * A refresh or an invalidate. While another one is being answered it waits for it, so a stream of
   * them faster than the server cannot keep the view from loading (D-P3-12).
   */
  const restart = (run: () => void): void => {
    if (restarting()) queuedRestart = run;
    else run();
  };
  /** Runs what arrived during the last refresh or invalidate, once that one is done. */
  const runQueuedRestart = (): boolean => {
    const run = queuedRestart;
    if (!run || restarting()) return false;
    queuedRestart = undefined;
    run();
    return true;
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
    if (publishedTotal?.viewKey === viewKey && publishedTotal.total !== total) {
      if (isRestart(reason)) noteReason(reason);
      schedulePlan();
    }
    publishedTotal = { viewKey, total };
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
    const rangeOf = ({ first, count }: Flight) =>
      ({ kind: "offset", offset: first * bs, limit: count * bs }) as const;
    const viewKey = query.rowKey();
    flights.issue({
      cache: blockCache,
      scope: "root",
      run,
      reason,
      landing: o.landing,
      landed: () => finishLanding(viewKey, reason),
      wants: "flat",
      query: (flight) => query.toQuery(rangeOf(flight)),
      options: { blockSize: bs },
      fail(flight, error) {
        failedRuns.push({ viewKey, first: flight.first, count: flight.count });
        // INV-15: the error belongs to these blocks. A failed revalidation keeps its rows.
        for (const b of blocksOf(flight)) {
          const key = blockKey(viewKey, b);
          if (blockCache.reject(key, flight.epoch, error) !== "applied") continue;
          if (blockCache.get(key)!.rows.length > 0) continue;
          rowCache.markLoading(viewKey, blockRangeKey(b), blockRange(b), b * bs);
          rowCache.commitError(viewKey, blockRangeKey(b), error);
        }
        // Before the first plan the request itself is the window.
        lastVisible ??= blocksOf(flight);
        if (windowFailedWithoutRows(viewKey)) noteFailure(viewKey, error);
        else syncWindowError(viewKey);
      },
      apply(flight, response) {
        if (response.kind !== "flat") return;
        notePinned(viewKey, response);
        const { rows } = response;
        const range = rangeOf(flight);
        noteBlockCount(viewKey, range.offset, rows.length, range.limit, response.totalCount);
        const cutShort = isCutShort(response, range, exactCount(response));
        rememberPainted(rows.map(ctx.getRowId));
        blocksOf(flight).forEach((b, i) => {
          const key = blockKey(viewKey, b);
          // A capped page did not reach this block: it is asked again.
          if (cutShort && (i + 1) * bs > rows.length) {
            blockCache.abort(key);
            schedulePlan();
            return;
          }
          const slice = rows.slice(i * bs, (i + 1) * bs);
          if (blockCache.resolve(key, flight.epoch, slice) !== "applied") return;
          const rangeKey = blockRangeKey(b);
          const rowIdByIndex = slice.map(ctx.getRowId);
          makeRoom(
            rowCache,
            viewKey,
            { start: b * bs, end: (b + 1) * bs, ownKey: rangeKey },
            new Set(rowIdByIndex),
            (other) => !readyRangeKey(viewKey, other),
          );
          rowCache.delete(viewKey, rangeKey);
          if (slice.length === 0) return;
          rowCache.markLoading(viewKey, rangeKey, blockRange(b), b * bs);
          const fetchedAt = ctx.scheduler.now();
          rowCache.commitSuccess(viewKey, rangeKey, { fetchedAt, rows: slice, rowIdByIndex });
        });
        const { dirty, first, count } = flight;
        if (dirty) {
          staleRange(viewKey, Math.max(first, dirty.from), Math.min(first + count - 1, dirty.to));
          noteReason({ kind: "invalidate", source: "row" });
          schedulePlan();
        } else for (const b of blocksOf(flight)) restartedBlocks.delete(b);
        o.onApplied?.();
      },
    });
  };

  /** Issues one page of an incremental view (one at a time) and appends its answer. */
  const issuePage = (
    range: Range,
    startIndex: number,
    reason: FetchReason,
    onApplied?: () => void,
  ): void => {
    const rangeKeyResult = canonicalizeRange(range);
    const viewKey = query.rowKey();
    if (!rangeKeyResult.ok || flights.all.size > 0) return;
    const rangeKey = rangeKeyResult.value;
    if (rowCache.get(viewKey, rangeKey)?.state === "success") return;
    rowCache.markLoading(viewKey, rangeKey, range, startIndex);
    flights.issue({
      cache: singleRequest(() => rowCache.delete(viewKey, rangeKey)),
      scope: "root",
      run: { first: 0, count: 1, priority: "visible" },
      reason,
      wants: "flat",
      at: range.kind === "offset" ? range.offset : rangeKey,
      query: () => query.toQuery(range),
      fail(_flight, error) {
        rowCache.commitError(viewKey, rangeKey, error);
        noteFailure(viewKey, error);
      },
      apply(_flight, response) {
        if (response.kind !== "flat") return;
        notePinned(viewKey, response);
        const totals = totalsOf(viewKey);
        const { nextCursor, totalCount } = response;
        if (totalCount !== undefined) totals.estimated = totalCount;
        // A row the server moved between two pages stays where it already is: a row shows once.
        const rows = response.rows.filter((r) => projection.row(ctx.getRowId(r)) === undefined);
        const rowIdByIndex = rows.map(ctx.getRowId);
        const short = response.rows.length < range.limit;
        if (range.kind === "cursor" ? nextCursor === undefined : short) {
          totals.observedTerminal = Math.max(
            startIndex + rows.length,
            totals.observedTerminal ?? 0,
          );
        }
        rowCache.commitSuccess(viewKey, rangeKey, {
          rows,
          rowIdByIndex,
          fetchedAt: ctx.scheduler.now(),
          ...(nextCursor !== undefined ? { nextCursor } : {}),
        });
        pruneOldKeys(viewKey);
        rememberPainted(rowIdByIndex);
      },
      landed() {
        publishRows(() => {
          noteSuccess(viewKey);
          projection.republish();
        });
        onApplied?.();
        runQueuedRestart();
      },
    });
  };

  /** True when the entry `rangeKey` belongs to a block that is up to date. */
  const readyRangeKey = (viewKey: string, rangeKey: string): boolean => {
    const range = rowCache.get(viewKey, rangeKey)?.range;
    if (range?.kind !== "offset") return false;
    const b = Math.floor(range.offset / geometry.blockSize);
    return blockCache.stateOf(blockKey(viewKey, b)) === "ready";
  };

  /**
   * A live insert, delete or move on a flat block view. The loaded rows change in place; every
   * block whose server offsets moved is stale and the window's are fetched again. A request in
   * flight for such a block may answer with rows from before the patch: it is restarted once, and
   * after that it lands and is fetched again.
   */
  const applyStructuralToBlocks = (
    viewKey: string,
    patch: Patch<TRow>,
  ): { invalidatedRangeKeys: readonly string[] } => {
    if (patch.kind === "cell-update" || patch.kind === "row-update") {
      return { invalidatedRangeKeys: [] };
    }
    const edit = applyPatchInPlace(rowCache, viewKey, patch);
    if (edit.total !== 0) {
      const totals = totalsOf(viewKey);
      for (const field of ["estimated", "observedTerminal"] as const) {
        const value = totals[field];
        if (value !== undefined) totals[field] = Math.max(0, value + edit.total);
      }
    }
    const { from, to } = patchedRange(patch);
    const bs = geometry.blockSize;
    const fromBlock = Math.floor(from / bs);
    const toBlock = Math.floor(to / bs);
    const drop: Flight[] = [];
    let affected = false;
    for (const flight of flights.all) {
      const last = flight.first + flight.count - 1;
      if (flight.viewKey !== viewKey || last < fromBlock || flight.first > toBlock) continue;
      affected = true;
      if (blocksOf(flight).some((b) => restartedBlocks.has(b))) {
        flight.dirty = {
          from: Math.min(fromBlock, flight.dirty?.from ?? fromBlock),
          to: Math.max(toBlock, flight.dirty?.to ?? toBlock),
        };
      } else drop.push(flight);
    }
    for (const flight of drop) for (const b of blocksOf(flight)) restartedBlocks.add(b);
    flights.drop(drop);
    if (staleRange(viewKey, fromBlock, toBlock)) affected = true;
    if (affected) noteReason({ kind: "invalidate", source: "row", detail: patch.kind });
    schedulePlan();
    return { invalidatedRangeKeys: edit.rangeKey !== undefined ? [edit.rangeKey] : [] };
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
    firstError((lastVisible ?? []).map((b) => blockCache.get(blockKey(viewKey, b))));

  /** Publishes (or clears) `queryState.blockError` for the window; no-op when unchanged. */
  const syncWindowError = (viewKey: string, error = windowErrorOf(viewKey)): void =>
    store.dispatch({ kind: "block-error", viewQueryKey: viewKey, error });

  /** Velocity (rows/s). A scroll after more than settleMs of quiet is a new gesture (a jump). */
  const trackVelocity = (snap: GridSnapshot<TRow>, scrollDelta: number): void => {
    const now = ctx.scheduler.now();
    if (scrollDelta !== 0) {
      const dt = lastScrollAt === undefined ? 0 : now - lastScrollAt;
      const rowsMoved = Math.abs(scrollDelta) / Math.max(1, snap.viewport.rowHeight);
      velocity = dt > 0 && dt <= policy.settleMs ? (rowsMoved / dt) * 1000 : 0;
      lastScrollAt = now;
    } else if (lastScrollAt !== undefined && now - lastScrollAt >= policy.settleMs) {
      velocity = 0;
    }
  };

  const armSettle = (): void => {
    cancelSettle?.();
    cancelSettle = tasks.after(policy.settleMs, () => {
      cancelSettle = undefined;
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
      cancelSettle = undefined;
    }
    if (velocity <= policy.flingVelocity) return false;
    if (reason.kind !== "window") noteReason(reason);
    armSettle();
    return true;
  };

  /** Block-aligned plan (flat random-access): demand, prefetch, read-ahead, abort, fling. */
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
    const total = knownTotal(viewKey);
    const blockCount = total !== undefined ? Math.ceil(total / bs) : undefined;
    const totalRows = projection.scrollExtent(snap, { provisional: true });
    const w = viewport.planRange(snap.viewport, totalRows, policy.overscanRows);
    // An empty view has no window: a refresh still asks for its first block.
    const recheckEmpty = total === 0 && totalsOf(viewKey).unconfirmed === true;
    const windowBlocks = (first: number, last: number): readonly number[] =>
      recheckEmpty
        ? [0]
        : blocksForWindow({ first, last, overscanRows: 0, blockSize: bs, totalCount: total });
    const pinned = windowBlocks(w.firstIndex, w.lastIndex);
    const visible = windowBlocks(w.firstVisibleIndex, w.lastVisibleIndex);
    lastVisible = visible;
    const pinnedKeys = pinned.map((b) => blockKey(viewKey, b));
    blockCache.pin(pinnedKeys);
    // LRU touch on projection: the window's blocks are the projected ones.
    blockCache.touch(pinnedKeys);

    const flinging = waitsForFling(snap, planReason, scrollDelta);
    const sequential =
      planReason.kind === "window" && planReason.direction !== "jump" && scrollDelta !== 0;
    const direction: PrefetchDirection = !sequential ? "none" : scrollDelta > 0 ? "down" : "up";
    const prefetchCount = Math.max(
      policy.prefetchBlocks,
      Math.ceil((velocity * READ_AHEAD_SECONDS) / bs),
    );

    // Abort / drop requests whose blocks all left window + overscan + prefetch + keepAlive.
    const keep = new Set(
      keepAliveSet(
        [...pinned, ...prefetchBlocksIn(pinned, direction, prefetchCount, blockCount)],
        policy.keepAliveBlocks,
        blockCount,
      ),
    );
    const gone = [...flights.all].filter((f) => !blocksOf(f).some((b) => keep.has(b)));
    flights.drop(gone);
    // The refresh that another one was waiting for scrolled away: that one runs now.
    if (gone.length > 0 && runQueuedRestart()) return false;

    // Fling: nothing is fetched until the velocity settles.
    if (flinging) return false;
    syncWindowError(viewKey);

    // A retry covers every block that failed in the same request as a block of the window.
    const retried = new Set<number>();
    if (retryPending) {
      const failed = (b: number): boolean => stateOf(b) === "error";
      const inWindow = new Set(pinned.filter(failed));
      failedRuns = failedRuns.filter((run) => {
        if (run.viewKey !== viewKey) return false;
        const blocks = blocksOf(run).filter(failed);
        if (!blocks.some((b) => inWindow.has(b))) return blocks.length > 0;
        for (const b of blocks) retried.add(b);
        return false;
      });
    }
    const runs = planBlockRuns({
      pinned:
        retried.size === 0 ? pinned : [...new Set([...pinned, ...retried])].sort((a, b) => a - b),
      visible,
      direction,
      prefetchBlocks: direction === "none" ? 0 : prefetchCount,
      maxBlocksPerRequest: geometry.maxBlocksPerRequest,
      blockCount,
      isMissing: (b) => isRequestable(stateOf(b), retryPending),
    });
    retryPending = false;
    const landing = new Set<Flight>();
    for (const run of runs) {
      issueBlocks(run, staleReason(run, stateOf, planReason) ?? planReason, { landing });
    }
    return runs.length > 0;
  };

  // ─── Grouped views (phase v2-04 a2): the window's group and row blocks ──────────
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
        pruneOldKeys(query.rowKey()); // rows of the flat (or earlier) query this one replaced
      },
      beforeLanding: rememberPainted,
      landed() {
        retryAttempt = 0;
        if ((queuedRestart && !restarting()) || velocity > policy.flingVelocity) {
          // The window is asked again right away, or the rows are passing by: only show them.
          grouped().seedInline();
          publishGrouped();
        }
        // Whatever the answer revealed (children of expanded groups) loads at once.
        else publishGroupedAfter(grouped().plan({ kind: "window", direction: "down" }, false));
        runQueuedRestart();
      },
      failed: () => publishGrouped(),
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
  };
  /**
   * Publishes now, or within a frame when rows on screen are still loading: an answer that comes
   * first is then published in one step, without a commit of placeholders before it.
   */
  const publishGroupedAfter = (outcome: ReturnType<GroupFetch["plan"]>): void => {
    if (outcome === "settled") publishGrouped();
    else cancelGroupedPublish ??= tasks.frame(publishGrouped);
  };

  const planGrouped = (
    snap: GridSnapshot<TRow>,
    reason: FetchReason,
    scrollDelta: number,
  ): void => {
    if (waitsForFling(snap, reason, scrollDelta)) {
      publishGrouped();
      return;
    }
    const retry = retryPending;
    retryPending = false;
    publishGroupedAfter(grouped().plan(reason, retry));
  };

  /** No new fetches: project the cached visible range so the snapshot is up to date. */
  const publishCached = (snap: GridSnapshot<TRow>, viewKey: string): void => {
    const qs = snap.queryState;
    const stateKeyMatches = qs.kind !== "idle" && qs.viewQueryKey === viewKey;
    const knownEmpty = blockMode() && knownTotal(viewKey) === 0;
    if (stateKeyMatches && (rowCache.loadedRowCount(viewKey) > 0 || knownEmpty)) {
      // Already `success` for this key: nothing to transition (a new state object every frame
      // made every subscriber re-run and chrome re-render while scrolling).
      if (snap.queryState.kind !== "success") {
        // An undone query change: the reset dropped the row maps and the pinned bands.
        const pinned = totalsOf(viewKey).pinned;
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
  const recheck = (): void =>
    (query.isGrouped() ? deps.groups().tree().cache : blockCache).recheck();

  const planAndFetch = (): void => {
    if (!ctx.isLive()) return;
    cancelPlan(); // this plan covers whatever else was scheduled
    if (pendingPlanReason?.kind === "query-changed" && !queryPlannedThisFrame) {
      queryPlannedThisFrame = true;
      tasks.frame(() => {
        queryPlannedThisFrame = false;
      });
    }
    const snap = viewport.withLive(store.getSnapshot());

    // Total rows for the scroll extent. Before a new random-access view has a count, provision
    // enough rows to issue the first visible request.
    const totalRows = projection.scrollExtent(snap, { provisional: true });
    // Moves the virtualizer to this scroll position, which the plans below read.
    viewport.planRange(snap.viewport, totalRows, prefetchRows);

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
    if (blockMode()) {
      if (planBlocks(snap, viewKey, planReason, scrollDelta)) {
        // Read-ahead or a revalidation is in flight and the visible rows are here: show them now.
        const loaded = (b: number): boolean =>
          (blockCache.get(blockKey(viewKey, b))?.rows.length ?? 0) > 0;
        if (lastVisible !== undefined && lastVisible.length > 0 && lastVisible.every(loaded)) {
          publishCached(snap, viewKey);
        } else viewport.publishPending();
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
      return;
    }
    // Incremental views: the next page after what is loaded, until the end is seen.
    const { observedTerminal } = totalsOf(viewKey);
    const loadedRowCount = rowCache.loadedRowCount(viewKey);
    const terminalReached = observedTerminal !== undefined && loadedRowCount >= observedTerminal;
    const cursor = rowCache.entriesByStartIndex(viewKey).at(-1)?.nextCursor;
    const ranges = planIncremental(
      ctx.capabilities().pagination === "cursor"
        ? {
            pagination: "cursor",
            direction: "next",
            ...(cursor !== undefined ? { cursor } : {}),
            maxRowsPerRequest,
            terminalReached,
          }
        : { pagination: "offset", loadedRowCount, maxRowsPerRequest, terminalReached },
    );

    if (ranges.length === 0) {
      publishCached(snap, viewKey);
      return;
    }

    for (const range of ranges) {
      issuePage(range, range.kind === "offset" ? range.offset : loadedRowCount, planReason);
    }
    // Rows for the new window are in flight: keep the current window, publish the offsets.
    viewport.publishPending();
  };

  const schedulePlan = (): void => {
    if (!ctx.isLive()) return;
    if (pendingPlanCancel) return;
    pendingPlanCancel = tasks.frame(() => {
      pendingPlanCancel = undefined;
      planAndFetch();
    });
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
    pendingQueryPlanCancel = tasks.microtask(planAndFetch);
  };

  const initial = (): void => {
    if (!ctx.isLive()) return;
    if (query.isGrouped()) {
      noteReason(firstFetchReason);
      firstFetchReason = { kind: "initial" };
      planAndFetch();
      return;
    }
    const range: Range =
      options.initialRange ??
      (ctx.capabilities().pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: maxRowsPerRequest }
        : { kind: "offset", offset: 0, limit: maxRowsPerRequest });
    const reason = firstFetchReason;
    firstFetchReason = { kind: "initial" };
    if (blockMode() && range.kind === "offset") {
      // Block-aligned first request: the blocks of the initial range, up to one maximum page.
      const bs = geometry.blockSize;
      const first = Math.floor(range.offset / bs);
      const last = Math.floor((range.offset + Math.max(1, range.limit) - 1) / bs);
      const count = Math.min(geometry.maxBlocksPerRequest, last - first + 1);
      issueBlocks({ first, count, priority: "visible" }, reason, { onApplied: schedulePlan });
      return;
    }
    issuePage(range, range.kind === "offset" ? range.offset : 0, reason, schedulePlan);
  };

  /** Drops what belongs to the window and the requests of before a reset, stop or adapter swap. */
  const forgetWindow = (): void => {
    lastVisible = undefined;
    publishedTotal = undefined;
    queuedRestart = undefined;
    failedRuns = [];
    restartedBlocks.clear();
  };

  const reset = (kind: ResetKind): void => {
    const viewKey = query.rowKey();
    rememberPainted();
    if (kind !== "adapter-swap") flights.abortAll();
    forgetWindow();
    if (kind === "adapter-swap") totalsByKey.clear();
    // An invalidated grouped view keeps its rows and counts until the new ones land.
    if (kind !== "invalidate") groupFetch?.reset();
    if (kind === "invalidate" || kind === "refresh") {
      rowCache.clear(viewKey);
      blockCache.clear(viewKey);
      totalsByKey.delete(viewKey);
    }
    if (kind === "query") {
      cancelPlan();
      // Totals live and die with the key's cached rows.
      if (
        rowCache.entriesByStartIndex(viewKey).length === 0 &&
        blockCache.blocks(viewKey, "root").length === 0
      ) {
        totalsByKey.delete(viewKey);
      }
    }
  };

  /** Marks what is loaded stale and keeps it on screen; an incremental view starts over. */
  const markStale = (): void => {
    if (query.isGrouped()) deps.groups().revalidate();
    else if (blockMode()) blockCache.markAllStale(query.rowKey());
    else rowCache.clear(query.rowKey());
  };
  /** Stale-while-revalidate (D-27): rows stay; in-flight responses of the old epoch drop. */
  const revalidate = (): void => {
    const viewKey = query.rowKey();
    flights.abortAll();
    markStale();
    if (query.isGrouped()) return;
    // The count is revalidated too: a shrink (E-24) must not be held up by the old end.
    const totals = totalsOf(viewKey);
    totals.observedTerminal = undefined;
    totals.unconfirmed = true;
    syncWindowError(viewKey);
  };

  const view: typeof cache = {
    ...cache,
    applyStructural(viewKey, patch) {
      return blockMode()
        ? applyStructuralToBlocks(viewKey, patch)
        : cache.applyStructural(viewKey, patch);
    },
  };

  return {
    cache: view,
    blockCache,
    blockGeometry: () => geometry,
    get plannerMode() {
      return plannerMode;
    },
    noteReason,
    demand(reason) {
      if (reason !== undefined) noteReason(reason);
      if (pendingPlanReason?.kind === "query-changed") scheduleQueryPlan();
      else schedulePlan();
    },
    initial,
    track,
    request,
    totals() {
      const { estimated, observedTerminal } = totalsByKey.get(query.rowKey()) ?? {};
      return {
        ...(estimated !== undefined ? { estimated } : {}),
        ...(observedTerminal !== undefined ? { observedTerminal } : {}),
      };
    },
    groupedTotal: () => groupFetch?.totalCount(),
    expansionChanged(kind) {
      // Not running (INV-2): show the expansion; start() loads it. A pending plan loads it too.
      if (!ctx.isLive() || pendingPlanCancel || kind === "bulk") {
        if (deps.groups().hasRoot()) projection.republish();
      }
      if (!ctx.isLive() || pendingPlanCancel) return;
      recheck();
      publishGroupedAfter(grouped().plan({ kind: "window", direction: "down" }, false));
    },
    invalidate(reason, source = "adapter") {
      restart(() => {
        diagnostics.bumpEpoch();
        const detail = reason !== undefined ? { detail: reason } : {};
        noteReason({ kind: "invalidate", source, ...detail });
        deps.resetForRefetch("invalidate");
        schedulePlan();
      });
    },
    refresh(mode = "reset") {
      const run = (): void => {
        diagnostics.bumpEpoch();
        noteReason({ kind: "refresh", mode, source: "api" });
        retryPending = false;
        if (mode === "revalidate" && (blockMode() || query.isGrouped())) revalidate();
        else deps.resetForRefetch("refresh");
        schedulePlan();
      };
      if (mode === "revalidate") restart(run);
      else run();
    },
    retry() {
      retryAttempt += 1;
      retryPending = true;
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
      pendingPlanCancel = undefined;
      pendingQueryPlanCancel = undefined;
      queryPlannedThisFrame = false;
      startPending = false;
      cancelSettle = undefined;
      velocity = 0;
      lastScrollAt = undefined;
      // A refresh that was still waiting is not lost: the next start revalidates.
      if (queuedRestart && !deps.isDestroyed()) markStale();
      flights.abortAll();
      forgetWindow();
      requestScheduler.cancelOwner(owner);
    },
    start() {
      startPending = true;
      tasks.frame(() => {
        startPending = false;
        const key = query.rowKey();
        const loaded = query.isGrouped()
          ? deps.groups().hasRoot()
          : rowCache.entriesByStartIndex(key).length + blockCache.blocks(key).length > 0;
        if (loaded) planAndFetch();
        else initial();
      });
    },
    swapAdapter(capabilities) {
      firstFetchReason = { kind: "adapter-swap" };
      geometry = geometryFor(capabilities);
      blockCache.clear();
      const nextMode = selectPlanner(capabilities);
      if (nextMode !== plannerMode) {
        plannerMode = nextMode;
        rowCache = buildRowCache(nextMode);
      } else {
        rowCache.clear();
      }
    },
    reset,
    dispose: () => {
      tasks.cancelAll();
      cancelSettle = undefined;
      requestScheduler.cancelOwner(owner);
    },
  };
};
