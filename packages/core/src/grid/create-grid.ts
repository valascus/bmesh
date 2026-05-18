import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { FilterExpr, GroupClause, Query, Range, SortClause } from "../adapter/query";
import { getColumnValue } from "../columns/column-def";
import type { Patch, PatchObserver } from "../live/patch";
import {
  deserializeSelection,
  serializeSelection,
  type GridState,
  type GridStateSelection,
  type RangeSelection,
  type Selection,
} from "../selection/selection";
import { computeColumnLayout, type ColumnLayoutState } from "./column-layout";
import { normalizeColumns } from "./column-normalization";
import type { FormatContext, NormalizedColumn } from "./column-overlay";
import { defaultFormatValue } from "./default-format-value";
import type { GridDiagnosticEvent } from "./diagnostic";
import {
  createChannel,
  type GridScrollEvent,
  type RowClickEvent,
  type RowFocusEvent,
  type SelectionChangeEvent,
  type SortChangeEvent,
} from "./events";
import type { CreateGridOptions, GridApi } from "./grid-api";
import type { GridSnapshot } from "./grid-snapshot";
import { reduceQueryState, type LastGoodSnapshot, type StateEvent } from "./grid-state-machine";
import { createHighlightStore } from "./highlights";
import { createPatchQueue } from "./patch-queue";
import { canonicalizeQuery, canonicalizeRange, canonicalizeViewQuery } from "./query-key";
import {
  computeTotalForScrollExtent,
  planRanges,
  selectPlanner,
  type PlannerMode,
} from "./range-planner";
import { createRowCache } from "./row-cache";
import { createDefaultScheduler } from "./scheduler";
import { createSubscriptionsStore } from "./subscriptions";
import { computeVisibleRange, type ViewportState } from "./viewport";

export class GridConfigError extends Error {
  override readonly name = "GridConfigError";
  readonly gridError: GridError;
  constructor(gridError_: GridError) {
    super(gridError_.message);
    this.gridError = gridError_;
  }
}

interface ExtractedStateRefs {
  sortIds: readonly string[];
  filterIds: readonly string[];
  groupIds: readonly string[];
  aggIds: readonly string[];
}

const extractStateRefs = <TRow>(state?: GridState<TRow>): ExtractedStateRefs => {
  if (!state) return { sortIds: [], filterIds: [], groupIds: [], aggIds: [] };
  const sortIds = (state.sort ?? []).map((s) => s.field as unknown as string);
  const filterIds: string[] = [];
  const visit = (expr: FilterExpr<TRow> | undefined): void => {
    if (!expr) return;
    if (expr.kind === "predicate") {
      filterIds.push(expr.predicate.field as unknown as string);
      return;
    }
    if (expr.kind === "not") visit(expr.child);
    else for (const c of expr.children) visit(c);
  };
  visit(state.filter);
  const groupIds = (state.groupBy ?? []).map((g) => g.field as unknown as string);
  // GridState doesn't track aggregations yet; reserved for future.
  return { sortIds, filterIds, groupIds, aggIds: [] };
};

const defaultColumnsState = <TRow>(
  normalized: readonly NormalizedColumn<TRow>[],
): GridState<TRow>["columns"] => ({
  order: normalized.map((c) => c.id),
  widths: {},
  hidden: [],
  pinned: {},
});

const buildRowIdByIndex = <TRow>(
  rows: readonly TRow[],
  getRowId: (row: TRow) => string,
  precomputed?: readonly string[],
): readonly string[] => {
  if (precomputed && precomputed.length === rows.length) return precomputed;
  return rows.map(getRowId);
};

const visibleColumnCount = <TRow>(layout: ColumnLayoutState<TRow>): number =>
  layout.visibleStart.length + layout.visibleMain.length + layout.visibleEnd.length;

const sortClausesEqual = <TRow>(
  a: readonly SortClause<TRow>[] | undefined,
  b: readonly SortClause<TRow>[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  return a.every((clause, index) => {
    const other = b[index];
    return (
      other !== undefined && clause.field === other.field && clause.direction === other.direction
    );
  });
};

const stringSetsEqual = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
};

const rangesEqual = (
  a: readonly RangeSelection[] | undefined,
  b: readonly RangeSelection[] | undefined,
): boolean => {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((range, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      range.anchor.rowId === other.anchor.rowId &&
      range.anchor.columnId === other.anchor.columnId &&
      range.focus.rowId === other.focus.rowId &&
      range.focus.columnId === other.focus.columnId
    );
  });
};

const selectionQueriesEqual = <TRow>(a: Query<TRow>, b: Query<TRow>): boolean => {
  const left = canonicalizeQuery(a);
  const right = canonicalizeQuery(b);
  return left.ok && right.ok && left.value === right.value;
};

const selectionsEqual = <TRow>(a: Selection<TRow>, b: Selection<TRow>): boolean => {
  if (a === b) return true;
  if (a.kind === "explicit" && b.kind === "explicit") {
    return (
      stringSetsEqual(a.rowIds, b.rowIds) &&
      rangesEqual(a.ranges, b.ranges) &&
      a.rowAnchorId === b.rowAnchorId
    );
  }
  if (a.kind === "all-matching" && b.kind === "all-matching") {
    return (
      stringSetsEqual(a.excludedRowIds, b.excludedRowIds) && selectionQueriesEqual(a.query, b.query)
    );
  }
  return false;
};

