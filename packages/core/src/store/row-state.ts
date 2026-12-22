/**
 * The `rowState` channel (phase v2-02 §2, D-5): per-row interaction state (selected, focused
 * column, range spans, highlights, open, editing, band) derived from the published snapshot.
 *
 * `createRowStateChannel` keeps one entry per SUBSCRIBED row and, on each snapshot, recomputes a
 * primitive key for those rows only and notifies the rows whose key changed — a selection, focus
 * or range change notifies exactly the affected mounted rows. `getRowState` is identity-stable
 * while the row's key is unchanged.
 *
 * Today the React layer builds it over `GridApi.subscribe/getSnapshot` (react `snapshot-source`).
 * The composition root can later build it over the GridStore and expose
 * `api.subscribeRowState/getRowState` with one wiring line.
 */
import type { ColumnLayoutState } from "../grid/column-layout";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { isSelected } from "../selection/sel";
import type { PathKey } from "../group-tree/path-key";

export interface RowState {
  readonly selected: boolean;
  readonly focusedColumnId: string | undefined;
  readonly open: boolean;
  readonly highlights: readonly string[];
  readonly rangeSpans: readonly (readonly [number, number])[];
  readonly editing: boolean;
  readonly band: "data" | "keep-on-top" | "draft";
}

export interface RowStateChannel {
  getRowState(rowId: string): RowState;
  subscribeRowState(rowId: string, listener: () => void): () => void;
  /** Call once per published snapshot: notifies the subscribed rows whose state changed. */
  publish(): void;
  /** Number of subscribed rows (diagnostics/tests). */
  size(): number;
}

