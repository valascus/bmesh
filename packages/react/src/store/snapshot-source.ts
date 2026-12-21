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
 * Facets that land in later phases report documented defaults: `search` undefined, `filterSlots`
 * `{}`, `totals` undefined, `live` `{ mode: "auto", pending: 0 }`, `openRowId` undefined, `drafts`
 * empty, `keepOnTopIds` `[]`, `density` from the snapshot row height, `look` banded/horizontal.
 * Row state: `open` false, `editing` false, `band` "data".
 *
 * Every getter is consistent with the current snapshot; a channel notifies when its value differs
 * from the value its subscribers were last notified with, so a getter call between a snapshot
 * change and its notification can never swallow the notification.
 */
import type { GridApi, GridSnapshot, RenderRow } from "@bmesh/core";
import { rowInteractionKey } from "../rendering/row-interaction-state";
import type { GridSelectorState, GridSource, RowState, StructureView } from "./grid-source";

const SEP = "\u0002";

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

let unserialisable = 0;
const stableJson = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    // Not serialisable (cycle): treat as always changed.
    unserialisable += 1;
    return `\u0000${unserialisable}`;
  }
};

interface RowEntry {
  snapshot: GridSnapshot<unknown> | undefined;
  key: string;
  state: RowState;
  notifiedKey: string | undefined;
  readonly listeners: Set<() => void>;
}

const highlightKey = (snapshot: GridSnapshot<unknown>, rowId: string): string => {
  const set = snapshot.highlights.get(rowId);
  if (set === undefined || set.size === 0) return "";
  return [...set].sort().join(",");
};

const parseSpans = (spans: string): readonly (readonly [number, number])[] =>
  spans === ""
    ? []
    : spans
        .slice(0, -1)
        .split(",")
        .map((span) => {
          const [start = "0", end = "0"] = span.split("-");
          return [Number(start), Number(end)] as const;
        });

const rowStateFromKey = (key: string): RowState => {
  const [interaction = "", highlights = ""] = key.split(SEP);
  const [selected = "0", focused = "", spans = ""] = interaction.split("\u0001");
  return {
    selected: selected === "1",
    focusedColumnId: focused === "" ? undefined : focused,
    open: false,
    highlights: highlights === "" ? [] : highlights.split(","),
    rangeSpans: parseSpans(spans),
    editing: false,
    band: "data",
  };
};

const rowKey = (snapshot: GridSnapshot<unknown>, rowId: string): string =>
  `${rowInteractionKey(snapshot, rowId)}${SEP}${highlightKey(snapshot, rowId)}`;

