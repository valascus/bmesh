/**
 * `GridSource` over today's `GridSnapshot` (phase P2 §2). One `api.subscribe` feeds every
 * channel:
 * - structure: a memoised `StructureView`, identity reused while the window ids, offsets and the
 *   column layout are unchanged;
 * - row state: a hub that recomputes the key of each subscribed (mounted) row and notifies only the
 *   rows whose key changed;
 * - chrome: a `GridSelectorState` derived once per snapshot (selectors filter with `isEqual`);
 * - snapshot: every publication that does more than move the focused cell;
 * - words: another locale or other messages;
 * - scroll: notified when `viewport.scrollTop/scrollLeft` change.
 *
 * Facets that land in later phases report documented defaults:
 * `openRowId` undefined, `density` from the snapshot row height.
 * Row state: `open` false, `editing` false, `band` "data".
 *
 * Every getter is consistent with the current snapshot; a channel notifies when its value differs
 * from the value its subscribers were last notified with, so a getter call between a snapshot
 * change and its notification can never swallow the notification.
 */
import {
  densityOf,
  type GridApi,
  type GridSnapshot,
  type LiveState,
  type RenderRow,
  interactionOf,
} from "@bmesh/core";
import { computeRenderRowMetrics, createRowStateChannel } from "@bmesh/core/internal";
import type { GridSelectorState, GridSource, StructureView } from "./grid-source";
import { structuralKey } from "../hooks/grid-options";
import { shallowEqual } from "./shallow-equal";
import { internalOf } from "../internal-api";

/** Group, detail and placeholder rows carry structure (counts, expansion, load state). */
const sameStructuralRows = <TRow>(
  a: readonly RenderRow<TRow>[],
  b: readonly RenderRow<TRow>[],
): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((row, i) => row === b[i] || (row.kind === "data" && b[i]!.kind === "data")));

/** What a scroll changes, and what a focus move does. */
const SCROLLED = /^(viewport|rows|rowsStart.*|rowIdByIndex|renderRowMetrics)$/;
const FOCUSED = /^focusedCell$/;
/**
 * True when nothing but these `facets` differs. A snapshot with nothing new in it announces what is
 * not in it (a search or filter that waits for its debounce): the callers look for what did change.
 */
const changedOnly = <TRow>(
  a: GridSnapshot<TRow>,
  b: GridSnapshot<TRow>,
  facets: RegExp,
): boolean => {
  for (const key in { ...a, ...b }) {
    if (a[key as "rows"] !== b[key as "rows"] && !facets.test(key)) return false;
  }
  return a.viewport.rowHeight === b.viewport.rowHeight;
};

