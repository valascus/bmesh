/**
 * GridStore (phase v2-01 §1 store/grid-store.ts, stream a).
 *
 * Wraps the legacy `SubscriptionsStore` (whose `subscribe`/`getSnapshot` behave exactly as
 * before) and adds:
 * - `batch(fn)`: at most one grid-listener notification per outermost call;
 * - versioned `structure` and `chrome` channels derived from the published snapshot;
 * - per-group listeners (`subscribeGroup`/`notifyGroup`);
 * - the query-state helpers (`queryState.start/invalidate/dispatch`);
 * - the intent id counter shared by scroll and focus requests.
 *
 * `createGridStoreApi` holds the store-owned `GridApi` fragment: the `subscribe*` methods,
 * `focusCell`, `highlight`/`clearHighlight` and the `_notify*`/`_ack*` internals.
 */
import { err, gridError, ok } from "../adapter/errors";
import type { ColumnLayoutState } from "../grid/column-layout";
import type { NormalizedColumn } from "../grid/column-overlay";
import type {
  CellContextMenuEvent,
  HeaderContextMenuEvent,
  RowContextMenuEvent,
} from "../grid/events";
import type { GridApi } from "../grid/grid-api";
import type { GridSnapshot } from "../grid/grid-snapshot";
import {
  reduceQueryState,
  type LastGoodSnapshot,
  type StateEvent,
} from "../grid/grid-state-machine";
import { createHighlightStore } from "../grid/highlights";
import type { GridEventChannels } from "../grid/internal/events";
import type { ApiFragment, GridStore, StructureView } from "../grid/internal/seams";
import type { RenderRow } from "../grid/render-row";
import type { Scheduler } from "../grid/scheduler";
import { createSubscriptionsStore } from "../grid/subscriptions";

export type { StructureView } from "../grid/internal/seams";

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

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * Non-data rows (group, detail) carry structural state (expanded flag, child counts), so a
 * replaced group/detail row object is a structure change. A replaced DATA row object is a
 * content change: readers take row content from the row/cell channels, not from `structure`.
 */
const sameStructuralRows = <TRow>(
  a: readonly RenderRow<TRow>[],
  b: readonly RenderRow<TRow>[],
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (x !== y && (x.kind !== "data" || y.kind !== "data")) return false;
  }
  return true;
};

interface ChromeView<TRow> {
  status: GridSnapshot<TRow>["queryState"]["kind"];
  totalCount?: number;
  selectionCount?: number;
}

const selectionCountOf = <TRow>(snap: GridSnapshot<TRow>): number | undefined => {
  const { base, rules, include, exclude } = snap.selection;
  if (rules.size > 0) return undefined;
  if (base === "none") return include.size;
  if (snap.totalCount === undefined) return undefined;
  return Math.max(0, snap.totalCount + include.size - exclude.size);
};

