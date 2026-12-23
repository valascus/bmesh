/**
 * GridStore (phase v2-01 §1 store/grid-store.ts, stream a).
 *
 * Wraps the legacy `SubscriptionsStore` (whose `subscribe`/`getSnapshot` behave exactly as
 * before) and adds:
 * - render listeners that may hear about a state later (`updateOwed`/`flushOwed`);
 * - the query-state helpers (`queryState.start/invalidate/dispatch`);
 * - the intent id counter shared by scroll and focus requests.
 *
 * `createGridStoreApi` holds the store-owned `GridApi` fragment: the `subscribe*` methods,
 * `focusCell`, `highlight`/`clearHighlight` and the `_notify*`/`_ack*` internals.
 */
import { err, gridError, ok } from "../adapter/errors";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import {
  reduceQueryState,
  type LastGoodSnapshot,
  type StateEvent,
} from "../grid/grid-state-machine";
import { createHighlightStore } from "../grid/highlights";
import type { GridEventChannels } from "../grid/internal/events";
import type { ApiFragment, GridStore } from "../grid/internal/seams";
import type { Scheduler } from "../grid/scheduler";
import { createSubscriptionsStore } from "../grid/subscriptions";

export interface CreateGridStoreOptions<TRow> {
  readonly initial: GridSnapshot<TRow>;
  /** Reserved for deferred channel flushes (P2); unused today. */
  readonly scheduler?: Scheduler;
}

/** The last good projection, kept by `refreshing`/`error` states (from `buildLastGood`). */
export const buildLastGood = <TRow>(
  snap: GridSnapshot<TRow>,
): LastGoodSnapshot<TRow> | undefined => {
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
  if (qs.kind === "refreshing" || qs.kind === "error") return qs.lastGood;
  return undefined;
};

/** Pure updater fragment: the `start-query` transition for `key`, carrying the last good rows. */
export const startQueryState = <TRow>(
  s: GridSnapshot<TRow>,
  key: string,
): GridSnapshot<TRow>["queryState"] => {
  const lastGood = buildLastGood(s);
  const event: StateEvent<TRow> = lastGood
    ? { kind: "start-query", viewQueryKey: key, lastGood }
    : { kind: "start-query", viewQueryKey: key };
  return reduceQueryState(s.queryState, event);
};

/** Pure updater fragment: the `invalidate` transition, carrying the last good rows. */
export const invalidateQueryState = <TRow>(
  s: GridSnapshot<TRow>,
): GridSnapshot<TRow>["queryState"] => {
  const lastGood = buildLastGood(s);
  const event: StateEvent<TRow> = lastGood
    ? { kind: "invalidate", lastGood }
    : { kind: "invalidate" };
  return reduceQueryState(s.queryState, event);
};

export const createGridStore = <TRow>(options: CreateGridStoreOptions<TRow>): GridStore<TRow> => {
  const inner = createSubscriptionsStore<GridSnapshot<TRow>>(options.initial);
  let destroyed = false;
  const gridListeners = new Set<() => void>();
  // Renderers may hear about a state later than `subscribe` listeners (see `updateOwed`).
  const renderListeners = new Set<() => void>();
  let holdRender = false;
  let renderOwed = false;
  let batched: boolean | undefined;
  const notifyRender = (): void => {
    renderOwed = false;
    for (const l of Array.from(renderListeners)) l();
  };
  const fanOut = (): void => {
    if (batched !== undefined) {
      batched = true;
      return;
    }
    if (holdRender) renderOwed = true;
    else notifyRender();
    for (const l of Array.from(gridListeners)) l();
  };
  inner.subscribe(fanOut);

  // ─── intents ─────────────────────────────────────────────────────────────────
  let nextIntent = 1;

  const store: GridStore<TRow> = {
    ...inner,
    subscribe(listener) {
      if (destroyed) return () => {};
      gridListeners.add(listener);
      return () => {
        gridListeners.delete(listener);
      };
    },
    subscribeRender(listener) {
      if (destroyed) return () => {};
      renderListeners.add(listener);
      return () => {
        renderListeners.delete(listener);
      };
    },
    updateOwed(updater) {
      holdRender = true;
      try {
        inner.update(updater);
      } finally {
        holdRender = false;
      }
    },
    flushOwed() {
      if (renderOwed && !destroyed) notifyRender();
    },
    batch(run) {
      if (batched !== undefined) return run();
      batched = false;
      try {
        return run();
      } finally {
        const changed = batched;
        batched = undefined;
        if (changed) fanOut();
      }
    },
    queryState: {
      dispatch(event) {
        inner.update((s) => {
          const nextQuery = reduceQueryState(s.queryState, event);
          if (nextQuery === s.queryState) return s;
          return { ...s, queryState: nextQuery };
        });
      },
    },
    nextIntentId: () => nextIntent++,
    destroy() {
      destroyed = true;
      inner.destroy();
      gridListeners.clear();
      renderListeners.clear();
    },
  };
  return store;
};

