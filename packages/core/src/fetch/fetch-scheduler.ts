/**
 * Fetch scheduler (phase v2-01 §1 `fetch/fetch-scheduler.ts`, stream b2; master plan §6.4(a)).
 *
 * Owns the row cache (behind `BlockCacheView`), the in-flight root requests, the plan reason,
 * the total tracking and the only `adapter.getRows` call site for rows (`request`, INV-1).
 * Nobody else aborts requests.
 *
 * One plan per frame: `demand(reason)` merges the reason into the pending plan reason and
 * schedules at most one plan frame, so every query change, invalidation and scroll of a frame
 * produces one plan (E-8).
 *
 * Staleness (INV-3, D-P1-1): a response applies unless the committed row key changed or the
 * diagnostics epoch was bumped (invalidate, refresh, query change, stop/destroy, adapter swap)
 * since it was requested. A later plan of the same key never makes an in-flight response stale.
 */
import type { GetRowsResult } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, type GridError } from "../adapter/errors";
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
import { planRanges, selectPlanner, type PlannerMode } from "../grid/range-planner";
import { createRowCache, type RowCache } from "../grid/row-cache";
import type { LegacyProjection } from "../projection/projection";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { ViewportController } from "../virtualizer/viewport-controller";
import { createBlockCacheView } from "./block-cache-view";
import {
  blocksForWindow,
  createBlockCache,
  keepAliveSet,
  prefetchBlocks as prefetchBlocksIn,
  type BlockCache,
  type BlockCachePolicy,
  type BlockKey,
  type PrefetchDirection,
} from "./block-cache";
import { createGroupFetch, type GroupFetch } from "./group-fetch";
import {
  createRequestScheduler,
  SchedulerCancelledError,
  type FetchPriority,
  type RequestScheduler,
} from "./request-scheduler";

export interface FetchSchedulerOptions {
  readonly maxRowsPerRequest: number;
  readonly maxCachedRanges: number;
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

/** One planned request: `count` contiguous blocks from `first`, at `priority`. */
export interface BlockRun {
  readonly first: number;
  readonly count: number;
  readonly priority: FetchPriority;
}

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
    "scrollExtent" | "setAdapterPinned" | "refresh" | "republish"
  >;
  /** Late-bound: the tree reads the block geometry of this scheduler. */
  readonly groups: () => GroupTreeController<TRow>;
  /** A placeholder that had the focus became this row (E-45). */
  moveFocus(rowId: string): void;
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
  readonly blockCache: BlockCache<TRow>;
  /** A group was expanded or collapsed: publish it and load what it revealed. */
  expansionChanged(kind: "single" | "bulk"): void;
  /** Leaf rows of a grouped match, as last reported by the group list. */
  groupedTotal(): number | undefined;
  /** The block geometry in effect for the current adapter. */
  blockGeometry(): { blockSize: number; maxBlocksPerRequest: number };
}

const fetchOutcome = <TRow>(result: GetRowsResult<TRow>): FetchOutcome =>
  result.ok ? "ok" : result.error.kind === "aborted" ? "aborted" : "error";
const staleOutcome = <TRow>(result: GetRowsResult<TRow>): FetchOutcome =>
  !result.ok && result.error.kind === "aborted" ? "aborted" : "stale-dropped";

