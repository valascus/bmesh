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
import { gridError } from "../adapter/errors";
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
import { getRenderRowId } from "../grid/render-row";
import { createRowCache, type RowCache } from "../grid/row-cache";
import type { LegacyProjection } from "../projection/projection";
import type { ViewportController } from "../virtualizer/viewport-controller";
import { createBlockCacheView } from "./block-cache-view";

export interface FetchSchedulerOptions {
  readonly maxRowsPerRequest: number;
  readonly maxCachedRanges: number;
  readonly maxLoadedRows?: number | undefined;
  readonly prefetchRows: number;
  readonly initialRange?: Range | undefined;
}

export interface FetchSchedulerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "toQuery" | "isGrouped">;
  readonly tasks: TaskScope;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    dispatch(event: StateEvent<TRow>): void;
  };
  readonly viewport: Pick<ViewportController<TRow>, "withLive" | "planRange" | "publishPending">;
  readonly projection: Pick<
    LegacyProjection<TRow>,
    "scrollExtent" | "setAdapterPinned" | "entryRenderRows" | "refresh" | "republish"
  >;
  readonly groupTree: { prune(): void };
  /**
   * The coordinated data reset of an invalidate / refresh (`resetData(kind)` plus the store's
   * invalidated query state). The scheduler bumps the epoch and notes the reason first.
   */
  resetForRefetch(kind: "invalidate" | "refresh"): void;
  isDestroyed(): boolean;
  readonly options: FetchSchedulerOptions;
}

export interface GridFetchScheduler<TRow> extends FetchScheduler<TRow> {
  /** Invalidates the current key and replans (adapter `onInvalidate`, live patches, api). */
  invalidate(
    reason?: string,
    source?: Extract<FetchReason, { kind: "invalidate" }>["source"],
  ): void;
  /** `refetch()`: clears the current key's blocks and replans with a `refresh` reason. */
  refresh(): void;
  /** stop / destroy / adapter swap: cancels frames, aborts requests, drops `loading` blocks. */
  halt(): void;
  /** First fetch after start / adapter swap: the initial range when nothing is cached, else a plan. */
  start(): void;
  /** Adapter swap: rebuilds the cache for a new planner mode, else clears it. */
  swapAdapter(capabilities: AdapterCapabilities): void;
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
  const buildRowCache = (mode: PlannerMode): RowCache<TRow> =>
    createRowCache<TRow>(
      options.maxLoadedRows !== undefined
        ? {
            mode,
            maxCachedRanges,
            maxLoadedRows: options.maxLoadedRows,
            onEvict: noteBlockEvicted,
          }
        : { mode, maxCachedRanges, onEvict: noteBlockEvicted },
    );
  // `let`: rebuilt by `swapAdapter` when the new adapter selects a different planner mode.
  let rowCache = buildRowCache(plannerMode);
  const cache = createBlockCacheView<TRow>({
    cache: () => rowCache,
    viewKey: () => query.rowKey(),
  });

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
  let groupCount: number | undefined;
  const resetTotals = (): void => {
    estimatedTotal = undefined;
    observedTerminal = undefined;
    groupCount = undefined;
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
  const request: FetchScheduler<TRow>["request"] = (init, rowQuery, signal) => {
    const tracked = trackedRequest(init);
    diagnostics.beginRequest(tracked);
    const result = ctx.adapter().getRows(rowQuery, { signal, reason: init.reason });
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
      const expectsGrouped = query.isGrouped();
      if (expectsGrouped && response.kind !== "grouped") {
        dispatchError(
          viewKey,
          rangeKey,
          gridError("validation", "Adapter returned a flat response for a grouped query."),
        );
        return;
      }
      if (!expectsGrouped && response.kind !== "flat") {
        dispatchError(
          viewKey,
          rangeKey,
          gridError("validation", "Adapter returned a grouped response for a flat query."),
        );
        return;
      }
      if (response.totalCount !== undefined) estimatedTotal = response.totalCount;
      if (response.kind === "grouped" && response.groupCount !== undefined) {
        groupCount = response.groupCount;
      }
      const itemCount = response.kind === "flat" ? response.rows.length : response.groups.length;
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
      if (response.kind === "flat") {
        successData.rows = response.rows;
        successData.rowIdByIndex = response.rows.map((r) => ctx.getRowId(r));
      } else {
        const renderRows = projection.entryRenderRows({ groups: response.groups });
        successData.groups = response.groups;
        successData.rowIdByIndex = renderRows.map(getRenderRowId);
        successData.length = renderRows.length;
      }
      if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
      if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
      if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
      rowCache.commitSuccess(viewKey, rangeKey, successData);
      if (response.kind === "grouped") deps.groupTree.prune();
      projection.refresh();
      store.dispatch({ kind: "visible-range-success", viewQueryKey: viewKey, fetchedAt });
      projection.republish();
      onApplied?.();
    });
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
      // No new fetches; project the cached visible range so the snapshot is up to date.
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
    const range: Range =
      options.initialRange ??
      (ctx.capabilities().pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: maxRowsPerRequest }
        : { kind: "offset", offset: 0, limit: maxRowsPerRequest });
    const reason = firstFetchReason;
    firstFetchReason = { kind: "initial" };
    const rangeKeyResult = canonicalizeRange(range);
    if (!rangeKeyResult.ok) return;
    const rangeKey = rangeKeyResult.value;
    if (inFlight.has(`${query.rowKey()}|${rangeKey}`)) return;
    issue(range, rangeKey, range.kind === "offset" ? range.offset : 0, reason, schedulePlan);
  };

  const abortInFlight = (): void => {
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
  };

  const reset = (kind: ResetKind): void => {
    if (kind !== "adapter-swap") abortInFlight();
    resetTotals();
    if (kind === "invalidate" || kind === "refresh") rowCache.clear(query.rowKey());
    if (kind === "query") cancelPlan();
  };

  return {
    cache,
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
      ...(groupCount !== undefined ? { groupCount } : {}),
    }),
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
    refresh() {
      diagnostics.bumpEpoch();
      noteReason({ kind: "refresh", mode: "reset", source: "api" });
      deps.resetForRefetch("refresh");
      schedulePlan();
    },
    halt() {
      tasks.cancelAll();
      pendingPlanCancel = undefined;
      abortInFlight();
      rowCache.dropLoading();
    },
    start() {
      tasks.frame(() => {
        if (rowCache.entriesByStartIndex(query.rowKey()).length === 0) initial();
        else planAndFetch();
      });
    },
    swapAdapter(capabilities) {
      firstFetchReason = { kind: "adapter-swap" };
      const nextMode = selectPlanner(capabilities);
      if (nextMode !== plannerMode) {
        plannerMode = nextMode;
        rowCache = buildRowCache(nextMode);
      } else {
        rowCache.clear();
      }
    },
    reset,
    dispose: () => tasks.cancelAll(),
  };
};