interface RangeSpan {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

interface RangeModel {
  rowIndexById: ReadonlyMap<string, number>;
  spans: readonly RangeSpan[];
}

const visibleIdsByLayout = /* @__PURE__ */ new WeakMap<object, readonly string[]>();

/** Visible column ids in pane order (start, main, end), memoised per layout object. */
export const visibleColumnIdsOf = <TRow>(layout: ColumnLayoutState<TRow>): readonly string[] => {
  let ids = visibleIdsByLayout.get(layout);
  if (!ids) {
    const toId = (column: NormalizedColumn<TRow>) => column.id;
    ids = [
      ...layout.visibleStart.map(toId),
      ...layout.visibleMain.map(toId),
      ...layout.visibleEnd.map(toId),
    ];
    visibleIdsByLayout.set(layout, ids);
  }
  return ids;
};

const rangeModels = /* @__PURE__ */ new WeakMap<object, RangeModel | null>();

const rangeModelOf = <TRow>(snapshot: GridSnapshot<TRow>): RangeModel | null => {
  const { cellRanges } = snapshot;
  if (!cellRanges || cellRanges.length === 0) return null;
  const cached = rangeModels.get(snapshot);
  if (cached !== undefined) return cached;
  const rowIds = snapshot.rowIdByIndex;
  const columnIds = visibleColumnIdsOf(snapshot.columnLayout);
  const rowIndexById = new Map(rowIds.map((rowId, index) => [rowId, index] as const));
  const columnIndexById = new Map(columnIds.map((columnId, index) => [columnId, index] as const));
  const spans: RangeSpan[] = [];
  for (const range of cellRanges) {
    const anchorRow = rowIndexById.get(range.anchor.rowId);
    const focusRow = rowIndexById.get(range.focus.rowId);
    const anchorColumn = columnIndexById.get(range.anchor.columnId);
    const focusColumn = columnIndexById.get(range.focus.columnId);
    if (
      anchorRow === undefined ||
      focusRow === undefined ||
      anchorColumn === undefined ||
      focusColumn === undefined
    ) {
      continue;
    }
    spans.push({
      rowStart: Math.min(anchorRow, focusRow),
      rowEnd: Math.max(anchorRow, focusRow),
      colStart: Math.min(anchorColumn, focusColumn),
      colEnd: Math.max(anchorColumn, focusColumn),
    });
  }
  const model = spans.length > 0 ? { rowIndexById, spans } : null;
  rangeModels.set(snapshot, model);
  return model;
};

const parentPaths = /* @__PURE__ */ new WeakMap<object, ReadonlyMap<string, PathKey>>();

/** The group of a row in the window; only group rules need it. */
const parentPathOf = <TRow>(snapshot: GridSnapshot<TRow>, rowId: string): PathKey | null => {
  if (snapshot.selection.rules.size === 0) return null;
  let paths = parentPaths.get(snapshot.rows);
  if (!paths) {
    paths = new Map(
      snapshot.rows.flatMap((row) =>
        row.kind === "data" && row.parentPath !== undefined
          ? [[row.rowId, row.parentPath] as const]
          : [],
      ),
    );
    parentPaths.set(snapshot.rows, paths);
  }
  return paths.get(rowId) ?? null;
};

const SEP = "\u0001";

/** Inputs of a row's state that are not on `GridSnapshot` yet (open row: P2 (c) / P5). */
export interface RowStateExtras {
  readonly openRowId?: string | undefined;
}

/** A primitive that changes only when this row's state changes. */
export const rowStateKey = <TRow>(
  snapshot: GridSnapshot<TRow>,
  rowId: string,
  extras?: RowStateExtras,
): string => {
  const selected = isSelected(snapshot.selection, rowId, parentPathOf(snapshot, rowId)) ? "1" : "0";
  const focused = snapshot.focusedCell?.rowId === rowId ? snapshot.focusedCell.columnId : "";
  let spans = "";
  const model = rangeModelOf(snapshot);
  if (model) {
    const rowIndex = model.rowIndexById.get(rowId);
    if (rowIndex !== undefined) {
      for (const span of model.spans) {
        if (rowIndex >= span.rowStart && rowIndex <= span.rowEnd) {
          spans += `${span.colStart}-${span.colEnd},`;
        }
      }
    }
  }
  const set = snapshot.highlights.get(rowId);
  const highlights = set === undefined || set.size === 0 ? "" : [...set].sort().join(",");
  const open = extras?.openRowId === rowId ? "1" : "0";
  return `${selected}${SEP}${focused}${SEP}${spans}${SEP}${highlights}${SEP}${open}`;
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

export const rowStateFromKey = (key: string): RowState => {
  const [selected = "0", focused = "", spans = "", highlights = "", open = "0"] = key.split(SEP);
  return {
    selected: selected === "1",
    focusedColumnId: focused === "" ? undefined : focused,
    open: open === "1",
    highlights: highlights === "" ? [] : highlights.split(","),
    rangeSpans: parseSpans(spans),
    editing: false,
    band: "data",
  };
};

interface Entry<TSnapshot> {
  snapshot: TSnapshot | undefined;
  key: string;
  state: RowState;
  notifiedKey: string | undefined;
  readonly listeners: Set<() => void>;
}

/**
 * The row-state hub over any snapshot getter. The caller calls `publish()` once per snapshot
 * (from its single store subscription).
 */
export const createRowStateChannel = <TRow>(
  getSnapshot: () => GridSnapshot<TRow>,
  getExtras?: () => RowStateExtras,
): RowStateChannel => {
  type Snap = GridSnapshot<TRow>;
  const rows = new Map<string, Entry<Snap>>();
  const empty = rowStateFromKey("");
  const entryOf = (rowId: string): Entry<Snap> => {
    let entry = rows.get(rowId);
    if (entry === undefined) {
      entry = {
        snapshot: undefined,
        key: "",
        state: empty,
        notifiedKey: undefined,
        listeners: new Set(),
      };
      rows.set(rowId, entry);
    }
    return entry;
  };
  const sync = (rowId: string, entry: Entry<Snap>): void => {
    const snapshot = getSnapshot();
    if (entry.snapshot === snapshot && getExtras === undefined) return;
    entry.snapshot = snapshot;
    const key = rowStateKey(snapshot, rowId, getExtras?.());
    if (key !== entry.key) {
      entry.key = key;
      entry.state = rowStateFromKey(key);
    }
  };
  return {
    getRowState(rowId) {
      const entry = entryOf(rowId);
      sync(rowId, entry);
      return entry.state;
    },
    subscribeRowState(rowId, listener) {
      const entry = entryOf(rowId);
      sync(rowId, entry);
      entry.notifiedKey ??= entry.key;
      const wrapped = () => listener();
      entry.listeners.add(wrapped);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        entry.listeners.delete(wrapped);
        if (entry.listeners.size === 0 && rows.get(rowId) === entry) rows.delete(rowId);
      };
    },
    publish() {
      const pending: (() => void)[] = [];
      for (const [rowId, entry] of rows) {
        if (entry.listeners.size === 0) {
          // An unsubscribed lookup is kept only until the next snapshot.
          rows.delete(rowId);
          continue;
        }
        sync(rowId, entry);
        if (entry.key !== entry.notifiedKey) {
          entry.notifiedKey = entry.key;
          pending.push(...entry.listeners);
        }
      }
      for (const listener of pending) listener();
    },
    size: () => rows.size,
  };
};
