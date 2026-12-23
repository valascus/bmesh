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

/**
 * True when `b` is `a` with another `facet`: another viewport (a scroll that moves no row, a resize)
 * or focused cell. A snapshot with nothing new in it announces what is not in it: a search or filter
 * that waits for its debounce.
 */
const changedOnly = <TRow>(
  a: GridSnapshot<TRow>,
  b: GridSnapshot<TRow>,
  facet: "viewport" | "focusedCell",
): boolean => {
  if (a[facet] === b[facet]) return false;
  for (const key in { ...a, ...b }) {
    if (key !== facet && a[key as "rows"] !== b[key as "rows"]) return false;
  }
  return a.viewport.rowHeight === b.viewport.rowHeight;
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
  let structureVersion = 0;

  const getStructure = (): StructureView<TRow> => {
    const snapshot = api.getSnapshot();
    if (structure !== undefined && structureSnapshot === snapshot) return structure;
    structureSnapshot = snapshot;
    const prev = structure;
    const windowRowIds =
      prev !== undefined && structureRows === snapshot.rows
        ? prev.windowRowIds
        : snapshot.rows.map((row) => row.rowId);
    const firstIndex = snapshot.rowsStartIndex;
    const startOffset = snapshot.rowsStartOffset ?? firstIndex * snapshot.viewport.rowHeight;
    const scrollHeight =
      snapshot.scrollHeight ?? snapshot.rowIdByIndex.length * snapshot.viewport.rowHeight;
    if (
      prev !== undefined &&
      prev.columnLayout === snapshot.columnLayout &&
      prev.firstIndex === firstIndex &&
      prev.startOffset === startOffset &&
      prev.scrollHeight === scrollHeight &&
      shallowEqual(prev.windowRowIds, windowRowIds) &&
      sameStructuralRows(structureRows, snapshot.rows)
    ) {
      return prev;
    }
    structureRows = snapshot.rows;
    if (prev === undefined || prev.columnLayout !== snapshot.columnLayout) layoutVersion += 1;
    structureVersion += 1;
    structure = {
      version: structureVersion,
      windowRowIds:
        prev !== undefined && shallowEqual(prev.windowRowIds, windowRowIds)
          ? prev.windowRowIds
          : windowRowIds,
      rows: snapshot.rows,
      firstIndex,
      startOffset,
      scrollHeight,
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
  const memo = new Map<string, { json: string; value: unknown }>();
  /** Keeps the previous identity while the value is structurally equal. */
  const stable = <T>(name: string, value: T): T => {
    const json = structuralKey(value);
    const prev = memo.get(name);
    if (prev !== undefined && prev.json === json) return prev.value as T;
    memo.set(name, { json, value });
    return value;
  };
  /** The facets that take work to read; a focus move changes none of them. */
  const facetsOf = () => {
    const state = api.getState();
    return {
      selectionCount: stable("selectionCount", api.getSelectionCount()),
      sort: stable("sort", state.sort ?? []),
      groupBy: stable("groupBy", state.groupBy ?? []),
      expansion: stable("expansion", {
        expandedGroups: state.expandedGroups,
        expandedDetail: state.expandedDetail,
      }),
      effectiveFilter: stable("filter", state.filter),
    };
  };
  let facets: ReturnType<typeof facetsOf> | undefined;
  /** The snapshot before the current one, when only the focused cell differs. */
  let movedFrom: Snap | undefined;
  const getSelectorState = (): GridSelectorState<TRow> => {
    const snapshot = api.getSnapshot();
    if (selectorState !== undefined && selectorSnapshot === snapshot) return selectorState;
    // `getState` writes out the whole selection: not for each arrow key.
    if (!facets || snapshot !== seen || selectorSnapshot !== movedFrom) facets = facetsOf();
    selectorSnapshot = snapshot;
    const selection = snapshot.selection;
    const total = snapshot.totalCount;
    selectorState = {
      ...facets,
      status: snapshot.queryState.kind,
      totalCount: total,
      totalCountPrecision: total === undefined ? "none" : "exact",
      selection,
      focusedCell: stable("focusedCell", snapshot.focusedCell),
      openRowId: openRowOf(api as GridApi<unknown>),
      columns: snapshot.columnLayout,
      // Read when a selector asks: most grids have no search and no slots.
      get search() {
        return stable("search", api.getSearch());
      },
      get filterSlots() {
        return api.getFilterSlots();
      },
      density: stable("density", { rowHeight: snapshot.viewport.rowHeight }),
      look: DEFAULT_LOOK,
      totals: undefined,
      live: snapshot.live ?? NOT_DEFERRED,
      drafts: NO_DRAFTS,
      keepOnTopIds: NO_IDS,
      windowRowIds: getStructure().windowRowIds,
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
  const snapshotListeners = new Set<() => void>();
  let seen: Snap | undefined;
  let listenerCount = 0;
  let unsubscribeApi: (() => void) | undefined;

  const onSnapshot = (): void => {
    const pending: (() => void)[] = [];
    const previous = seen;
    seen = api.getSnapshot();
    // A focus move changes the state of two rows at most, and no structure.
    const isFocusMove = previous !== undefined && changedOnly(previous, seen, "focusedCell");
    movedFrom = isFocusMove ? previous : undefined;
    if (!isFocusMove) pending.push(...snapshotListeners);
    // Nothing but the scroll channel depends on the offsets: a scroll derives nothing else.
    if (previous === undefined || !changedOnly(previous, seen, "viewport")) {
      if (structureListeners.size > 0 && !isFocusMove) {
        const next = getStructure();
        if (next !== notifiedStructure) {
          notifiedStructure = next;
          pending.push(...structureListeners);
        }
      }
      rowState.publish(
        isFocusMove
          ? [previous.focusedCell?.rowId ?? "", seen.focusedCell?.rowId ?? ""]
          : undefined,
      );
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
      seen = undefined; // publications went by unheard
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
  const addTo = (set: Set<() => void>, cb: () => void, onEmpty?: () => void): (() => void) => {
    const listener = () => cb();
    set.add(listener);
    retain();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      set.delete(listener);
      if (set.size === 0) onEmpty?.();
      release();
    };
  };

  return {
    getStructure,
    subscribeStructure(cb) {
      notifiedStructure ??= getStructure();
      return addTo(structureListeners, cb);
    },
    getRowState: rowState.getRowState,
    subscribeRowState(rowId, cb) {
      const off = rowState.subscribeRowState(rowId, cb);
      retain();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        off();
        release();
      };
    },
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
    subscribeSnapshot: (cb) => addTo(snapshotListeners, cb),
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
