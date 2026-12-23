/**
 * `GridSource` over today's `GridSnapshot` (phase v2-02 §2). One `api.subscribe` feeds every
 * channel:
 * - structure: a memoised `StructureView`, identity reused while the window ids, offsets and the
 *   column layout are unchanged;
 * - row state: a hub that recomputes the key of each subscribed (mounted) row and notifies only the
 *   rows whose key changed;
 * - chrome: a `GridSelectorState` derived once per snapshot (selectors filter with `isEqual`);
 * - groups: notified when the group render row for a path key changes identity;
 * - scroll: notified when `viewport.scrollTop/scrollLeft` change.
 *
 * Facets that land in later phases report documented defaults:
 * `totals` undefined, `openRowId` undefined, `drafts`
 * empty, `keepOnTopIds` `[]`, `density` from the snapshot row height, `look` banded/horizontal.
 * Row state: `open` false, `editing` false, `band` "data".
 *
 * Every getter is consistent with the current snapshot; a channel notifies when its value differs
 * from the value its subscribers were last notified with, so a getter call between a snapshot
 * change and its notification can never swallow the notification.
 */
import {
  computeRenderRowMetrics,
  createRowStateChannel,
  type GridApi,
  type GridSnapshot,
  type LiveState,
  type RenderRow,
  interactionOf,
} from "@bmesh/core";
import type { GridSelectorState, GridSource, StructureView } from "./grid-source";
import { structuralKey } from "../hooks/grid-options";
import { shallowEqual } from "./shallow-equal";

/** Group, detail and placeholder rows carry structure (counts, expansion, load state). */
const sameStructuralRows = <TRow>(
  a: readonly RenderRow<TRow>[],
  b: readonly RenderRow<TRow>[],
): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((row, i) => row === b[i] || (row.kind === "data" && b[i]!.kind === "data")));

/** What a scroll changes. */
const SCROLLED = /^(viewport|rows|rowsStart.*|rowIdByIndex|renderRowMetrics)$/;
/**
 * True when `b` is `a` at another scroll position (or size): the same list, in which every row that
 * both show is the same. A snapshot with nothing new in it announces what is not in it: a search or
 * filter that waits for its debounce.
 */
const isScrolled = <TRow>(a: GridSnapshot<TRow>, b: GridSnapshot<TRow>): boolean => {
  for (const key in { ...a, ...b }) {
    if (a[key as "rows"] !== b[key as "rows"] && !SCROLLED.test(key)) return false;
  }
  const shift = b.rowsStartIndex - a.rowsStartIndex;
  return (
    a.viewport !== b.viewport &&
    a.viewport.rowHeight === b.viewport.rowHeight &&
    b.rows.every((row, i) => row === (a.rows[i + shift] ?? row))
  );
};

/** The open row from the core interaction host (`interactionOf(api)`, §7.7, R-PRO-24). */
const openRowOf = (api: GridApi<unknown>): string | undefined => interactionOf(api).getOpenRow();