const createChannelListeners = () => {
  const listeners = new Set<() => void>();
  return {
    listeners,
    subscribe(l: () => void, destroyed: () => boolean): () => void {
      if (destroyed()) return () => {};
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    notify(): void {
      for (const l of Array.from(listeners)) l();
    },
  };
};

export const createGridStore = <TRow>(options: CreateGridStoreOptions<TRow>): GridStore<TRow> => {
  const inner = createSubscriptionsStore<GridSnapshot<TRow>>(options.initial);
  let destroyed = false;
  const isDestroyed = () => destroyed;

  // ─── batch ───────────────────────────────────────────────────────────────────
  // During a batch, grid listeners are held back: `update` swaps the snapshot silently and the
  // outermost batch notifies once if the snapshot identity changed.
  let batchDepth = 0;
  let batchStart: GridSnapshot<TRow> | undefined;
  const gridListeners = new Set<() => void>();
  let innerUnsubscribe: (() => void) | undefined;
  // Renderers may hear about a state later than `subscribe` listeners (see `updateOwed`).
  const renderListeners = new Set<() => void>();
  let holdRender = false;
  let renderOwed = false;
  const notifyRender = (): void => {
    renderOwed = false;
    for (const l of Array.from(renderListeners)) l();
  };
  const fanOut = (): void => {
    if (batchDepth > 0) return;
    if (holdRender) renderOwed = true;
    else notifyRender();
    for (const l of Array.from(gridListeners)) l();
    publishChannels();
  };
  const ensureInnerSubscription = (): void => {
    if (!innerUnsubscribe) innerUnsubscribe = inner.subscribe(fanOut);
  };
  ensureInnerSubscription();

  // ─── structure / chrome channels ─────────────────────────────────────────────
  let structureSnap: GridSnapshot<TRow> | undefined;
  let structure: StructureView<TRow> | undefined;
  let structureVersion = 0;
  let columnLayoutVersion = 0;
  let lastLayout: ColumnLayoutState<TRow> | undefined;
  const structureListeners = createChannelListeners();
  const deriveStructure = (): StructureView<TRow> => {
    const snap = inner.getSnapshot();
    if (structure && structureSnap === snap) return structure;
    structureSnap = snap;
    if (lastLayout !== snap.columnLayout) {
      if (lastLayout !== undefined) columnLayoutVersion += 1;
      lastLayout = snap.columnLayout;
    }
    const firstIndex = snap.rowsStartIndex;
    const startOffset = snap.rowsStartOffset ?? 0;
    const scrollHeight = snap.scrollHeight ?? 0;
    if (
      structure &&
      sameIds(structure.windowRowIds, snap.rowIdByIndex) &&
      sameStructuralRows(structure.rows, snap.rows) &&
      structure.firstIndex === firstIndex &&
      structure.startOffset === startOffset &&
      structure.scrollHeight === scrollHeight &&
      structure.columnLayoutVersion === columnLayoutVersion
    ) {
      return structure;
    }
    structureVersion += 1;
    structure = {
      version: structureVersion,
      windowRowIds: snap.rowIdByIndex,
      rows: snap.rows,
      firstIndex,
      startOffset,
      scrollHeight,
      columnLayout: snap.columnLayout,
      columnLayoutVersion,
    };
    return structure;
  };

  let chromeSnap: GridSnapshot<TRow> | undefined;
  let chrome: ChromeView<TRow> | undefined;
  let chromeVersion = 0;
  const chromeListeners = createChannelListeners();
  const deriveChrome = (): ChromeView<TRow> => {
    const snap = inner.getSnapshot();
    if (chrome && chromeSnap === snap) return chrome;
    chromeSnap = snap;
    const status = snap.queryState.kind;
    const totalCount = snap.totalCount;
    const selectionCount = selectionCountOf(snap);
    if (
      chrome &&
      chrome.status === status &&
      chrome.totalCount === totalCount &&
      chrome.selectionCount === selectionCount
    ) {
      return chrome;
    }
    chromeVersion += 1;
    const next: ChromeView<TRow> = { status };
    if (totalCount !== undefined) next.totalCount = totalCount;
    if (selectionCount !== undefined) next.selectionCount = selectionCount;
    chrome = next;
    return chrome;
  };

  const publishChannels = (): void => {
    if (structureListeners.listeners.size > 0) {
      const before = structure;
      if (deriveStructure() !== before) structureListeners.notify();
    }
    if (chromeListeners.listeners.size > 0) {
      const before = chrome;
      if (deriveChrome() !== before) chromeListeners.notify();
    }
  };

  // ─── groups ──────────────────────────────────────────────────────────────────
  const groupListeners = new Map<string, Set<() => void>>();

  // ─── intents ─────────────────────────────────────────────────────────────────
  let nextIntent = 1;

  const store: GridStore<TRow> = {
    getSnapshot: () => inner.getSnapshot(),
    subscribe(listener) {
      if (destroyed) return () => {};
      gridListeners.add(listener);
      return () => {
        gridListeners.delete(listener);
      };
    },
    subscribeCell: (rowId, columnId, listener) => inner.subscribeCell(rowId, columnId, listener),
    subscribeRow: (rowId, listener) => inner.subscribeRow(rowId, listener),
    subscribeViewport: (listener) => inner.subscribeViewport(listener),
    update: (updater) => inner.update(updater),
    mutate: (mutator) => inner.mutate(mutator),
    notifyCell: (rowId, columnId) => inner.notifyCell(rowId, columnId),
    notifyRow: (rowId) => inner.notifyRow(rowId),
    notifyViewport: () => inner.notifyViewport(),
    notifyAllCells: () => inner.notifyAllCells(),
    notifyAllRows: () => inner.notifyAllRows(),
    batch(fn) {
      if (batchDepth === 0) batchStart = inner.getSnapshot();
      batchDepth += 1;
      try {
        return fn();
      } finally {
        batchDepth -= 1;
        if (batchDepth === 0) {
          const changed = batchStart !== inner.getSnapshot();
          batchStart = undefined;
          if (changed && !destroyed) fanOut();
        }
      }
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
    structure: {
      get: deriveStructure,
      version: () => deriveStructure().version,
      subscribe: (l) => structureListeners.subscribe(l, isDestroyed),
    },
    chrome: {
      get: deriveChrome,
      version: () => {
        deriveChrome();
        return chromeVersion;
      },
      subscribe: (l) => chromeListeners.subscribe(l, isDestroyed),
    },
    subscribeGroup(pathKey, listener) {
      if (destroyed) return () => {};
      let set = groupListeners.get(pathKey);
      if (!set) {
        set = new Set();
        groupListeners.set(pathKey, set);
      }
      set.add(listener);
      return () => {
        const s = groupListeners.get(pathKey);
        if (!s) return;
        s.delete(listener);
        if (s.size === 0) groupListeners.delete(pathKey);
      };
    },
    notifyGroup(pathKey) {
      if (destroyed) return;
      const set = groupListeners.get(pathKey);
      if (set) for (const l of Array.from(set)) l();
    },
    queryState: {
      start(key) {
        inner.update((s) => ({ ...s, queryState: startQueryState(s, key) }));
      },
      invalidate() {
        inner.update((s) => ({ ...s, queryState: invalidateQueryState(s) }));
      },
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
      innerUnsubscribe?.();
      innerUnsubscribe = undefined;
      inner.destroy();
      gridListeners.clear();
      renderListeners.clear();
      structureListeners.listeners.clear();
      chromeListeners.listeners.clear();
      groupListeners.clear();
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
    focusCell(rowId, columnId) {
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
      const id = store.nextIntentId();
      const request =
        resolvedColumnId !== undefined ? { id, rowId, columnId: resolvedColumnId } : { id, rowId };
      store.update((s) => ({
        ...s,
        focusedCell: { rowId, columnId: resolvedColumnId },
        pendingFocusRequest: request,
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
      const payloadBase = { anchor: event.anchor, preventDefault: false };
      if (event.target === "cell") {
        const payload: CellContextMenuEvent = {
          ...payloadBase,
          rowId: event.rowId,
          columnId: event.columnId,
        };
        events.cellContextMenu.emit(payload);
        return payload.preventDefault;
      }
      if (event.target === "row") {
        const payload: RowContextMenuEvent = { ...payloadBase, rowId: event.rowId };
        events.rowContextMenu.emit(payload);
        return payload.preventDefault;
      }
      const payload: HeaderContextMenuEvent = { ...payloadBase, columnId: event.columnId };
      events.headerContextMenu.emit(payload);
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
