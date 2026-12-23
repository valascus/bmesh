/**
 * The `rowState` channel (phase v2-02 §2, D-5): per-row interaction state (selected, focused
 * column, range spans, highlights, open, editing, band) derived from the published snapshot.
 *
 * `createRowStateChannel` keeps one entry per SUBSCRIBED row and, on each snapshot, recomputes the
 * state of those rows only and notifies the rows whose state changed — a selection, focus or range
 * change notifies exactly the affected mounted rows. `getRowState` is identity-stable while the
 * state of the row is unchanged.
 *
 * Today the React layer builds it over `GridApi.subscribe/getSnapshot` (react `snapshot-source`).
 * The composition root can later build it over the GridStore and expose
 * `api.subscribeRowState/getRowState` with one wiring line.
 */
import type { ColumnLayoutState } from "../grid/column-layout";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { deepValueEquals } from "../grid/state-codec";
import { isSelected, needsMaterialisation } from "../selection/sel";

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
  /**
   * Call once per published snapshot: notifies the subscribed rows whose state changed. `changed`:
   * the only rows that can have changed, when the caller knows them (a focus move: two).
   */
  publish(changed?: Iterable<string>): void;
  /** The row or the column of a corner of the cell range is not on display any more. */
  isRangeLost(): boolean;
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

/** What `read` makes of an object that is replaced, never changed: read once. */
const memo = <K extends object, V, O extends readonly unknown[]>(
  read: (key: K, ...rest: O) => V,
): ((key: K, ...rest: O) => V) => {
  const known = new WeakMap<K, { readonly value: V }>();
  return (key, ...rest) => {
    let entry = known.get(key);
    if (!entry) known.set(key, (entry = { value: read(key, ...rest) }));
    return entry.value;
  };
};

const visibleColumns =
  /* @__PURE__ */ memo((layout: ColumnLayoutState<never>): readonly string[] =>
    [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd].map(({ id }) => id),
  );

/** Visible column ids in pane order (start, main, end), memoised per layout object. */
export const visibleColumnIdsOf = <TRow>(layout: ColumnLayoutState<TRow>): readonly string[] =>
  visibleColumns(layout as unknown as ColumnLayoutState<never>);

type RowIndexOf = (rowId: string) => number | undefined;

const indexed = (ids: readonly string[]): ReadonlyMap<string, number> =>
  new Map(ids.map((id, index) => [id, index]));

/** Only for a snapshot with a cell range. */
const rangeModelOf = /* @__PURE__ */ memo(
  (snapshot: GridSnapshot<unknown>, indexOf: RowIndexOf | undefined): RangeModel => {
    const rowIndexById = indexed(snapshot.rowIdByIndex);
    const columnIndexById = indexed(visibleColumnIdsOf(snapshot.columnLayout));
    /** Counted from the first row of the window, also outside of it. NaN: on display nowhere. */
    const rowAt = (rowId: string): number =>
      rowIndexById.get(rowId) ?? (indexOf?.(rowId) ?? NaN) - snapshot.rowsStartIndex;
    const spans = snapshot.cellRanges!.flatMap(({ anchor, focus }): RangeSpan[] => {
      const rows = [rowAt(anchor.rowId), rowAt(focus.rowId)];
      const columns = [anchor, focus].map((cell) => columnIndexById.get(cell.columnId) ?? NaN);
      if ([...rows, ...columns].includes(NaN)) return [];
      return [
        {
          rowStart: Math.min(...rows),
          rowEnd: Math.max(...rows),
          colStart: Math.min(...columns),
          colEnd: Math.max(...columns),
        },
      ];
    });
    return { rowIndexById, spans };
  },
);

/** Inputs of a row's state that are not on `GridSnapshot`. */
export interface RowStateExtras {
  readonly openRowId?: string | undefined;
  /** `api.isRowSelected`: knows the group of a row, and the lines a select-all leaves out. */
  readonly isSelected?: ((rowId: string) => boolean) | undefined;
  /** Where a row is on display, also outside of the window: for a cell range that began there. */
  readonly rowIndexOf?: RowIndexOf | undefined;
}

const NONE: readonly never[] = [];

const rangesOf = (
  snapshot: GridSnapshot<unknown>,
  extras: RowStateExtras | undefined,
): RangeModel | undefined =>
  snapshot.cellRanges?.length ? rangeModelOf(snapshot, extras?.rowIndexOf) : undefined;

const rowStateOf = (
  snapshot: GridSnapshot<unknown>,
  rowId: string,
  extras?: RowStateExtras,
): RowState => {
  const { selection, focusedCell } = snapshot;
  const model = rangesOf(snapshot, extras);
  const rowIndex = model?.rowIndexById.get(rowId) ?? NaN;
  const highlights = snapshot.highlights.get(rowId);
  return {
    selected:
      extras?.isSelected && needsMaterialisation(selection)
        ? extras.isSelected(rowId)
        : isSelected(selection, rowId, null),
    focusedColumnId: focusedCell?.rowId === rowId ? focusedCell.columnId : undefined,
    open: extras?.openRowId === rowId,
    highlights: highlights?.size ? [...highlights].sort() : NONE,
    rangeSpans:
      model?.spans
        .filter((span) => rowIndex >= span.rowStart && rowIndex <= span.rowEnd)
        .map((span) => [span.colStart, span.colEnd] as const) ?? NONE,
    editing: false,
    band: "data",
  };
};

interface Entry {
  /** What `state` was read from: every cell of a row asks for it. */
  snapshot?: object;
  openRowId?: string | undefined;
  state?: RowState;
  notified?: RowState;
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
  const rows = new Map<string, Entry>();
  /** The entry of a row, up to date. */
  const sync = (rowId: string): Entry & { readonly state: RowState } => {
    let entry = rows.get(rowId);
    if (entry === undefined) {
      entry = { listeners: new Set() };
      rows.set(rowId, entry);
    }
    const snapshot = getSnapshot();
    const extras = getExtras?.();
    const openRowId = extras?.openRowId;
    if (entry.snapshot !== snapshot || entry.openRowId !== openRowId) {
      entry.snapshot = snapshot;
      entry.openRowId = openRowId;
      const next = rowStateOf(snapshot as GridSnapshot<unknown>, rowId, extras);
      if (!deepValueEquals(entry.state, next)) entry.state = next;
    }
    return entry as Entry & { readonly state: RowState };
  };
  return {
    getRowState: (rowId) => sync(rowId).state,
    subscribeRowState(rowId, listener) {
      const entry = sync(rowId);
      entry.notified ??= entry.state;
      const wrapped = () => listener();
      entry.listeners.add(wrapped);
      return () => {
        entry.listeners.delete(wrapped);
        if (entry.listeners.size === 0 && rows.get(rowId) === entry) rows.delete(rowId);
      };
    },
    publish(changed = rows.keys()) {
      const pending: (() => void)[] = [];
      for (const rowId of changed) {
        const listeners = rows.get(rowId)?.listeners;
        if (!listeners) continue;
        if (listeners.size === 0) {
          // An unsubscribed lookup is kept only until the next snapshot.
          rows.delete(rowId);
          continue;
        }
        const entry = sync(rowId);
        if (entry.state !== entry.notified) {
          entry.notified = entry.state;
          pending.push(...listeners);
        }
      }
      for (const listener of pending) listener();
    },
    isRangeLost: () =>
      rangesOf(getSnapshot() as GridSnapshot<unknown>, getExtras?.())?.spans.length === 0,
    size: () => rows.size,
  };
};