export const createSnapshotSource = <TRow>(api: GridApi<TRow>): GridSource<TRow> => {
  type Snap = GridSnapshot<TRow>;

  // ── structure ──
  let structure: StructureView<TRow> | undefined;
  let structureSnapshot: Snap | undefined;
  let structureRows: Snap["rows"] = [];
  let notifiedStructure: StructureView<TRow> | undefined;
  let layoutVersion = 0;

  const getStructure = (): StructureView<TRow> => {
    const snapshot = api.getSnapshot();
    if (structure !== undefined && structureSnapshot === snapshot) return structure;
    structureSnapshot = snapshot;
    const windowRowIds = snapshot.rows.map((row) => row.rowId);
    const firstIndex = snapshot.rowsStartIndex;
    const { rowHeight } = snapshot.viewport;
    const startOffset = snapshot.rowsStartOffset ?? firstIndex * rowHeight;
    const scrollHeight =
      snapshot.scrollHeight ?? (snapshot.totalCount ?? windowRowIds.length) * rowHeight;
    const metrics =
      snapshot.renderRowMetrics ?? computeRenderRowMetrics(snapshot.rows, () => rowHeight);
    const prev = structure;
    if (
      prev !== undefined &&
      prev.columnLayout === snapshot.columnLayout &&
      prev.firstIndex === firstIndex &&
      prev.startOffset === startOffset &&
      prev.scrollHeight === scrollHeight &&
      prev.metrics === metrics &&
      shallowEqual(prev.windowRowIds, windowRowIds) &&
      sameStructuralRows(structureRows, snapshot.rows)
    ) {
      return prev;
    }
    structureRows = snapshot.rows;
    if (prev === undefined || prev.columnLayout !== snapshot.columnLayout) layoutVersion += 1;
    structure = {
      windowRowIds:
        prev !== undefined && shallowEqual(prev.windowRowIds, windowRowIds)
          ? prev.windowRowIds
          : windowRowIds,
      rows: snapshot.rows,
      firstIndex,
      startOffset,
      scrollHeight,
      metrics,
      columnLayout: snapshot.columnLayout,
      columnLayoutVersion: layoutVersion,
    };
    return structure;
  };

  // ── row state (core channel over the snapshot) ──
  const rowState = createRowStateChannel(
    () => api.getSnapshot(),
    () => ({
      openRowId: openRowOf(api as GridApi<unknown>),
      isSelected: api.isRowSelected,
    }),
  );

  // ── selector state ──
  let selectorState: GridSelectorState<TRow> | undefined;
  let selectorSnapshot: Snap | undefined;
  /** A selector reads the window: only then a scroll changes the state. */
  let readsWindow = false;
  const memo = new Map<string, { json: string; value: unknown }>();
  /** Keeps the previous identity while the value is structurally equal. */
  const stable = <T>(name: string, value: T): T => {
    const json = structuralKey(value);
    const prev = memo.get(name);
    if (prev !== undefined && prev.json === json) return prev.value as T;
    memo.set(name, { json, value });
    return value;
  };
  const getSelectorState = (): GridSelectorState<TRow> => {
    const snapshot = api.getSnapshot();
    if (selectorState !== undefined && selectorSnapshot === snapshot) return selectorState;
    selectorSnapshot = snapshot;
    const state = api.getState();
    const selection = snapshot.selection;
    const total = snapshot.totalCount;
    selectorState = {
      status: snapshot.queryState.kind,
      totalCount: total,
      totalCountPrecision: total === undefined ? "none" : "exact",
      selection,
      selectionCount: stable("selectionCount", api.getSelectionCount()),
      focusedCell: stable("focusedCell", snapshot.focusedCell),
      openRowId: openRowOf(api as GridApi<unknown>),
      columns: snapshot.columnLayout,
      sort: stable("sort", state.sort ?? []),
      groupBy: stable("groupBy", state.groupBy ?? []),
      expansion: stable("expansion", {
        expandedGroups: state.expandedGroups,
        expandedDetail: state.expandedDetail,
      }),
      // Read when a selector asks: most grids have no search and no slots.
      get search() {
        return stable("search", api.getSearch());
      },
      effectiveFilter: stable("filter", state.filter),
      get filterSlots() {
        return api.getFilterSlots();
      },
      density: stable("density", { rowHeight: snapshot.viewport.rowHeight }),
      look: DEFAULT_LOOK,
      totals: undefined,
      live: snapshot.live ?? NOT_DEFERRED,
      drafts: NO_DRAFTS,
      keepOnTopIds: NO_IDS,
      get windowRowIds() {
        readsWindow = true;
        return getStructure().windowRowIds;
      },
    };
    return selectorState;
  };
  let notifiedSelector: GridSelectorState<TRow> | undefined;

  // ── groups ──
  const groupListeners = new Map<string, Set<() => void>>();
  const groupSeen = new Map<string, RenderRow<TRow> | undefined>();
  const groupRowOf = (snapshot: Snap, pathKey: string): RenderRow<TRow> | undefined =>
    snapshot.rows.find((row) => row.kind === "group" && row.rowId === pathKey);

  // ── scroll ──
  let scroll: { readonly top: number; readonly left: number } = { top: 0, left: 0 };
  let notifiedScroll = scroll;
  const getScroll = () => {
    const { scrollTop, scrollLeft } = api.getSnapshot().viewport;
    if (scroll.top !== scrollTop || scroll.left !== scrollLeft) {
      scroll = { top: scrollTop, left: scrollLeft };
    }
    return scroll;
  };

  // ── the one api subscription ──
  const structureListeners = new Set<() => void>();
  const chromeListeners = new Set<() => void>();
  const scrollListeners = new Set<() => void>();
  let seen: Snap | undefined;
  let listenerCount = 0;
  let unsubscribeApi: (() => void) | undefined;

  const onSnapshot = (): void => {
    const pending: (() => void)[] = [];
    const previous = seen;
    seen = api.getSnapshot();
    // A scroll changes the window alone, and while no row moves only the scroll channel.
    const scrolled = previous !== undefined && isScrolled(previous, seen);
    if (scrolled && !readsWindow && selectorSnapshot === previous) selectorSnapshot = seen;
    if (
      !scrolled ||
      previous.rows !== seen.rows ||
      previous.rowsStartOffset !== seen.rowsStartOffset
    ) {
      if (structureListeners.size > 0) {
        const next = getStructure();
        if (next !== notifiedStructure) {
          notifiedStructure = next;
          pending.push(...structureListeners);
        }
      }
      // A cell range is drawn between the rows of the window that hold its corners.
      if (!scrolled || seen.cellRanges) rowState.publish();
      if (chromeListeners.size > 0) {
        const next = getSelectorState();
        if (next !== notifiedSelector) {
          notifiedSelector = next;
          pending.push(...chromeListeners);
        }
      }
      for (const [pathKey, listeners] of groupListeners) {
        const row = groupRowOf(seen, pathKey);
        if (row !== groupSeen.get(pathKey)) {
          groupSeen.set(pathKey, row);
          pending.push(...listeners);
        }
      }
    }
    if (scrollListeners.size > 0) {
      const next = getScroll();
      if (next !== notifiedScroll) {
        notifiedScroll = next;
        pending.push(...scrollListeners);
      }
    }
    for (const listener of pending) listener();
  };

  let unsubscribeOpenRow: (() => void) | undefined;
  const retain = (): void => {
    listenerCount += 1;
    if (unsubscribeApi === undefined) {
      unsubscribeApi = api.subscribe(onSnapshot, { render: true });
      // An open-row change re-publishes row state (only the old and new open rows re-render).
      unsubscribeOpenRow = interactionOf(api).subscribeOpenRow(onSnapshot);
    }
  };
  const release = (): void => {
    listenerCount -= 1;
    if (listenerCount === 0 && unsubscribeApi !== undefined) {
      unsubscribeApi();
      unsubscribeApi = undefined;
      unsubscribeOpenRow?.();
      unsubscribeOpenRow = undefined;
    }
  };
  /** A subscription that keeps the one of the api, until it is let go (once). */
  const retained = (off: () => void): (() => void) => {
    retain();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      off();
      release();
    };
  };
  const addTo = (set: Set<() => void>, cb: () => void, onEmpty?: () => void): (() => void) => {
    const listener = () => cb();
    set.add(listener);
    return retained(() => {
      set.delete(listener);
      if (set.size === 0) onEmpty?.();
    });
  };

  return {
    getStructure,
    subscribeStructure(cb) {
      notifiedStructure ??= getStructure();
      return addTo(structureListeners, cb);
    },
    getRowState: rowState.getRowState,
    subscribeRowState: (rowId, cb) => retained(rowState.subscribeRowState(rowId, cb)),
    subscribeCell: (rowId, columnId, cb) => api.subscribeCell(rowId, columnId, cb),
    getSelectorState,
    subscribeChrome(cb) {
      notifiedSelector ??= getSelectorState();
      return addTo(chromeListeners, cb);
    },
    subscribeGroup(pathKey, cb) {
      let set = groupListeners.get(pathKey);
      if (set === undefined) {
        set = new Set();
        groupListeners.set(pathKey, set);
        groupSeen.set(pathKey, groupRowOf(api.getSnapshot(), pathKey));
      }
      return addTo(set, cb, () => {
        groupListeners.delete(pathKey);
        groupSeen.delete(pathKey);
      });
    },
    getScroll,
    subscribeScroll(cb) {
      notifiedScroll = getScroll();
      return addTo(scrollListeners, cb);
    },
  };
};

const DEFAULT_LOOK = /* @__PURE__ */ Object.freeze({ banded: false, lines: "horizontal" as const });
/** The live state of a grid without the `live` option. */
export const NOT_DEFERRED: LiveState = {
  mode: "apply",
  stale: false,
  pendingCount: 0,
};
const NO_IDS: readonly string[] = /* @__PURE__ */ Object.freeze([]);
const NO_DRAFTS = /* @__PURE__ */ Object.freeze({ count: 0, forcedVisibleColumns: NO_IDS });