export const createFetchScheduler = <TRow>(
  deps: FetchSchedulerDeps<TRow>,
): GridFetchScheduler<TRow> => {
  const { ctx, query, tasks, store, viewport, projection, options } = deps;
  const { diagnostics } = ctx;
  const { maxRowsPerRequest, maxCachedRanges, prefetchRows } = options;

  let plannerMode: PlannerMode = selectPlanner(ctx.capabilities());

  // LRU/window eviction makes a later re-fetch legitimate (refetchAfterEviction, not a duplicate; D-3).
  const noteBlockEvicted = (viewKey: string, entry: { range: Range; startIndex: number }): void => {
    const key = canonicalizeRange(entry.range);
    const blockId = entry.range.kind === "offset" ? entry.range.offset : key.ok ? key.value : "";
    diagnostics.noteEvicted(`${viewKey}|root|${blockId}`);
  };
  // Flat random-access views: the block cache owns eviction (maxBlocks, pinning, INV-8).
  const cachedRangesLimit = (): number => (blockMode() ? Infinity : maxCachedRanges);
  const buildRowCache = (mode: PlannerMode): RowCache<TRow> =>
    createRowCache<TRow>(
      options.maxLoadedRows !== undefined
        ? {
            mode,
            maxCachedRanges: cachedRangesLimit,
            maxLoadedRows: options.maxLoadedRows,
            onEvict: noteBlockEvicted,
          }
        : { mode, maxCachedRanges: cachedRangesLimit, onEvict: noteBlockEvicted },
    );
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
  const blockCache = createBlockCache<TRow>({
    policy,
    retained: (rowId) => deps.retained?.(rowId) === true,
    getRowId: ctx.getRowId,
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
  interface BlockFlight {
    readonly controller: AbortController;
    readonly viewKey: string;
    readonly first: number;
    readonly count: number;
  }
  const blockFlights = new Set<BlockFlight>();
  // Fling (D-7): velocity in rows/s from scroll deltas between plans; one settle timer per grid.
  let velocity = 0;
  let lastScrollAt: number | undefined;
  let cancelSettle: (() => void) | undefined;
  // INV-15: the visible blocks of the last plan (undefined before the first plan).
  let lastVisible: readonly number[] | undefined;
  // `api.retry()`: the next plan re-requests errored window blocks (D-P3-4: never automatic).
  let retryPending = false;
  let retryAttempt = 0;

  const inFlight = new Map<string, AbortController>();
  let pendingPlanCancel: (() => void) | undefined;
  // Why the next plan runs. Unset means a viewport-driven `window` fetch.
  let pendingPlanReason: FetchReason | undefined;
  let lastPlannedScrollTop = 0;
  // The reason for the next "first block" fetch: "initial" until an adapter swap (D-4, §7.4).
  let firstFetchReason: FetchReason = { kind: "initial" };

  // Total tracking (latest counts sourced from adapter responses; T0.9 group count).
  let estimatedTotal: number | undefined;
  let observedTerminal: number | undefined;
  const resetTotals = (): void => {
    estimatedTotal = undefined;
    observedTerminal = undefined;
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

  /** The only way the grid calls `adapter.getRows` for rows: a request always has a reason (INV-1). */
  const request: FetchScheduler<TRow>["request"] = (init, rowQuery, signal, opts) => {
    const tracked = trackedRequest(init);
    diagnostics.beginRequest(tracked);
    const { reason } = init;
    const path = opts?.groupPath;
    const send = (s: AbortSignal): Promise<GetRowsResult<TRow>> => {
      opts?.onStart?.();
      const adapter = ctx.adapter();
      if (path === undefined || rowQuery.range.kind !== "offset" || !adapter.getGroupChildren) {
        return adapter.getRows(rowQuery, { signal: s, reason });
      }
      const { range } = rowQuery;
      return adapter.getGroupChildren({ query: rowQuery, path, range, signal: s, reason });
    };
    const result = requestScheduler
      .schedule(send, { owner, priority: init.priority, signal, label: reason.kind })
      .catch((error: unknown): GetRowsResult<TRow> => {
        // Dropped while queued (scroll-away, cancelOwner): an abort, never an adapter call.
        if (error instanceof SchedulerCancelledError || signal.aborted) {
          return err(gridError("aborted", "Request cancelled before it started."));
        }
        throw error;
      });
    result.catch(() => diagnostics.endRequest(tracked, "error"));
    return { request: tracked, result };
  };

  const dispatchError = (
    viewKey: string,
    rangeKey: string,
    error: Parameters<RowCache<TRow>["commitError"]>[2],
  ) => {
    rowCache.commitError(viewKey, rangeKey, error);
    store.dispatch({ kind: "visible-range-error", viewQueryKey: viewKey, error });
  };

  /** Issues one root block request and applies its response (shared by plans and the initial fetch). */
  const issue = (
    range: Range,
    rangeKey: string,
    startIndex: number,
    reason: FetchReason,
    onApplied?: () => void,
  ): void => {
    const viewKey = query.rowKey();
    const inFlightKey = `${viewKey}|${rangeKey}`;
    const controller = new AbortController();
    inFlight.set(inFlightKey, controller);
    rowCache.markLoading(viewKey, rangeKey, range, startIndex);
    const epoch = diagnostics.epoch();
    const { request: tracked, result: pending } = request(
      {
        reason,
        queryKey: viewKey,
        scope: "root",
        block: range.kind === "offset" ? range.offset : null,
        priority: "visible",
        // Block proxy until P3: the range start (or the cursor range key).
        dedupeKey: `${viewKey}|root|${range.kind === "offset" ? range.offset : rangeKey}`,
      },
      query.toQuery(range),
      controller.signal,
    );
    void pending.then((result) => {
      if (inFlight.get(inFlightKey) === controller) inFlight.delete(inFlightKey);
      if (deps.isDestroyed()) {
        diagnostics.endRequest(tracked, "cancelled");
        return;
      }
      if (epoch !== diagnostics.epoch() || viewKey !== query.rowKey()) {
        diagnostics.endRequest(tracked, staleOutcome(result));
        ctx.events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: viewKey, rangeKey },
        });
        return;
      }
      diagnostics.endRequest(tracked, fetchOutcome(result));
      if (!result.ok) {
        if (result.error.kind === "aborted") return;
        dispatchError(viewKey, rangeKey, result.error);
        return;
      }
      const response = result.value;
      projection.setAdapterPinned(response);
      if (response.kind !== "flat") {
        dispatchError(
          viewKey,
          rangeKey,
          gridError("validation", "Adapter returned a grouped response for a flat query."),
        );
        return;
      }
      if (response.totalCount !== undefined) estimatedTotal = response.totalCount;
      const itemCount = response.rows.length;
      const terminal =
        itemCount < range.limit || (range.kind === "cursor" && response.nextCursor === undefined);
      if (terminal) {
        const observed = startIndex + itemCount;
        if (observedTerminal === undefined || observed > observedTerminal) {
          observedTerminal = observed;
        }
      }
      const fetchedAt = ctx.scheduler.now();
      const successData: Parameters<RowCache<TRow>["commitSuccess"]>[2] = { fetchedAt, terminal };
      successData.rows = response.rows;
      successData.rowIdByIndex = response.rows.map((r) => ctx.getRowId(r));
      if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
      if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
      if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
      rowCache.commitSuccess(viewKey, rangeKey, successData);
      projection.refresh();
      store.dispatch({ kind: "visible-range-success", viewQueryKey: viewKey, fetchedAt });
      projection.republish();
      onApplied?.();
    });
  };

  /** Removes evicted blocks' rows from the materialized entries and notes them (refetchAfterEviction). */
  const evictBlocks = (): void => {
    // `evict` asks `retained` for every row of every candidate: only when over the cap.
    if (blockCache.getCounters().resident <= policy.maxBlocks) return;
    for (const block of blockCache.evict()) {
      const b = block.key.blockIndex;
      rowCache.delete(block.key.queryKey, blockRangeKey(b));
      diagnostics.noteEvicted(`${block.key.queryKey}|root|${b * geometry.blockSize}`);
    }
  };

  /** A structural patch shifted or dropped entries: blocks whose aligned entry is gone are missing. */
  const syncBlocksFromRows = (viewKey: string): void => {
    for (const block of blockCache.blocks(viewKey, "root")) {
      if (block.state === "loading") continue;
      const b = block.key.blockIndex;
      const entry = rowCache.get(viewKey, blockRangeKey(b));
      if (block.rows.length === 0 && entry === undefined) continue;
      if (entry?.startIndex !== b * geometry.blockSize) blockCache.remove(block.key);
    }
  };

  /** Drops entries overlapping `[start, end)` other than `keep` (unaligned rows a block supersedes). */
  const supersede = (viewKey: string, start: number, end: number, keep: string): void => {
    const stale: string[] = [];
    rowCache.forEach(viewKey, (rangeKey, entry) => {
      if (rangeKey === keep || entry.length === 0) return;
      if (entry.startIndex < end && entry.startIndex + entry.length > start) stale.push(rangeKey);
    });
    for (const rangeKey of stale) rowCache.delete(viewKey, rangeKey);
  };

  /**
   * Issues one request for `count` contiguous blocks (D-7 amended) and splits the response back
   * into blocks. Each block applies only while loading at the request's epoch (INV-3).
   */
  const issueBlocks = (run: BlockRun, reason: FetchReason, onApplied?: () => void): void => {
    const viewKey = query.rowKey();
    const epoch = diagnostics.epoch();
    const accepted: number[] = [];
    for (let b = run.first; b < run.first + run.count; b += 1) {
      // D-3 duplicate rule: never a second request for a loading or ready block.
      if (blockCache.request(blockKey(viewKey, b), epoch)) accepted.push(b);
      else if (accepted.length > 0) break;
    }
    if (accepted.length === 0) return;
    const first = accepted[0]!;
    const count = accepted.length;
    const bs = geometry.blockSize;
    const range: Range = { kind: "offset", offset: first * bs, limit: count * bs };
    const controller = new AbortController();
    const flight: BlockFlight = { controller, viewKey, first, count };
    blockFlights.add(flight);
    const settleBlocks = (fn: (key: BlockKey, b: number, i: number) => void): void => {
      for (let i = 0; i < count; i += 1) fn(blockKey(viewKey, first + i), first + i, i);
    };
    const { request: tracked, result: pending } = request(
      {
        reason,
        queryKey: viewKey,
        scope: "root",
        block: first,
        priority: run.priority,
        dedupeKey: `${viewKey}|root|${first * bs}`,
      },
      query.toQuery(range),
      controller.signal,
    );
    void pending.then((result) => {
      blockFlights.delete(flight);
      if (deps.isDestroyed()) {
        diagnostics.endRequest(tracked, "cancelled");
        return;
      }
      if (epoch !== diagnostics.epoch() || viewKey !== query.rowKey()) {
        diagnostics.endRequest(tracked, staleOutcome(result));
        // Blocks still loading at this request's epoch go back to missing (or stale).
        settleBlocks((key) => {
          const block = blockCache.get(key);
          if (block?.state === "loading" && block.epoch === epoch) blockCache.abort(key);
        });
        ctx.events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: viewKey, rangeKey: `offset|${range.offset}|${range.limit}` },
        });
        return;
      }
      const fail = (error: GridError): void => {
        // INV-15: the error belongs to these blocks. A failed revalidation keeps its rows.
        settleBlocks((key, b) => {
          if (blockCache.reject(key, epoch, error) !== "applied") return;
          if (blockCache.get(key)!.rows.length > 0) return;
          rowCache.markLoading(viewKey, blockRangeKey(b), blockRange(b), b * bs);
          rowCache.commitError(viewKey, blockRangeKey(b), error);
        });
        const visibleBlocks = lastVisible ?? Array.from({ length: count }, (_, i) => first + i);
        if (windowFailedWithoutRows(viewKey, visibleBlocks)) {
          store.dispatch({ kind: "visible-range-error", viewQueryKey: viewKey, error });
        } else {
          syncWindowError(viewKey);
        }
      };
      diagnostics.endRequest(tracked, fetchOutcome(result));
      if (!result.ok) {
        if (result.error.kind === "aborted") {
          settleBlocks((key) => blockCache.reject(key, epoch, result.error));
          return;
        }
        fail(result.error);
        return;
      }
      const response = result.value;
      projection.setAdapterPinned(response);
      if (response.kind !== "flat") {
        fail(gridError("validation", "Adapter returned a grouped response for a flat query."));
        return;
      }
      if (response.totalCount !== undefined) estimatedTotal = response.totalCount;
      const rows = response.rows;
      const terminal = rows.length < range.limit;
      if (terminal) {
        const observed = range.offset + rows.length;
        if (observedTerminal === undefined || observed > observedTerminal) {
          observedTerminal = observed;
        }
      }
      const fetchedAt = ctx.scheduler.now();
      settleBlocks((key, b, i) => {
        const slice = rows.slice(i * bs, (i + 1) * bs);
        if (blockCache.resolve(key, epoch, slice) !== "applied") return;
        const rangeKey = blockRangeKey(b);
        if (slice.length === 0) {
          rowCache.delete(viewKey, rangeKey);
          return;
        }
        supersede(viewKey, b * bs, (b + 1) * bs, rangeKey);
        rowCache.markLoading(viewKey, rangeKey, blockRange(b), b * bs);
        const data: Parameters<RowCache<TRow>["commitSuccess"]>[2] = {
          fetchedAt,
          terminal: terminal && (i + 1) * bs >= rows.length,
          rows: slice,
          rowIdByIndex: slice.map((r) => ctx.getRowId(r)),
        };
        if (response.totalCount !== undefined) data.totalCount = response.totalCount;
        rowCache.commitSuccess(viewKey, rangeKey, data);
      });
      evictBlocks();
      retryAttempt = 0;
      projection.refresh();
      // INV-15: an off-window success does not clear a window that failed with nothing on screen.
      if (lastVisible === undefined || !windowFailedWithoutRows(viewKey, lastVisible)) {
        store.dispatch({ kind: "visible-range-success", viewQueryKey: viewKey, fetchedAt });
        syncWindowError(viewKey);
      }
      projection.republish();
      onApplied?.();
    });
  };

  /**
   * INV-15: the grid-level `error` state only when every visible block failed and nothing is on
   * screen for them (no revalidated rows, no `lastGood` of the previous key).
   */
  const windowFailedWithoutRows = (viewKey: string, visible: readonly number[]): boolean => {
    if (visible.length === 0) return false;
    for (const b of visible) {
      const block = blockCache.get(blockKey(viewKey, b));
      if (block?.state !== "error" || block.rows.length > 0) return false;
    }
    if (blockCache.displayKey() !== viewKey) return false;
    const qs = store.getSnapshot().queryState;
    return !(qs.kind === "refreshing" && qs.lastGood !== undefined);
  };

  /** The first error among the visible blocks (the inline "Try again" row), if any. */
  const windowErrorOf = (viewKey: string): GridError | undefined => {
    for (const b of lastVisible ?? []) {
      const block = blockCache.get(blockKey(viewKey, b));
      if (block?.state === "error" && block.error !== undefined) return block.error;
    }
    return undefined;
  };

  /** Publishes (or clears) `queryState.blockError` for the window; no-op when unchanged. */
  const syncWindowError = (viewKey: string): void => {
    const qs = store.getSnapshot().queryState;
    if (qs.kind !== "success" && qs.kind !== "refreshing") return;
    const error = windowErrorOf(viewKey);
    if (qs.blockError === error) return;
    store.dispatch({ kind: "block-error", viewQueryKey: viewKey, error });
  };

  /** Requestable now: missing or stale, or loading under an older epoch (aborted by a halt). */
  const isMissingBlock = (viewKey: string, b: number): boolean => {
    const key = blockKey(viewKey, b);
    const state = blockCache.stateOf(key);
    if (state === "missing" || state === "stale") return true;
    // D-P3-4: an errored block is re-requested only by an explicit retry or refresh.
    if (state === "error") return retryPending;
    return state === "loading" && blockCache.get(key)!.epoch !== diagnostics.epoch();
  };

  const armSettle = (): void => {
    cancelSettle?.();
    cancelSettle = tasks.after(policy.settleMs, () => {
      cancelSettle = undefined;
      velocity = 0;
      schedulePlan();
    });
  };

  /** Block-aligned plan (flat random-access): demand, prefetch, read-ahead, abort, fling. */
  const planBlocks = (
    snap: GridSnapshot<TRow>,
    viewKey: string,
    planReason: FetchReason,
    scrollDelta: number,
  ): boolean => {
    const bs = geometry.blockSize;
    const total = estimatedTotal ?? observedTerminal;
    const blockCount = total !== undefined ? Math.ceil(total / bs) : undefined;
    const totalRows = projection.scrollExtent(snap, { provisional: true });
    const w = viewport.planRange(snap.viewport, totalRows, policy.overscanRows);
    const pinned = blocksForWindow({
      first: w.firstIndex,
      last: w.lastIndex,
      overscanRows: 0,
      blockSize: bs,
      totalCount: total,
    });
    const visible = blocksForWindow({
      first: w.firstVisibleIndex,
      last: w.lastVisibleIndex,
      overscanRows: 0,
      blockSize: bs,
      totalCount: total,
    });
    lastVisible = visible;
    const pinnedKeys = pinned.map((b) => blockKey(viewKey, b));
    blockCache.pin(pinnedKeys);
    // LRU touch on projection: the window's blocks are the projected ones.
    blockCache.touch(pinnedKeys);

    // Velocity (rows/s). A scroll after more than settleMs of quiet is a new gesture (a jump).
    const now = ctx.scheduler.now();
    if (scrollDelta !== 0) {
      const dt = lastScrollAt === undefined ? 0 : now - lastScrollAt;
      const rowsMoved = Math.abs(scrollDelta) / Math.max(1, snap.viewport.rowHeight);
      velocity = dt > 0 && dt <= policy.settleMs ? (rowsMoved / dt) * 1000 : 0;
      lastScrollAt = now;
    } else if (lastScrollAt !== undefined && now - lastScrollAt >= policy.settleMs) {
      velocity = 0;
    }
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
    for (const flight of blockFlights) {
      if (flight.viewKey !== viewKey) continue;
      let kept = false;
      for (let b = flight.first; b < flight.first + flight.count && !kept; b += 1) {
        kept = keep.has(b);
      }
      if (kept) continue;
      blockFlights.delete(flight);
      flight.controller.abort();
      for (let b = flight.first; b < flight.first + flight.count; b += 1) {
        blockCache.abort(blockKey(viewKey, b));
      }
    }

    // Fling: nothing is fetched until the velocity settles (one timer, re-armed per scroll).
    if (velocity > policy.flingVelocity) {
      armSettle();
      return false;
    }
    syncWindowError(viewKey);

    const runs = planBlockRuns({
      pinned,
      visible,
      direction,
      prefetchBlocks: direction === "none" ? 0 : prefetchCount,
      maxBlocksPerRequest: geometry.maxBlocksPerRequest,
      blockCount,
      isMissing: (b) => isMissingBlock(viewKey, b),
    });
    retryPending = false;
    for (const run of runs) {
      // Re-entry into blocks a revalidate left stale (D-27): the stale-revalidate reason.
      let staleRun = planReason.kind === "window";
      for (let b = run.first; b < run.first + run.count && staleRun; b += 1) {
        staleRun = blockCache.stateOf(blockKey(viewKey, b)) === "stale";
      }
      issueBlocks(run, staleRun ? { kind: "stale-revalidate", cause: "refresh" } : planReason);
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
      request,
      geometry: () => geometry,
      keepAliveBlocks: policy.keepAliveBlocks,
      isDestroyed: deps.isDestroyed,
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
      onRootResponse: (response) => projection.setAdapterPinned(response),
      onSettled(result) {
        if (result.ok) {
          retryAttempt = 0;
          // Whatever the answer revealed (children of expanded groups) loads at once.
          publishGroupedAfter(grouped().plan({ kind: "window", direction: "down" }, false));
        } else publishGrouped();
      },
      onLanded(prefix, firstOffset, count) {
        const focused = store.getSnapshot().focusedCell?.rowId;
        if (focused === undefined || !focused.startsWith(prefix)) return;
        const offset = Number(focused.slice(prefix.length));
        if (!(offset >= firstOffset && offset < firstOffset + count)) return;
        const index = deps.groups().indexOf(focused);
        const row = index === undefined ? undefined : deps.groups().rowAt(index);
        if (row !== undefined && row.rowId !== focused) deps.moveFocus(row.rowId);
      },
    }));

  let cancelGroupedPublish: (() => void) | undefined;
  const publishGrouped = (): void => {
    cancelGroupedPublish?.();
    cancelGroupedPublish = undefined;
    const viewKey = query.rowKey();
    const qs = store.getSnapshot().queryState;
    const error = grouped().failedWithoutRows();
    if (error !== undefined && !(qs.kind === "refreshing" && qs.lastGood !== undefined)) {
      store.dispatch({ kind: "visible-range-error", viewQueryKey: viewKey, error });
      viewport.publishPending();
      return;
    }
    const hasRoot = deps.groups().hasRoot();
    if (hasRoot && qs.kind !== "success") {
      const fetchedAt = ctx.scheduler.now();
      store.dispatch({ kind: "visible-range-success", viewQueryKey: viewKey, fetchedAt });
    }
    const blockError = grouped().windowError();
    const state = store.getSnapshot().queryState;
    if (
      (state.kind === "success" || state.kind === "refreshing") &&
      state.blockError !== blockError
    ) {
      store.dispatch({ kind: "block-error", viewQueryKey: viewKey, error: blockError });
    }
    if (hasRoot) projection.republish();
    else viewport.publishPending();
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
    const now = ctx.scheduler.now();
    if (scrollDelta !== 0) {
      const dt = lastScrollAt === undefined ? 0 : now - lastScrollAt;
      const rowsMoved = Math.abs(scrollDelta) / Math.max(1, snap.viewport.rowHeight);
      velocity = dt > 0 && dt <= policy.settleMs ? (rowsMoved / dt) * 1000 : 0;
      lastScrollAt = now;
    } else if (lastScrollAt !== undefined && now - lastScrollAt >= policy.settleMs) {
      velocity = 0;
    }
    if (velocity > policy.flingVelocity) {
      armSettle();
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
    if (stateKeyMatches && rowCache.loadedRowCount(viewKey) > 0) {
      // Already `success` for this key: nothing to transition (a new state object every frame
      // made every subscriber re-run and chrome re-render while scrolling).
      if (snap.queryState.kind !== "success") {
        store.dispatch({
          kind: "visible-range-success",
          viewQueryKey: viewKey,
          fetchedAt: ctx.scheduler.now(),
        });
      }
      projection.republish();
    } else {
      viewport.publishPending();
    }
  };

  const planAndFetch = (): void => {
    if (!ctx.isLive()) return;
    pendingPlanCancel = undefined;
    const snap = viewport.withLive(store.getSnapshot());

    // Total rows for the scroll extent. Before a new random-access view has a count, provision
    // enough rows to issue the first visible request.
    const totalRows = projection.scrollExtent(snap, { provisional: true });
    const visible = viewport.planRange(snap.viewport, totalRows, prefetchRows);

    // FetchReason for every request of this plan (INV-1).
    const scrollTop = snap.viewport.scrollTop;
    const scrollDelta = scrollTop - lastPlannedScrollTop;
    lastPlannedScrollTop = scrollTop;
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
        viewport.publishPending();
        return;
      }
      // INV-15: a window whose blocks all failed, with nothing on screen, is the grid error.
      const failed = windowFailedWithoutRows(viewKey, lastVisible ?? [])
        ? windowErrorOf(viewKey)
        : undefined;
      if (failed !== undefined) {
        store.dispatch({ kind: "visible-range-error", viewQueryKey: viewKey, error: failed });
        viewport.publishPending();
        return;
      }
      publishCached(snap, viewKey);
      syncWindowError(viewKey);
      return;
    }
    let ranges: Range[];
    if (plannerMode === "random-access") {
      const loadedRanges: { offset: number; length: number }[] = [];
      rowCache.forEach(viewKey, (_key, entry) => {
        if (entry.state === "success" && entry.range.kind === "offset") {
          loadedRanges.push({ offset: entry.startIndex, length: entry.length });
        }
      });
      ranges = planRanges("random-access", {
        visibleRange: visible,
        maxRowsPerRequest,
        loadedRanges,
      });
    } else {
      const terminalReached =
        observedTerminal !== undefined && rowCache.loadedRowCount(viewKey) >= observedTerminal;
      if (ctx.capabilities().pagination === "cursor") {
        const cursor = rowCache.entriesByStartIndex(viewKey).at(-1)?.nextCursor;
        ranges = planRanges("incremental-window", {
          pagination: "cursor",
          direction: "next",
          ...(cursor !== undefined ? { cursor } : {}),
          maxRowsPerRequest,
          terminalReached,
        });
      } else {
        ranges = planRanges("incremental-window", {
          pagination: "offset",
          loadedRowCount: rowCache.loadedRowCount(viewKey),
          maxRowsPerRequest,
          terminalReached,
        });
      }
    }

    if (ranges.length === 0) {
      publishCached(snap, viewKey);
      return;
    }

    // Offset ranges still in flight for this key at the current epoch. A planned range they
    // contain requests nothing: its response lands and is never dropped for a later plan of the
    // same key (D-P1-1).
    let inFlightOffsets: { start: number; end: number }[] | undefined;
    const coveredInFlight = (range: Range): boolean => {
      if (range.kind !== "offset") return false;
      if (inFlightOffsets === undefined) {
        const found: { start: number; end: number }[] = [];
        rowCache.forEach(viewKey, (rangeKey, entry) => {
          if (entry.state !== "loading" || entry.range.kind !== "offset") return;
          if (!inFlight.has(`${viewKey}|${rangeKey}`)) return;
          found.push({ start: entry.range.offset, end: entry.range.offset + entry.range.limit });
        });
        inFlightOffsets = found;
      }
      const end = range.offset + range.limit;
      return inFlightOffsets.some((f) => f.start <= range.offset && end <= f.end);
    };
    for (const range of ranges) {
      const rangeKeyResult = canonicalizeRange(range);
      if (!rangeKeyResult.ok) continue;
      const rangeKey = rangeKeyResult.value;
      if (inFlight.has(`${viewKey}|${rangeKey}`)) continue;
      if (coveredInFlight(range)) continue;
      if (rowCache.get(viewKey, rangeKey)?.state === "success") continue;
      const startIndex = range.kind === "offset" ? range.offset : rowCache.loadedRowCount(viewKey);
      issue(range, rangeKey, startIndex, planReason);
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
      issueBlocks({ first, count, priority: "visible" }, reason, schedulePlan);
      return;
    }
    const rangeKeyResult = canonicalizeRange(range);
    if (!rangeKeyResult.ok) return;
    const rangeKey = rangeKeyResult.value;
    if (inFlight.has(`${query.rowKey()}|${rangeKey}`)) return;
    issue(range, rangeKey, range.kind === "offset" ? range.offset : 0, reason, schedulePlan);
  };

  const abortInFlight = (): void => {
    groupFetch?.abort();
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    for (const flight of blockFlights) {
      flight.controller.abort();
      for (let b = flight.first; b < flight.first + flight.count; b += 1) {
        blockCache.abort(blockKey(flight.viewKey, b));
      }
    }
    blockFlights.clear();
  };

  const reset = (kind: ResetKind): void => {
    if (kind !== "adapter-swap") abortInFlight();
    resetTotals();
    // An invalidated grouped view keeps its rows and counts until the new ones land.
    if (kind !== "invalidate") groupFetch?.reset();
    if (kind === "invalidate" || kind === "refresh") {
      rowCache.clear(query.rowKey());
      blockCache.clear(query.rowKey());
    }
    if (kind === "query") cancelPlan();
  };

  const view: typeof cache = {
    ...cache,
    applyStructural(viewKey, patch) {
      const result = cache.applyStructural(viewKey, patch);
      syncBlocksFromRows(viewKey);
      return result;
    },
    clear(viewKey) {
      cache.clear(viewKey);
      blockCache.clear(viewKey);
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
      schedulePlan();
    },
    initial,
    request,
    totals: () => ({
      ...(estimatedTotal !== undefined ? { estimated: estimatedTotal } : {}),
      ...(observedTerminal !== undefined ? { observedTerminal } : {}),
    }),
    groupedTotal: () => groupFetch?.totalCount(),
    expansionChanged(kind) {
      // Not running (INV-2): show the expansion; start() loads it. A pending plan loads it too.
      if (!ctx.isLive() || pendingPlanCancel || kind === "bulk") {
        if (deps.groups().hasRoot()) projection.republish();
      }
      if (!ctx.isLive() || pendingPlanCancel) return;
      publishGroupedAfter(grouped().plan({ kind: "window", direction: "down" }, false));
    },
    invalidate(reason, source = "adapter") {
      diagnostics.bumpEpoch();
      noteReason(
        reason !== undefined
          ? { kind: "invalidate", source, detail: reason }
          : { kind: "invalidate", source },
      );
      deps.resetForRefetch("invalidate");
      schedulePlan();
    },
    refresh(mode = "reset") {
      diagnostics.bumpEpoch();
      noteReason({ kind: "refresh", mode, source: "api" });
      retryPending = false;
      if (mode === "revalidate" && query.isGrouped()) {
        abortInFlight();
        deps.groups().revalidate();
        schedulePlan();
        return;
      }
      if (mode === "revalidate" && blockMode()) {
        // Stale-while-revalidate (D-27): rows stay; in-flight responses of the old epoch drop.
        abortInFlight();
        // The count is revalidated too: a shrink (E-24) must not be held up by the old end.
        observedTerminal = undefined;
        blockCache.markAllStale(query.rowKey());
        // Error blocks without rows are re-requested like stale ones.
        for (const block of blockCache.blocks(query.rowKey(), "root")) {
          if (block.state === "error") blockCache.remove(block.key);
        }
        syncWindowError(query.rowKey());
        schedulePlan();
        return;
      }
      deps.resetForRefetch("refresh");
      schedulePlan();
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
      cancelSettle = undefined;
      velocity = 0;
      lastScrollAt = undefined;
      abortInFlight();
      rowCache.dropLoading();
      requestScheduler.cancelOwner(owner);
    },
    start() {
      tasks.frame(() => {
        const key = query.rowKey();
        if (query.isGrouped()) {
          if (deps.groups().hasRoot()) planAndFetch();
          else initial();
          return;
        }
        if (
          rowCache.entriesByStartIndex(key).length === 0 &&
          blockCache.blocks(key, "root").length === 0
        ) {
          initial();
        } else planAndFetch();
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