export const createGrid = <TRow>(options: CreateGridOptions<TRow>): GridApi<TRow> => {
  const adapter = options.adapter;
  const getRowId = options.getRowId;
  const enabled = options.enabled !== false;
  const locale = options.locale ?? "en-US";
  const messages = options.messages ?? {};
  const rowHeight = options.rowHeight ?? 32;
  const prefetchRows = options.prefetchRows ?? 50;
  const maxRowsPerRequest = options.maxRowsPerRequest ?? 500;
  const maxCachedRanges = options.maxCachedRanges ?? 8;
  const filterDebounceMs = options.filterDebounceMs ?? 150;
  const sortDebounceMs = options.sortDebounceMs ?? 0;
  const scheduler = options.scheduler ?? createDefaultScheduler();
  let currentOverlays = options.columns ?? [];

  // Validate Phase 2 scope on initialState.
  if (options.initialState?.groupBy && options.initialState.groupBy.length > 0) {
    throw new GridConfigError(
      gridError("validation", "Grouped rendering is not yet supported (Phase 8)."),
    );
  }

  const stateRefs = extractStateRefs(options.initialState);
  const normalizeResult = normalizeColumns<TRow>({
    schema: adapter.columns,
    overlays: currentOverlays,
    stateRefs,
  });
  if (!normalizeResult.ok) throw new GridConfigError(normalizeResult.error);
  let normalized = normalizeResult.value;

  const capabilities: AdapterCapabilities = adapter.capabilities;
  const plannerMode: PlannerMode = selectPlanner(capabilities);

  if (
    options.initialState?.selection.kind === "all-matching" &&
    !capabilities.selectAllAcrossPages
  ) {
    throw new GridConfigError(
      gridError("validation", "Adapter does not support all-matching selection across pages."),
    );
  }

  const cacheMaxLoadedRows = options.maxLoadedRows;
  const rowCache = createRowCache<TRow>(
    cacheMaxLoadedRows !== undefined
      ? { mode: plannerMode, maxCachedRanges, maxLoadedRows: cacheMaxLoadedRows }
      : { mode: plannerMode, maxCachedRanges },
  );

  const highlights = createHighlightStore();

  const formatContext: FormatContext = {
    locale,
    messages,
    now: () => scheduler.now(),
  };

  // Build initial view query (filter/sort/groupBy/aggregations).
  let currentViewQuery: {
    filter?: FilterExpr<TRow>;
    sort?: readonly SortClause<TRow>[];
    groupBy?: readonly GroupClause<TRow>[];
  } = {};
  if (options.initialState?.filter !== undefined)
    currentViewQuery.filter = options.initialState.filter;
  if (options.initialState?.sort !== undefined) currentViewQuery.sort = options.initialState.sort;
  // groupBy intentionally empty in Phase 2.

  const computeViewKey = (vq: typeof currentViewQuery): string => {
    const keyResult = canonicalizeViewQuery({
      range: { kind: "offset", offset: 0, limit: 1 },
      ...(vq.filter !== undefined ? { filter: vq.filter } : {}),
      ...(vq.sort !== undefined ? { sort: vq.sort } : {}),
      ...(vq.groupBy !== undefined ? { groupBy: vq.groupBy } : {}),
    });
    if (!keyResult.ok) throw new GridConfigError(keyResult.error);
    return keyResult.value;
  };

  let currentViewQueryKey = computeViewKey(currentViewQuery);

  // Initial viewport with merged options.
  const initialViewport: ViewportState = {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: rowHeight * 20,
    containerWidth: 0,
    rowHeight,
    ...options.initialViewport,
  };

  const initialColumnsState: GridState<TRow>["columns"] =
    options.initialState?.columns ?? defaultColumnsState(normalized);

  const initialColumnLayout: ColumnLayoutState<TRow> = computeColumnLayout(
    normalized,
    initialColumnsState,
    { defaultWidth: 120 },
  );
  if (visibleColumnCount(initialColumnLayout) === 0) {
    throw new GridConfigError(gridError("validation", "At least one column must remain visible."));
  }

  const initialSelection: Selection<TRow> = options.initialState?.selection
    ? deserializeSelection(options.initialState.selection)
    : { kind: "explicit", rowIds: new Set<string>() };

  const initialSnapshot: GridSnapshot<TRow> = {
    queryState: enabled ? { kind: "loading", viewQueryKey: currentViewQueryKey } : { kind: "idle" },
    rows: [],
    rowsStartIndex: 0,
    rowIdByIndex: [],
    viewport: initialViewport,
    columnLayout: initialColumnLayout,
    highlights: highlights.snapshot(),
    messages,
    selection: initialSelection,
  };

  const subscriptionsStore = createSubscriptionsStore<GridSnapshot<TRow>>(initialSnapshot);

  // Event channels (zero-cost when no subscribers).
  const rowClickChannel = createChannel<RowClickEvent>();
  const rowFocusChannel = createChannel<RowFocusEvent<TRow>>();
  const scrollChannel = createChannel<GridScrollEvent>();
  const selectionChangeChannel = createChannel<SelectionChangeEvent<TRow>>();
  const sortChangeChannel = createChannel<SortChangeEvent<TRow>>();
  const diagnosticChannel = createChannel<GridDiagnosticEvent>();

  // Mutable runtime state.
  let destroyed = false;
  let generation = 0;
  let started = false;
  const inFlight = new Map<string, AbortController>();
  const frameCancels = new Set<() => void>();
  const timerCancels = new Set<() => void>();
  let pendingDebounceCancel: (() => void) | undefined;
  let pendingScrollEmitCancel: (() => void) | undefined;
  let pendingPlanCancel: (() => void) | undefined;
  let adapterUnsubscribe: (() => void) | undefined;
  let nextRequestId = 1;

  // Latest totalCount sourced from adapter responses.
  let latestEstimatedTotalCount: number | undefined;
  let latestObservedTerminalCount: number | undefined;
  let currentColumnsState = initialColumnsState;

  // rowId → row map for O(1) getRow lookups.
  const rowById = new Map<string, TRow>();

  const refreshRowByIdFromCache = (): void => {
    rowById.clear();
    rowCache.forEach(currentViewQueryKey, (_key, entry) => {
      if (!entry.rows) return;
      const ids = entry.rowIdByIndex ?? entry.rows.map((r) => getRowId(r));
      for (let i = 0; i < entry.rows.length; i += 1) {
        const row = entry.rows[i];
        const id = ids[i];
        if (row !== undefined && id !== undefined) rowById.set(id, row);
      }
    });
  };

  const buildLastGood = (snap: GridSnapshot<TRow>): LastGoodSnapshot<TRow> | undefined => {
    const qs = snap.queryState;
    if (qs.kind === "success") {
      const lg: LastGoodSnapshot<TRow> = {
        viewQueryKey: qs.viewQueryKey,
        rows: snap.rows,
        fetchedAt: qs.fetchedAt,
      };
      if (snap.totalCount !== undefined) lg.totalCount = snap.totalCount;
      return lg;
    }
    if (qs.kind === "refreshing" || qs.kind === "error") {
      return qs.lastGood;
    }
    return undefined;
  };

  const resetTotalTracking = (): void => {
    latestEstimatedTotalCount = undefined;
    latestObservedTerminalCount = undefined;
  };

  const computeScrollExtentRows = (
    snap: GridSnapshot<TRow>,
    opts?: { provisional?: boolean },
  ): number => {
    if (plannerMode !== "random-access") return rowCache.loadedRowCount(currentViewQueryKey);
    const known = computeTotalForScrollExtent({
      precision: capabilities.totalCount,
      ...(latestEstimatedTotalCount !== undefined
        ? { estimatedTotalCount: latestEstimatedTotalCount }
        : {}),
      ...(latestObservedTerminalCount !== undefined
        ? { observedTerminalCount: latestObservedTerminalCount }
        : {}),
    });
    if (known !== undefined) return known;
    const loaded = rowCache.loadedRowCount(currentViewQueryKey);
    if (!opts?.provisional) return loaded;
    const rowsNeededForViewport =
      Math.ceil(
        (snap.viewport.scrollTop + snap.viewport.containerHeight) / snap.viewport.rowHeight,
      ) + prefetchRows;
    return Math.max(loaded, rowsNeededForViewport);
  };

  const projectVisibleRange = (snap: GridSnapshot<TRow>): GridSnapshot<TRow> => {
    // Compute visible range and project from row cache.
    const totalRows = computeScrollExtentRows(snap);
    const visible = computeVisibleRange(snap.viewport, { totalRows, prefetchRows });
    const rows: TRow[] = [];
    const rowIds: string[] = [];
    let cursor = visible.firstIndex;
    for (const entry of rowCache.entriesByStartIndex(currentViewQueryKey)) {
      if (entry.state !== "success" || !entry.rows) continue;
      const entryEnd = entry.startIndex + entry.length - 1;
      if (entryEnd < cursor) continue;
      if (entry.startIndex > cursor) break;
      const offset = cursor - entry.startIndex;
      const take = Math.min(entryEnd, visible.lastIndex) - cursor + 1;
      if (take <= 0) continue;
      rows.push(...entry.rows.slice(offset, offset + take));
      const ids = buildRowIdByIndex(entry.rows, getRowId, entry.rowIdByIndex);
      rowIds.push(...ids.slice(offset, offset + take));
      cursor += take;
      if (cursor > visible.lastIndex) break;
    }
    if (rows.length === 0) {
      const next: GridSnapshot<TRow> = {
        ...snap,
        rows: [],
        rowsStartIndex: 0,
        rowIdByIndex: [],
      };
      if (capabilities.totalCount !== "none" && totalRows > 0) next.totalCount = totalRows;
      else delete (next as { totalCount?: number }).totalCount;
      return next;
    }
    const next: GridSnapshot<TRow> = {
      ...snap,
      rows,
      rowsStartIndex: visible.firstIndex,
      rowIdByIndex: rowIds,
    };
    if (capabilities.totalCount !== "none" && totalRows > 0) next.totalCount = totalRows;
    else delete (next as { totalCount?: number }).totalCount;
    return next;
  };

  const dispatchQueryEvent = (event: StateEvent<TRow>): void => {
    subscriptionsStore.update((s) => {
      const nextQuery = reduceQueryState(s.queryState, event);
      if (nextQuery === s.queryState) return s;
      return { ...s, queryState: nextQuery };
    });
  };

  const planAndFetch = (): void => {
    if (destroyed || !started) return;
    pendingPlanCancel = undefined;
    const localGen = ++generation;
    const snap = subscriptionsStore.getSnapshot();

    // Compute total rows for scroll-extent. Before a new random-access view has a count,
    // provision enough rows to issue the first visible request.
    const totalRows = computeScrollExtentRows(snap, { provisional: true });

    const visible = computeVisibleRange(snap.viewport, { totalRows, prefetchRows });

    let ranges: Range[];
    if (plannerMode === "random-access") {
      const loadedRanges: { offset: number; length: number }[] = [];
      rowCache.forEach(currentViewQueryKey, (_key, entry) => {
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
      // Incremental.
      const terminalReached =
        latestObservedTerminalCount !== undefined &&
        rowCache.loadedRowCount(currentViewQueryKey) >= latestObservedTerminalCount;
      if (capabilities.pagination === "cursor") {
        const lastEntry = rowCache.entriesByStartIndex(currentViewQueryKey).at(-1);
        const cursor = lastEntry?.nextCursor;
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
          loadedRowCount: rowCache.loadedRowCount(currentViewQueryKey),
          maxRowsPerRequest,
          terminalReached,
        });
      }
    }

    if (ranges.length === 0) {
      // No new fetches needed; project the cached visible range so the snapshot is up-to-date.
      const currentKeyForSuccess = currentViewQueryKey;
      const stateKeyMatches = (() => {
        const qs = snap.queryState;
        return qs.kind !== "idle" && qs.viewQueryKey === currentKeyForSuccess;
      })();
      if (stateKeyMatches && rowCache.loadedRowCount(currentViewQueryKey) > 0) {
        dispatchQueryEvent({
          kind: "visible-range-success",
          viewQueryKey: currentViewQueryKey,
          fetchedAt: scheduler.now(),
        });
        subscriptionsStore.update((s) => projectVisibleRange(s));
      }
      return;
    }

    for (const range of ranges) {
      const rangeKeyResult = canonicalizeRange(range);
      if (!rangeKeyResult.ok) continue;
      const rangeKey = rangeKeyResult.value;
      const inFlightKey = `${currentViewQueryKey}|${rangeKey}`;
      if (inFlight.has(inFlightKey)) continue;
      const existing = rowCache.get(currentViewQueryKey, rangeKey);
      if (existing?.state === "success") continue;

      const controller = new AbortController();
      inFlight.set(inFlightKey, controller);
      const startIndex =
        range.kind === "offset" ? range.offset : rowCache.loadedRowCount(currentViewQueryKey);
      rowCache.markLoading(currentViewQueryKey, rangeKey, range, startIndex);

      const query: Query<TRow> = {
        range,
        ...(currentViewQuery.filter !== undefined ? { filter: currentViewQuery.filter } : {}),
        ...(currentViewQuery.sort !== undefined ? { sort: currentViewQuery.sort } : {}),
      };

      const requestForViewKey = currentViewQueryKey;
      void adapter.getRows(query, { signal: controller.signal }).then((result) => {
        inFlight.delete(inFlightKey);
        if (destroyed) return;
        if (localGen !== generation || requestForViewKey !== currentViewQueryKey) {
          diagnosticChannel.emit({
            kind: "query-result-dropped-stale",
            details: { viewQueryKey: requestForViewKey, rangeKey },
          });
          return;
        }
        if (!result.ok) {
          if (result.error.kind === "aborted") return;
          rowCache.commitError(requestForViewKey, rangeKey, result.error);
          dispatchQueryEvent({
            kind: "visible-range-error",
            viewQueryKey: requestForViewKey,
            error: result.error,
          });
          return;
        }
        const response = result.value;
        if (response.kind !== "flat") {
          const validationError = gridError(
            "validation",
            "Grouped responses are not supported in Phase 2.",
          );
          rowCache.commitError(requestForViewKey, rangeKey, validationError);
          dispatchQueryEvent({
            kind: "visible-range-error",
            viewQueryKey: requestForViewKey,
            error: validationError,
          });
          return;
        }
        // Update totalCount tracking.
        if (response.totalCount !== undefined) {
          latestEstimatedTotalCount = response.totalCount;
        }
        // Detect terminal reach.
        const terminal =
          response.rows.length < range.limit ||
          (range.kind === "cursor" && response.nextCursor === undefined);
        if (terminal) {
          const observed = startIndex + response.rows.length;
          if (latestObservedTerminalCount === undefined || observed > latestObservedTerminalCount) {
            latestObservedTerminalCount = observed;
          }
        }
        const fetchedAt = scheduler.now();
        const successData: Parameters<typeof rowCache.commitSuccess>[2] = {
          rows: response.rows,
          rowIdByIndex: response.rows.map((r) => getRowId(r)),
          fetchedAt,
          terminal,
        };
        if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
        if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
        if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
        rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
        refreshRowByIdFromCache();
        dispatchQueryEvent({
          kind: "visible-range-success",
          viewQueryKey: requestForViewKey,
          fetchedAt,
        });
        subscriptionsStore.update((s) => projectVisibleRange(s));
      });
    }
  };

  const schedulePlanAndFetch = (): void => {
    if (destroyed || !started) return;
    if (pendingPlanCancel) return;
    const cancel = scheduler.scheduleFrame(() => {
      frameCancels.delete(cancel);
      pendingPlanCancel = undefined;
      planAndFetch();
    });
    frameCancels.add(cancel);
    pendingPlanCancel = cancel;
  };

  const scheduleScrollEmit = (): void => {
    if (destroyed) return;
    if (pendingScrollEmitCancel) return;
    if (!scrollChannel.hasSubscribers()) return;
    const cancel = scheduler.scheduleFrame(() => {
      frameCancels.delete(cancel);
      pendingScrollEmitCancel = undefined;
      const snap = subscriptionsStore.getSnapshot();
      const totalRows = rowCache.loadedRowCount(currentViewQueryKey) || 0;
      const visible = computeVisibleRange(snap.viewport, {
        totalRows: Math.max(totalRows, 1),
        prefetchRows: 0,
      });
      scrollChannel.emit({
        scrollTop: snap.viewport.scrollTop,
        scrollLeft: snap.viewport.scrollLeft,
        viewportRows: { firstIndex: visible.firstIndex, lastIndex: visible.lastIndex },
      });
    });
    frameCancels.add(cancel);
    pendingScrollEmitCancel = cancel;
  };

  const ensureNotDestroyed = (): AdapterResult<void> | undefined => {
    if (destroyed) return err(gridError("lifecycle", "Grid has been destroyed."));
    return undefined;
  };

  // ─── Adapter subscribe (live updates) ────────────────────────────────────────
  const patchQueueOptions = options.patchQueue ?? {};
  const patchQueue = createPatchQueue<TRow>({
    scheduler,
    onFlush: (patches) => {
      if (destroyed) return;
      for (const patch of patches) applyPatchToCache(patch);
    },
    onInvalidate: (reason) => {
      if (destroyed) return;
      invalidate(reason);
    },
    onDiagnostic: (event) => diagnosticChannel.emit(event),
    ...(patchQueueOptions.maxQueueSize !== undefined
      ? { maxQueueSize: patchQueueOptions.maxQueueSize }
      : {}),
    ...(patchQueueOptions.maxQueueAge !== undefined
      ? { maxQueueAge: patchQueueOptions.maxQueueAge }
      : {}),
    ...(patchQueueOptions.maxStructuralPerTick !== undefined
      ? { maxStructuralPerTick: patchQueueOptions.maxStructuralPerTick }
      : {}),
  });

  const applyPatchToCache = (patch: Patch<TRow>): void => {
    if (patch.kind === "cell-update") {
      // Mutate cached row.
      let touchedRow = false;
      rowCache.forEach(currentViewQueryKey, (_key, entry) => {
        if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
        const idx = entry.rowIdByIndex.indexOf(patch.rowId);
        if (idx === -1) return;
        const rows = [...entry.rows];
        const existingRow = rows[idx];
        if (existingRow === undefined) return;
        rows[idx] = { ...existingRow, [patch.field]: patch.value } as TRow;
        (entry as { rows?: readonly TRow[] }).rows = rows;
        const newRow = rows[idx];
        if (newRow !== undefined) rowById.set(patch.rowId, newRow);
        touchedRow = true;
      });
      if (touchedRow) {
        subscriptionsStore.notifyCell(patch.rowId, patch.field);
        subscriptionsStore.notifyRow(patch.rowId);
      } else {
        diagnosticChannel.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
      }
      return;
    }

    if (patch.kind === "row-update") {
      let touchedRow = false;
      const previousRow = patch.previousRow;
      const newRow = patch.row;
      rowCache.forEach(currentViewQueryKey, (_key, entry) => {
        if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
        const idx = entry.rowIdByIndex.indexOf(patch.rowId);
        if (idx === -1) return;
        const rows = [...entry.rows];
        rows[idx] = newRow;
        (entry as { rows?: readonly TRow[] }).rows = rows;
        rowById.set(patch.rowId, newRow);
        touchedRow = true;
      });
      if (!touchedRow) {
        diagnosticChannel.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
        return;
      }
      // Diff fields to notify per-cell subscribers only on changed fields.
      const prevRecord = previousRow as Record<string, unknown>;
      const newRecord = newRow as Record<string, unknown>;
      const keys = new Set([...Object.keys(prevRecord), ...Object.keys(newRecord)]);
      for (const key of keys) {
        if (prevRecord[key] !== newRecord[key]) {
          subscriptionsStore.notifyCell(patch.rowId, key);
        }
      }
      subscriptionsStore.notifyRow(patch.rowId);
      return;
    }

    // Structural patches.
    const result = rowCache.applyStructuralPatch(currentViewQueryKey, patch);
    refreshRowByIdFromCache();
    if (result.invalidatedRangeKeys.length > 0) {
      for (const rangeKey of result.invalidatedRangeKeys) {
        diagnosticChannel.emit({
          kind: "structural-patch-invalidated-range",
          details: { viewKey: currentViewQueryKey, rangeKey, patchKind: patch.kind },
        });
      }
      schedulePlanAndFetch();
    }
    subscriptionsStore.notifyRow(patch.rowId);
    // Structural changes affect row identity and visible window — emit a snapshot update.
    subscriptionsStore.update((s) => projectVisibleRange(s));
  };

  const attachAdapterSubscribe = (): void => {
    if (adapterUnsubscribe || !adapter.subscribe) return;
    const observer: PatchObserver<TRow> = {
      onPatches: (patches) => {
        for (const p of patches) patchQueue.enqueue(p);
      },
      onInvalidate: (reason) => {
        patchQueue.enqueueInvalidate(reason ?? "adapter-invalidate");
      },
    };
    adapterUnsubscribe = adapter.subscribe(observer);
  };

  const detachAdapterSubscribe = (): void => {
    adapterUnsubscribe?.();
    adapterUnsubscribe = undefined;
  };

  // ─── Mutators ───────────────────────────────────────────────────────────────

  interface SetViewQueryInput {
    filter?: FilterExpr<TRow> | undefined;
    sort?: readonly SortClause<TRow>[] | undefined;
    hasFilter?: boolean;
    hasSort?: boolean;
  }

  const setViewQuery = (next: SetViewQueryInput, kind: "filter" | "sort"): AdapterResult<void> => {
    const guard = ensureNotDestroyed();
    if (guard) return guard;
    const nextViewQuery: typeof currentViewQuery = { ...currentViewQuery };
    if (next.hasFilter) {
      if (next.filter !== undefined) nextViewQuery.filter = next.filter;
      else delete nextViewQuery.filter;
    }
    if (next.hasSort) {
      if (next.sort !== undefined) nextViewQuery.sort = next.sort;
      else delete nextViewQuery.sort;
    }

    const validation = validateViewQueryRefs(nextViewQuery);
    if (!validation.ok) return validation;

    let nextKey: string;
    try {
      nextKey = computeViewKey(nextViewQuery);
    } catch (e) {
      if (e instanceof GridConfigError) return err(e.gridError);
      throw e;
    }
    if (nextKey === currentViewQueryKey) return ok(undefined);

    const previousKey = currentViewQueryKey;
    currentViewQuery = nextViewQuery;
    currentViewQueryKey = nextKey;
    resetTotalTracking();
    inFlight.forEach((controller) => controller.abort());
    inFlight.clear();
    rowById.clear();

    subscriptionsStore.update((s) => {
      const lastGood = buildLastGood(s);
      const event: StateEvent<TRow> = lastGood
        ? { kind: "start-query", viewQueryKey: nextKey, lastGood }
        : { kind: "start-query", viewQueryKey: nextKey };
      const nextQueryState = reduceQueryState(s.queryState, event);
      return { ...s, queryState: nextQueryState };
    });

    const debounceMs = kind === "filter" ? filterDebounceMs : sortDebounceMs;
    pendingDebounceCancel?.();
    if (debounceMs === 0) {
      schedulePlanAndFetch();
    } else {
      const cancel = scheduler.scheduleAfter(debounceMs, () => {
        timerCancels.delete(cancel);
        pendingDebounceCancel = undefined;
        schedulePlanAndFetch();
      });
      timerCancels.add(cancel);
      pendingDebounceCancel = cancel;
    }
    void previousKey;
    return ok(undefined);
  };

  const rerenderColumnLayout = (): void => {
    subscriptionsStore.update((s) => ({
      ...s,
      columnLayout: computeColumnLayout(normalized, currentColumnsState, { defaultWidth: 120 }),
    }));
  };

  const visibleColumnsForState = (
    columnsState: GridState<TRow>["columns"],
  ): readonly NormalizedColumn<TRow>[] => {
    const layout = computeColumnLayout(normalized, columnsState, { defaultWidth: 120 });
    return [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd];
  };

  const validateVisibleColumnCount = (
    columnsState: GridState<TRow>["columns"],
  ): AdapterResult<void> => {
    if (
      visibleColumnCount(computeColumnLayout(normalized, columnsState, { defaultWidth: 120 })) > 0
    ) {
      return ok(undefined);
    }
    return err(gridError("validation", "At least one column must remain visible."));
  };

  const validateApplyState = (state: GridState<TRow>): AdapterResult<void> => {
    if (state.groupBy && state.groupBy.length > 0) {
      return err(gridError("validation", "Grouped rendering is not yet supported (Phase 8)."));
    }
    if (state.selection.kind === "all-matching" && !capabilities.selectAllAcrossPages) {
      return err(
        gridError("validation", "Adapter does not support all-matching selection across pages."),
      );
    }
    const refs = extractStateRefs(state);
    const verify = normalizeColumns<TRow>({
      schema: adapter.columns,
      overlays: currentOverlays,
      stateRefs: refs,
    });
    if (!verify.ok) return err(verify.error);
    const visible = validateVisibleColumnCount(state.columns);
    if (!visible.ok) return visible;
    return ok(undefined);
  };

  const validateViewQueryRefs = (viewQuery: typeof currentViewQuery): AdapterResult<void> => {
    const refs = extractStateRefs({
      version: 1,
      columns: currentColumnsState,
      sort: viewQuery.sort,
      ...(viewQuery.filter !== undefined ? { filter: viewQuery.filter } : {}),
      ...(viewQuery.groupBy !== undefined ? { groupBy: viewQuery.groupBy } : {}),
      expandedGroups: [],
      expandedDetail: [],
      selection: serializeSelection(subscriptionsStore.getSnapshot().selection),
    });
    const verify = normalizeColumns<TRow>({
      schema: adapter.columns,
      overlays: currentOverlays,
      stateRefs: refs,
    });
    if (!verify.ok) return err(verify.error);
    return ok(undefined);
  };

  const fetchSingleRange = (initial: Range): void => {
    const rangeKeyResult = canonicalizeRange(initial);
    if (!rangeKeyResult.ok) return;
    const rangeKey = rangeKeyResult.value;
    const inFlightKey = `${currentViewQueryKey}|${rangeKey}`;
    if (inFlight.has(inFlightKey)) return;
    const controller = new AbortController();
    inFlight.set(inFlightKey, controller);
    const startIndex = initial.kind === "offset" ? initial.offset : 0;
    rowCache.markLoading(currentViewQueryKey, rangeKey, initial, startIndex);

    const query: Query<TRow> = {
      range: initial,
      ...(currentViewQuery.filter !== undefined ? { filter: currentViewQuery.filter } : {}),
      ...(currentViewQuery.sort !== undefined ? { sort: currentViewQuery.sort } : {}),
    };

    const requestForViewKey = currentViewQueryKey;
    const localGen = ++generation;
    void adapter.getRows(query, { signal: controller.signal }).then((result) => {
      inFlight.delete(inFlightKey);
      if (destroyed) return;
      if (localGen !== generation || requestForViewKey !== currentViewQueryKey) {
        diagnosticChannel.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: requestForViewKey, rangeKey },
        });
        return;
      }
      if (!result.ok) {
        if (result.error.kind === "aborted") return;
        rowCache.commitError(requestForViewKey, rangeKey, result.error);
        dispatchQueryEvent({
          kind: "visible-range-error",
          viewQueryKey: requestForViewKey,
          error: result.error,
        });
        return;
      }
      const response = result.value;
      if (response.kind !== "flat") {
        const validationError = gridError(
          "validation",
          "Grouped responses are not supported in Phase 2.",
        );
        rowCache.commitError(requestForViewKey, rangeKey, validationError);
        dispatchQueryEvent({
          kind: "visible-range-error",
          viewQueryKey: requestForViewKey,
          error: validationError,
        });
        return;
      }
      if (response.totalCount !== undefined) {
        latestEstimatedTotalCount = response.totalCount;
      }
      const terminal =
        response.rows.length < initial.limit ||
        (initial.kind === "cursor" && response.nextCursor === undefined);
      if (terminal) {
        const observed = startIndex + response.rows.length;
        if (latestObservedTerminalCount === undefined || observed > latestObservedTerminalCount) {
          latestObservedTerminalCount = observed;
        }
      }
      const fetchedAt = scheduler.now();
      const successData: Parameters<typeof rowCache.commitSuccess>[2] = {
        rows: response.rows,
        rowIdByIndex: response.rows.map((r) => getRowId(r)),
        fetchedAt,
        terminal,
      };
      if (response.totalCount !== undefined) successData.totalCount = response.totalCount;
      if (response.nextCursor !== undefined) successData.nextCursor = response.nextCursor;
      if (response.prevCursor !== undefined) successData.prevCursor = response.prevCursor;
      rowCache.commitSuccess(requestForViewKey, rangeKey, successData);
      refreshRowByIdFromCache();
      dispatchQueryEvent({
        kind: "visible-range-success",
        viewQueryKey: requestForViewKey,
        fetchedAt,
      });
      subscriptionsStore.update((s) => projectVisibleRange(s));
      schedulePlanAndFetch();
    });
  };

  const issueInitialFetch = (): void => {
    if (destroyed) return;
    if (!started) return;
    const initial: Range =
      options.initialRange ??
      (capabilities.pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: maxRowsPerRequest }
        : { kind: "offset", offset: 0, limit: maxRowsPerRequest });
    fetchSingleRange(initial);
  };

  const invalidate = (reason?: string): AdapterResult<void> => {
    const guard = ensureNotDestroyed();
    if (guard) return guard;
    void reason;
    inFlight.forEach((c) => c.abort());
    inFlight.clear();
    resetTotalTracking();
    rowCache.clear(currentViewQueryKey);
    rowById.clear();
    subscriptionsStore.update((s) => {
      const lastGood = buildLastGood(s);
      const event: StateEvent<TRow> = lastGood
        ? { kind: "invalidate", lastGood }
        : { kind: "invalidate" };
      const nextQueryState = reduceQueryState(s.queryState, event);
      return { ...s, queryState: nextQueryState };
    });
    schedulePlanAndFetch();
    return ok(undefined);
  };

  // ─── API ────────────────────────────────────────────────────────────────────
  const api: GridApi<TRow> = {
    subscribe(listener) {
      return subscriptionsStore.subscribe(listener);
    },
    getSnapshot() {
      return subscriptionsStore.getSnapshot();
    },
    subscribeCell(rowId, columnId, listener) {
      return subscriptionsStore.subscribeCell(rowId, columnId, listener);
    },
    subscribeRow(rowId, listener) {
      return subscriptionsStore.subscribeRow(rowId, listener);
    },
    subscribeViewport(listener) {
      return subscriptionsStore.subscribeViewport(listener);
    },
    getCellValue(rowId, columnId) {
      const row = rowById.get(rowId);
      if (!row) return undefined;
      const col = normalized.find((c) => c.id === columnId);
      if (!col) return undefined;
      if (col.kind === "schema") return getColumnValue(col.column, row);
      const valueGetter = col.overlay.valueGetter;
      if (valueGetter) return valueGetter(row);
      return undefined;
    },
    getRow(rowId) {
      return rowById.get(rowId);
    },
    getFormattedCellValue(rowId, columnId) {
      const row = rowById.get(rowId);
      if (!row) return "";
      const col = normalized.find((c) => c.id === columnId);
      if (!col) return "";
      const value = api.getCellValue(rowId, columnId);
      return defaultFormatValue(value, row, col, formatContext);
    },
    events: {
      rowClick: rowClickChannel.observable,
      rowFocus: rowFocusChannel.observable,
      scroll: scrollChannel.observable,
      selectionChange: selectionChangeChannel.observable,
      sortChange: sortChangeChannel.observable,
      diagnostic: diagnosticChannel.observable,
    },
    setFilter(filter) {
      return setViewQuery({ filter, hasFilter: true }, "filter");
    },
    setSort(sort) {
      const previousSort = currentViewQuery.sort;
      const result = setViewQuery({ sort, hasSort: true }, "sort");
      if (result.ok && !sortClausesEqual(previousSort, currentViewQuery.sort)) {
        sortChangeChannel.emit({
          sort: currentViewQuery.sort,
          previousSort,
          source: "api",
        });
      }
      return result;
    },
    setColumnOverlays(newOverlays) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const refs = extractStateRefs(api.getState());
      const result = normalizeColumns<TRow>({
        schema: adapter.columns,
        overlays: newOverlays,
        stateRefs: refs,
      });
      if (!result.ok) return err(result.error);
      normalized = result.value;
      currentOverlays = newOverlays;
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnOrder(order) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      currentColumnsState = { ...currentColumnsState, order: [...order] };
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnWidth(columnId, width) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      currentColumnsState = {
        ...currentColumnsState,
        widths: { ...currentColumnsState.widths, [columnId]: width },
      };
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnVisibility(columnId, visible) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const set = new Set(currentColumnsState.hidden);
      if (visible) set.delete(columnId);
      else set.add(columnId);
      const nextColumnsState = { ...currentColumnsState, hidden: [...set] };
      const visibleValidation = validateVisibleColumnCount(nextColumnsState);
      if (!visibleValidation.ok) return visibleValidation;
      currentColumnsState = nextColumnsState;
      rerenderColumnLayout();
      return ok(undefined);
    },
    setColumnPinning(columnId, pin) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const pinned = { ...currentColumnsState.pinned };
      if (pin === null) delete pinned[columnId];
      else pinned[columnId] = pin;
      currentColumnsState = { ...currentColumnsState, pinned };
      rerenderColumnLayout();
      return ok(undefined);
    },
    applyState(state, opts) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      const currentState = api.getState();
      const effectiveState: GridState<TRow> = opts?.partial
        ? {
            ...currentState,
            columns: {
              order: state.columns.order,
              widths: { ...currentState.columns.widths, ...state.columns.widths },
              hidden: state.columns.hidden,
              pinned: { ...currentState.columns.pinned, ...state.columns.pinned },
            },
            ...(state.filter !== undefined ? { filter: state.filter } : {}),
            ...(state.sort !== undefined ? { sort: state.sort } : {}),
            ...(state.groupBy !== undefined ? { groupBy: state.groupBy } : {}),
          }
        : state;
      const v = validateApplyState(effectiveState);
      if (!v.ok) return v;
      const previousSort = currentViewQuery.sort;
      const previousSelection = subscriptionsStore.getSnapshot().selection;
      currentColumnsState = effectiveState.columns;
      const stateChangesViewQuery =
        effectiveState.filter !== currentViewQuery.filter ||
        !sortClausesEqual(effectiveState.sort, currentViewQuery.sort);
      if (stateChangesViewQuery) {
        const next: typeof currentViewQuery = {};
        if (effectiveState.filter !== undefined) next.filter = effectiveState.filter;
        if (effectiveState.sort !== undefined) next.sort = effectiveState.sort;
        currentViewQuery = next;
        currentViewQueryKey = computeViewKey(currentViewQuery);
        resetTotalTracking();
        inFlight.forEach((c) => c.abort());
        inFlight.clear();
        rowById.clear();
      }
      const selection = opts?.partial
        ? subscriptionsStore.getSnapshot().selection
        : deserializeSelection(effectiveState.selection);
      subscriptionsStore.update((s) => {
        const next = {
          ...s,
          columnLayout: computeColumnLayout(normalized, currentColumnsState, { defaultWidth: 120 }),
          selection,
        };
        if (stateChangesViewQuery) {
          const lastGood = buildLastGood(s);
          const event: StateEvent<TRow> = lastGood
            ? { kind: "start-query", viewQueryKey: currentViewQueryKey, lastGood }
            : { kind: "start-query", viewQueryKey: currentViewQueryKey };
          next.queryState = reduceQueryState(s.queryState, event);
        }
        return next;
      });
      if (stateChangesViewQuery) schedulePlanAndFetch();
      if (!sortClausesEqual(previousSort, currentViewQuery.sort)) {
        sortChangeChannel.emit({
          sort: currentViewQuery.sort,
          previousSort,
          source: "state",
        });
      }
      if (!selectionsEqual(previousSelection, selection)) {
        selectionChangeChannel.emit({
          selection,
          previousSelection,
          source: "state",
        });
      }
      return ok(undefined);
    },
    getState() {
      const snap = subscriptionsStore.getSnapshot();
      const stateSelection: GridStateSelection<TRow> = serializeSelection(snap.selection);
      const result: GridState<TRow> = {
        version: 1,
        columns: currentColumnsState,
        sort: currentViewQuery.sort,
        expandedGroups: [],
        expandedDetail: [],
        selection: stateSelection,
      };
      if (currentViewQuery.filter !== undefined) result.filter = currentViewQuery.filter;
      return result;
    },
    setSelection(selection) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (selection.kind === "all-matching" && !capabilities.selectAllAcrossPages) {
        return err(
          gridError("validation", "Adapter does not support all-matching selection across pages."),
        );
      }
      const previousSelection = subscriptionsStore.getSnapshot().selection;
      if (selectionsEqual(previousSelection, selection)) return ok(undefined);
      subscriptionsStore.update((s) => ({ ...s, selection }));
      selectionChangeChannel.emit({ selection, previousSelection, source: "api" });
      return ok(undefined);
    },
    start() {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (started) return ok(undefined);
      started = true;
      if (subscriptionsStore.getSnapshot().queryState.kind === "idle") {
        dispatchQueryEvent({ kind: "start-query", viewQueryKey: currentViewQueryKey });
      }
      const cancel = scheduler.scheduleFrame(() => {
        frameCancels.delete(cancel);
        issueInitialFetch();
      });
      frameCancels.add(cancel);
      attachAdapterSubscribe();
      return ok(undefined);
    },
    refetch() {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      // Re-fetch currently visible/loaded ranges by clearing them and replanning.
      inFlight.forEach((c) => c.abort());
      inFlight.clear();
      resetTotalTracking();
      rowCache.clear(currentViewQueryKey);
      rowById.clear();
      subscriptionsStore.update((s) => {
        const lastGood = buildLastGood(s);
        const event: StateEvent<TRow> = lastGood
          ? { kind: "invalidate", lastGood }
          : { kind: "invalidate" };
        return { ...s, queryState: reduceQueryState(s.queryState, event) };
      });
      schedulePlanAndFetch();
      return ok(undefined);
    },
    invalidate(reason) {
      return invalidate(reason);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      pendingDebounceCancel?.();
      pendingScrollEmitCancel?.();
      pendingPlanCancel?.();
      pendingDebounceCancel = undefined;
      pendingScrollEmitCancel = undefined;
      pendingPlanCancel = undefined;
      for (const cancel of frameCancels) cancel();
      frameCancels.clear();
      for (const cancel of timerCancels) cancel();
      timerCancels.clear();
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      detachAdapterSubscribe();
      patchQueue.dispose();
      subscriptionsStore.destroy();
    },
    setViewport(viewport) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      subscriptionsStore.update((s) => ({ ...s, viewport: { ...s.viewport, ...viewport } }));
      subscriptionsStore.notifyViewport();
      scheduleScrollEmit();
      schedulePlanAndFetch();
      return ok(undefined);
    },
    scrollToRow(rowId, opts) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!rowById.has(rowId)) {
        return err(
          gridError("validation", `scrollToRow: row "${rowId}" is not in the loaded window.`),
        );
      }
      const id = nextRequestId++;
      const request = opts !== undefined ? { id, rowId, opts } : { id, rowId };
      subscriptionsStore.update((s) => ({ ...s, pendingScrollRequest: request }));
      return ok(undefined);
    },
    focusCell(rowId, columnId) {
      const guard = ensureNotDestroyed();
      if (guard) return guard;
      if (!rowById.has(rowId)) {
        return err(
          gridError("validation", `focusCell: row "${rowId}" is not in the loaded window.`),
        );
      }
      const visibleColumns = visibleColumnsForState(currentColumnsState);
      let resolvedColumnId = columnId;
      if (!resolvedColumnId) {
        resolvedColumnId = visibleColumns[0]?.id;
      }
      if (!resolvedColumnId || !visibleColumns.some((column) => column.id === resolvedColumnId)) {
        return err(
          gridError("validation", `focusCell: column "${resolvedColumnId ?? ""}" is not visible.`),
        );
      }
      const id = nextRequestId++;
      const request =
        resolvedColumnId !== undefined ? { id, rowId, columnId: resolvedColumnId } : { id, rowId };
      subscriptionsStore.update((s) => ({
        ...s,
        focusedCell: { rowId, columnId: resolvedColumnId },
        pendingFocusRequest: request,
      }));
      return ok(undefined);
    },
    highlight(rowIds, className) {
      highlights.add(rowIds, className);
      subscriptionsStore.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    clearHighlight(className) {
      highlights.clear(className);
      subscriptionsStore.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    _notifyRowClick(rowId, modifiers) {
      if (destroyed) return;
      rowClickChannel.emit({ rowId, modifiers });
    },
    _notifyRowFocus(rowId, source) {
      if (destroyed) return;
      rowFocusChannel.emit({ rowId, source });
    },
    _ackScrollRequest(id) {
      subscriptionsStore.update((s) => {
        if (s.pendingScrollRequest?.id !== id) return s;
        const { pendingScrollRequest, ...rest } = s;
        void pendingScrollRequest;
        return rest as GridSnapshot<TRow>;
      });
    },
    _ackFocusRequest(id) {
      subscriptionsStore.update((s) => {
        if (s.pendingFocusRequest?.id !== id) return s;
        const { pendingFocusRequest, ...rest } = s;
        void pendingFocusRequest;
        return rest as GridSnapshot<TRow>;
      });
    },
  };

  // Boot.
  if (enabled) {
    api.start();
  }

  return api;
};