/** `b` is `a` at another scroll position or size: every row that both show is the same. */
const isScrolled = <TRow>(a: GridSnapshot<TRow>, b: GridSnapshot<TRow>): boolean => {
  const shift = b.rowsStartIndex - a.rowsStartIndex;
  return (
    a.viewport !== b.viewport &&
    changedOnly(a, b, SCROLLED) &&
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
  let notifiedStructure: StructureView<TRow> | undefined;

  const getStructure = (): StructureView<TRow> => {
    const snapshot = api.getSnapshot();
    if (structure !== undefined && structureSnapshot === snapshot) return structure;
    structureSnapshot = snapshot;
    const prev = structure;
    let windowRowIds: readonly string[] | undefined = prev?.windowRowIds;
    if (windowRowIds === undefined || prev?.rows !== snapshot.rows) {
      const ids = snapshot.rows.map((row) => row.rowId);
      if (!shallowEqual(windowRowIds, ids)) windowRowIds = ids;
    }
    const firstIndex = snapshot.rowsStartIndex;
    const { rowHeight } = snapshot.viewport;
    const startOffset = snapshot.rowsStartOffset ?? firstIndex * rowHeight;
    const scrollHeight =
      snapshot.scrollHeight ?? (snapshot.totalCount ?? windowRowIds!.length) * rowHeight;
    const metrics =
      snapshot.renderRowMetrics ?? computeRenderRowMetrics(snapshot.rows, () => rowHeight);
    const { columnLayout } = snapshot;
    const next: StructureView<TRow> = {
      windowRowIds: windowRowIds!,
      rows: snapshot.rows,
      firstIndex,
      startOffset,
      scrollHeight,
      metrics,
      columnLayout,
      columnLayoutVersion:
        (prev?.columnLayoutVersion ?? 0) + (prev?.columnLayout === columnLayout ? 0 : 1),
    };
    if (
      prev === undefined ||
      !shallowEqual({ ...prev, rows: next.rows }, next) ||
      !sameStructuralRows(prev.rows, next.rows)
    ) {
      structure = next;
    }
    return structure!;
  };

  // ── row state (core channel over the snapshot) ──
  const rowState = createRowStateChannel(
    () => api.getSnapshot(),
    () => ({
      openRowId: openRowOf(api as GridApi<unknown>),
      isSelected: api.isRowSelected,
      rowIndexOf: (rowId) => internalOf(api)._displayRows().indexOf(rowId),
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
  /** The facets that take work to read; a focus move and a scroll change none of them. */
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
      density: stable("density", { rowHeight: api.getSnapshot().viewport.rowHeight }),
    };
  };
  /** Of the published snapshot: `getState` writes out the whole selection, so not for each arrow key. */
  let facets: ReturnType<typeof facetsOf> | undefined;
  const getSelectorState = (): GridSelectorState<TRow> => {
    const snapshot = api.getSnapshot();
    const look = densityOf(api).getLook(); // not of the snapshot, as the open row is not
    if (selectorState?.look === look && selectorSnapshot === snapshot) return selectorState;
    if (!facets || snapshot !== seen) facets = facetsOf();
    selectorSnapshot = snapshot;
    const selection = snapshot.selection;
    const total = snapshot.totalCount;
    selectorState = {
      ...facets,
      status: snapshot.queryState.kind,
      totalCount: total,
      get totalCountPrecision() {
        return total === undefined ? "none" : api.getCapabilities().totalCount;
      },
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
      look,
      totals: snapshot.totals,
      live: snapshot.live ?? NOT_DEFERRED,
      drafts: snapshot.drafts ?? NO_DRAFTS,
      keepOnTopIds: api.getKeepOnTopIds(),
      get windowRowIds() {
        readsWindow = true;
        return getStructure().windowRowIds;
      },
    };
    return selectorState;
  };
  let notifiedSelector: GridSelectorState<TRow> | undefined;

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
  const wordListeners = new Set<() => void>();
  let seen: Snap | undefined;
  /** `setLocale` and `setMessages` write into the snapshot: the next publication tells of it. */
  let messages: Snap["messages"];
  let locale: Snap["locale"];
  let listenerCount = 0;
  let unsubscribeApi: (() => void) | undefined;

  const onSnapshot = (): void => {
    const pending: (() => void)[] = [];
    const previous = seen;
    seen = api.getSnapshot();
    if (seen === previous) selectorSnapshot = undefined; // the open row, which is not in it
    const sameWords = messages === seen.messages && locale === seen.locale;
    ({ messages, locale } = seen);
    if (!sameWords) pending.push(...wordListeners);
    // A focus move changes the state of two rows at most, and no structure.
    const isFocusMove =
      previous !== undefined &&
      sameWords &&
      previous.focusedCell !== seen.focusedCell &&
      changedOnly(previous, seen, FOCUSED);
    // A scroll changes the window alone, and while no row moves only the scroll channel.
    const scrolled = previous !== undefined && sameWords && isScrolled(previous, seen);
    if (scrolled && !readsWindow && selectorSnapshot === previous) selectorSnapshot = seen;
    if (!isFocusMove) {
      if (!scrolled) facets = undefined;
      pending.push(...snapshotListeners);
    }
    if (
      !scrolled ||
      previous.rows !== seen.rows ||
      previous.rowsStartOffset !== seen.rowsStartOffset
    ) {
      if (structureListeners.size > 0 && !isFocusMove) {
        const next = getStructure();
        if (next !== notifiedStructure) {
          notifiedStructure = next;
          pending.push(...structureListeners);
        }
      }
      // A cell range is drawn between the rows of the window that hold its corners.
      if (!scrolled || seen.cellRanges?.length)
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
    }
    if (scrollListeners.size > 0) {
      const next = getScroll();
      if (next !== notifiedScroll) {
        notifiedScroll = next;
        pending.push(...scrollListeners);
      }
    }
    for (const listener of pending) listener();
    // R-PRO-04: it ends with the column or the row of a corner.
    if (rowState.isRangeLost()) api.setCellRanges([]);
  };

  let unsubscribeOthers: (() => void)[] = [];
  /** Holds the api subscription until the listener leaves (`off`). */
  const hold = (off: () => void): (() => void) => {
    listenerCount += 1;
    if (unsubscribeApi === undefined) {
      seen = selectorSnapshot = undefined; // publications went by unheard
      unsubscribeApi = api.subscribe(onSnapshot, { render: true });
      // An open-row change re-publishes row state (only the old and new open rows re-render).
      const onOther = (): void => {
        selectorState = undefined; // it has the open row and the look, and there is no new snapshot
        onSnapshot();
      };
      unsubscribeOthers = [
        interactionOf(api).subscribeOpenRow(onOther),
        densityOf(api).subscribeLook(onOther),
      ];
    }
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      off();
      listenerCount -= 1;
      if (listenerCount > 0) return;
      unsubscribeApi?.();
      for (const stop of unsubscribeOthers) stop();
      unsubscribeApi = undefined;
    };
  };
  const addTo = (set: Set<() => void>, cb: () => void): (() => void) => {
    const listener = () => cb();
    set.add(listener);
    return hold(() => set.delete(listener));
  };

  return {
    getStructure,
    subscribeStructure(cb) {
      notifiedStructure ??= getStructure();
      return addTo(structureListeners, cb);
    },
    getRowState: rowState.getRowState,
    subscribeRowState: (rowId, cb) => hold(rowState.subscribeRowState(rowId, cb)),
    subscribeCell: (rowId, columnId, cb) => api.subscribeCell(rowId, columnId, cb),
    getSelectorState,
    subscribeChrome(cb) {
      notifiedSelector ??= getSelectorState();
      return addTo(chromeListeners, cb);
    },
    subscribeSnapshot: (cb) => addTo(snapshotListeners, cb),
    subscribeWords: (cb) => addTo(wordListeners, cb),
    getScroll,
    subscribeScroll(cb) {
      notifiedScroll = getScroll();
      return addTo(scrollListeners, cb);
    },
  };
};

/** The live state of a grid without the `live` option. */
export const NOT_DEFERRED: LiveState = {
  mode: "apply",
  stale: false,
  pendingCount: 0,
};
const NO_IDS: readonly string[] = /* @__PURE__ */ Object.freeze([]);
const NO_DRAFTS = /* @__PURE__ */ Object.freeze({ count: 0, forcedVisibleColumns: NO_IDS });