export const createSnapshotSource = <TRow>(api: GridApi<TRow>): GridSource<TRow> => {
  type Snap = GridSnapshot<TRow>;

  // ── structure ──
  let structure: StructureView<TRow> | undefined;
  let structureSnapshot: Snap | undefined;
  let notifiedStructure: StructureView<TRow> | undefined;
  let layoutVersion = 0;
  let structureVersion = 0;

  const getStructure = (): StructureView<TRow> => {
    const snapshot = api.getSnapshot();
    if (structure !== undefined && structureSnapshot === snapshot) return structure;
    structureSnapshot = snapshot;
    const windowRowIds = snapshot.rows.map((row) => row.rowId);
    const firstIndex = snapshot.rowsStartIndex;
    const startOffset = snapshot.rowsStartOffset ?? firstIndex * snapshot.viewport.rowHeight;
    const scrollHeight =
      snapshot.scrollHeight ?? snapshot.rowIdByIndex.length * snapshot.viewport.rowHeight;
    const prev = structure;
    if (
      prev !== undefined &&
      prev.columnLayout === snapshot.columnLayout &&
      prev.firstIndex === firstIndex &&
      prev.startOffset === startOffset &&
      prev.scrollHeight === scrollHeight &&
      sameIds(prev.windowRowIds, windowRowIds)
    ) {
      return prev;
    }
    if (prev === undefined || prev.columnLayout !== snapshot.columnLayout) layoutVersion += 1;
    structureVersion += 1;
    structure = {
      version: structureVersion,
      windowRowIds:
        prev !== undefined && sameIds(prev.windowRowIds, windowRowIds)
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

  // ── row state ──
  const rows = new Map<string, RowEntry>();
  const entryOf = (rowId: string): RowEntry => {
    let entry = rows.get(rowId);
    if (entry === undefined) {
      entry = {
        snapshot: undefined,
        key: "",
        state: rowStateFromKey(""),
        notifiedKey: undefined,
        listeners: new Set(),
      };
      rows.set(rowId, entry);
    }
    return entry;
  };
  const syncRow = (rowId: string, entry: RowEntry): void => {
    const snapshot = api.getSnapshot() as GridSnapshot<unknown>;
    if (entry.snapshot === snapshot) return;
    entry.snapshot = snapshot;
    const key = rowKey(snapshot, rowId);
    if (key !== entry.key) {
      entry.key = key;
      entry.state = rowStateFromKey(key);
    }
  };
  const getRowState = (rowId: string): RowState => {
    const entry = entryOf(rowId);
    syncRow(rowId, entry);
    return entry.state;
  };

  // ── selector state ──
  let selectorState: GridSelectorState<TRow> | undefined;
  let selectorSnapshot: Snap | undefined;
  const memo = new Map<string, { json: string; value: unknown }>();
  /** Keeps the previous identity while the value is structurally equal. */
  const stable = <T>(name: string, value: T): T => {
    const json = stableJson(value);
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
    const selectionCount =
      selection.kind === "explicit"
        ? { value: selection.rowIds.size, precision: "exact" as const }
        : total === undefined
          ? { value: 0, precision: "unknown" as const }
          : {
              value: Math.max(0, total - selection.excludedRowIds.size),
              precision: "exact" as const,
            };
    selectorState = {
      status: snapshot.queryState.kind,
      totalCount: total,
      totalCountPrecision: total === undefined ? "none" : "exact",
      selection,
      selectionCount: stable("selectionCount", selectionCount),
      focusedCell: stable("focusedCell", snapshot.focusedCell),
      openRowId: undefined,
      columns: snapshot.columnLayout,
      sort: stable("sort", state.sort ?? []),
      groupBy: stable("groupBy", state.groupBy ?? []),
      expansion: stable("expansion", {
        expandedGroups: state.expandedGroups,
        expandedDetail: state.expandedDetail,
      }),
      search: undefined,
      effectiveFilter: stable("filter", state.filter),
      filterSlots: EMPTY_SLOTS,
      density: stable("density", { rowHeight: snapshot.viewport.rowHeight }),
      look: DEFAULT_LOOK,
      totals: undefined,
      live: DEFAULT_LIVE,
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
  let listenerCount = 0;
  let unsubscribeApi: (() => void) | undefined;

  const onSnapshot = (): void => {
    const pending: (() => void)[] = [];
    if (structureListeners.size > 0) {
      const next = getStructure();
      if (next !== notifiedStructure) {
        notifiedStructure = next;
        pending.push(...structureListeners);
      }
    }
    for (const [rowId, entry] of rows) {
      if (entry.listeners.size === 0) {
        // An unsubscribed lookup is kept only until the next snapshot (identity-stable getter).
        rows.delete(rowId);
        continue;
      }
      syncRow(rowId, entry);
      if (entry.key !== entry.notifiedKey) {
        entry.notifiedKey = entry.key;
        pending.push(...entry.listeners);
      }
    }
    if (chromeListeners.size > 0) {
      const next = getSelectorState();
      if (next !== notifiedSelector) {
        notifiedSelector = next;
        pending.push(...chromeListeners);
      }
    }
    if (groupListeners.size > 0) {
      const snapshot = api.getSnapshot();
      for (const [pathKey, listeners] of groupListeners) {
        const row = groupRowOf(snapshot, pathKey);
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

  const retain = (): void => {
    listenerCount += 1;
    if (unsubscribeApi === undefined) unsubscribeApi = api.subscribe(onSnapshot);
  };
  const release = (): void => {
    listenerCount -= 1;
    if (listenerCount === 0 && unsubscribeApi !== undefined) {
      unsubscribeApi();
      unsubscribeApi = undefined;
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
    getRowState,
    subscribeRowState(rowId, cb) {
      const entry = entryOf(rowId);
      syncRow(rowId, entry);
      entry.notifiedKey ??= entry.key;
      return addTo(entry.listeners, cb, () => rows.delete(rowId));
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
    getScroll,
    subscribeScroll(cb) {
      notifiedScroll = getScroll();
      return addTo(scrollListeners, cb);
    },
  };
};

const EMPTY_SLOTS = Object.freeze({}) as Readonly<Record<string, never>>;
const DEFAULT_LOOK = Object.freeze({ banded: false, lines: "horizontal" as const });
const DEFAULT_LIVE = Object.freeze({ mode: "auto" as const, pending: 0 });
const NO_IDS: readonly string[] = Object.freeze([]);
const NO_DRAFTS = Object.freeze({ count: 0, forcedVisibleColumns: NO_IDS });