// ─── Store-owned api fragment ──────────────────────────────────────────────────

export type GridStoreApiKeys =
  | "subscribe"
  | "getSnapshot"
  | "subscribeCell"
  | "subscribeRow"
  | "subscribeViewport"
  | "focusCell"
  | "setCellRanges"
  | "highlight"
  | "clearHighlight"
  | "_notifyRowClick"
  | "_notifyRowFocus"
  | "_notifyContextMenu"
  | "_emitWarning"
  | "_ackScrollRequest"
  | "_ackFocusRequest";

export interface GridStoreApiDeps<TRow> {
  readonly store: GridStore<TRow>;
  readonly events: GridEventChannels<TRow>;
  isDestroyed(): boolean;
  /** Whether `rowId` is a data row, loaded or still loading (focusCell's precondition). */
  hasRow(rowId: string): boolean;
  visibleColumns(): readonly NormalizedColumn<TRow>[];
}

export const createGridStoreApi = <TRow>(
  deps: GridStoreApiDeps<TRow>,
): ApiFragment<TRow, GridStoreApiKeys> => {
  const { store, events, isDestroyed } = deps;
  const highlights = createHighlightStore();
  const api: Pick<GridApi<TRow>, GridStoreApiKeys> = {
    subscribe: (listener, o) =>
      o?.render === true ? store.subscribeRender(listener) : store.subscribe(listener),
    getSnapshot: () => store.getSnapshot(),
    subscribeCell: (rowId, columnId, listener) => store.subscribeCell(rowId, columnId, listener),
    subscribeRow: (rowId, listener) => store.subscribeRow(rowId, listener),
    subscribeViewport: (listener) => store.subscribeViewport(listener),
    focusCell(rowId, columnId, hasFocus) {
      if (isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
      if (!deps.hasRow(rowId)) {
        return err(
          gridError("validation", `focusCell: row "${rowId}" is not in the loaded window.`),
        );
      }
      const visibleColumns = deps.visibleColumns();
      let resolvedColumnId = columnId;
      if (!resolvedColumnId) resolvedColumnId = visibleColumns[0]?.id;
      if (!resolvedColumnId || !visibleColumns.some((column) => column.id === resolvedColumnId)) {
        return err(
          gridError("validation", `focusCell: column "${resolvedColumnId ?? ""}" is not visible.`),
        );
      }
      const focusedCell = { rowId, columnId: resolvedColumnId };
      store.update((s) => ({
        ...s,
        focusedCell,
        pendingFocusRequest: hasFocus ? undefined : { id: store.nextIntentId(), ...focusedCell },
      }));
      return ok(undefined);
    },
    setCellRanges(cellRanges) {
      const previous = store.getSnapshot().cellRanges ?? [];
      if (isDestroyed() || JSON.stringify(previous) === JSON.stringify(cellRanges)) return;
      store.update((s) => ({ ...s, cellRanges }));
      events.cellRangesChange.emit({ cellRanges });
    },
    highlight(rowIds, className) {
      if (isDestroyed()) return;
      highlights.add(rowIds, className);
      store.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    clearHighlight(className) {
      if (isDestroyed()) return;
      highlights.clear(className);
      store.update((s) => ({ ...s, highlights: highlights.snapshot() }));
    },
    _notifyRowClick(rowId, modifiers) {
      if (isDestroyed()) return;
      events.rowClick.emit({ rowId, modifiers });
    },
    _notifyRowFocus(rowId, source) {
      if (isDestroyed()) return;
      events.rowFocus.emit({ rowId, source });
    },
    _notifyContextMenu(event) {
      if (isDestroyed()) return false;
      const { target, ...rest } = event;
      const payload = { ...rest, preventDefault: false };
      // The payload shape follows the target: cell {rowId, columnId}, row/group {rowId}, header {columnId}.
      (events[`${target}ContextMenu`] as { emit(value: unknown): void }).emit(payload);
      return payload.preventDefault;
    },
    _emitWarning(event) {
      if (isDestroyed()) return;
      events.warning.emit(event);
    },
    _ackScrollRequest(id) {
      store.update((s) => {
        if (s.pendingScrollRequest?.id !== id) return s;
        const { pendingScrollRequest, ...rest } = s;
        void pendingScrollRequest;
        return rest as GridSnapshot<TRow>;
      });
    },
    _ackFocusRequest(id) {
      store.update((s) => {
        if (s.pendingFocusRequest?.id !== id) return s;
        const { pendingFocusRequest, ...rest } = s;
        void pendingFocusRequest;
        return rest as GridSnapshot<TRow>;
      });
    },
  };
  return { api };
};
