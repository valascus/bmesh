/**
 * Money width floor (master plan R-PRO-02, E-158, T-CP-16). An amount column is never truncated:
 * its minimum width is the autosize of its widest LOADED value. The floor is enforced wherever a
 * width reaches the layout: a resize, `applyViewState`, a view token, a link, or a block that
 * brings a wider value. The RENDERED width grows for the session; `ViewState.widths` (core state)
 * is untouched and nothing emits `columnsChange`.
 *
 * Mechanism: core's `columnLayout.widths` is what the view state says. `effectiveLayout(api,
 * snapshot)` observes the loaded rows (each row object once per amount column), keeps a monotone
 * per-column floor per api, and returns the layout with `widths`/`totalWidth` raised to the floor
 * (the same layout object while no floor binds, so identity-based memoisation keeps working).
 * Floors only grow for the session.
 */
import type { ColumnLayoutState, GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";

/** Horizontal cell padding that the autosize adds to the measured text (px). */
const CELL_PADDING = 16;
const SAFETY = 2;
/** Fallback average glyph width when no canvas is available (px at 13px tabular figures). */
const FALLBACK_GLYPH = 7.5;

export type MeasureText = (text: string) => number;

interface MeasureContext {
  font: string;
  measureText(t: string): { width: number };
}
let canvasContext: MeasureContext | null | undefined;
const defaultMeasure: MeasureText = (text) => {
  if (canvasContext === undefined) {
    try {
      const context =
        typeof document === "undefined"
          ? null
          : (document.createElement("canvas").getContext("2d") as MeasureContext | null);
      canvasContext = context ?? null;
      if (canvasContext !== null) canvasContext.font = "13px system-ui, sans-serif";
    } catch {
      canvasContext = null;
    }
  }
  const measured = canvasContext?.measureText(text).width;
  return measured !== undefined && measured > 0 ? measured : text.length * FALLBACK_GLYPH;
};

/**
 * The rendered width of a column: the view width, raised to the observed floor (never lowered).
 * `observedFloor` is `undefined` for a column without one (not an amount column, or nothing loaded).
 */
export const effectiveWidth = (
  columnId: string,
  viewWidth: number,
  observedFloor: number | undefined,
): number => {
  void columnId;
  return observedFloor !== undefined && observedFloor > viewWidth ? observedFloor : viewWidth;
};

/** The amount column type (a `currency` column, R-PRO-01). */
const isAmountColumn = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  (column.kind === "schema" ? column.column.type : column.overlay.type) === "currency";

interface FloorState {
  readonly floors: Map<string, number>;
  /** Row objects already measured, per amount column. */
  readonly seen: WeakMap<object, Set<string>>;
  version: number;
  measure: MeasureText;
  lastRows: unknown;
  lastLayout: object | undefined;
  /** Memo of the floored layout: `[source layout, floor version, result]`. */
  memo: { source: object; version: number; result: unknown } | undefined;
}

const states = new WeakMap<object, FloorState>();

const stateOf = (api: object): FloorState => {
  let state = states.get(api);
  if (state === undefined) {
    state = {
      floors: new Map(),
      seen: new WeakMap(),
      version: 0,
      measure: defaultMeasure,
      lastRows: undefined,
      lastLayout: undefined,
      memo: undefined,
    };
    states.set(api, state);
  }
  return state;
};

/** Replaces the text measurer (tests; apps with a custom font). Clears nothing already observed. */
export const setMoneyFloorMeasure = (api: object, measure: MeasureText | undefined): void => {
  stateOf(api).measure = measure ?? defaultMeasure;
};

/** The observed floor of a column (px), if any. */
export const getMoneyFloor = (api: object, columnId: string): number | undefined =>
  stateOf(api).floors.get(columnId);

const observe = <TRow>(api: GridApi<TRow>, snapshot: GridSnapshot<TRow>): FloorState => {
  const state = stateOf(api);
  const layout = snapshot.columnLayout;
  if (state.lastRows === snapshot.rows && state.lastLayout === layout) return state;
  state.lastRows = snapshot.rows;
  state.lastLayout = layout;
  const amountIds: string[] = [];
  for (const column of [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd]) {
    if (isAmountColumn(column)) amountIds.push(column.id);
  }
  if (amountIds.length === 0) return state;
  for (const row of snapshot.rows) {
    if (row.kind !== "data") continue;
    const key = row.row as object;
    let done = state.seen.get(key);
    if (done === undefined) {
      done = new Set();
      state.seen.set(key, done);
    }
    for (const columnId of amountIds) {
      if (done.has(columnId)) continue;
      done.add(columnId);
      const text = api.getFormattedCellValue(row.rowId, columnId);
      if (text === "") continue;
      const width = Math.ceil(state.measure(text)) + CELL_PADDING + SAFETY;
      if (width > (state.floors.get(columnId) ?? 0)) {
        state.floors.set(columnId, width);
        state.version += 1;
      }
    }
  }
  return state;
};

const applyFloors = <TRow>(
  layout: ColumnLayoutState<TRow>,
  state: FloorState,
): ColumnLayoutState<TRow> => {
  if (state.floors.size === 0) return layout;
  if (
    state.memo !== undefined &&
    state.memo.source === layout &&
    state.memo.version === state.version
  ) {
    return state.memo.result as ColumnLayoutState<TRow>;
  }
  let widths: Record<string, number> | undefined;
  for (const [columnId, floor] of state.floors) {
    const view = layout.widths[columnId];
    if (view === undefined) continue;
    const effective = effectiveWidth(columnId, view, floor);
    if (effective === view) continue;
    widths ??= { ...layout.widths };
    widths[columnId] = effective;
  }
  let result = layout;
  if (widths !== undefined) {
    let totalWidth = 0;
    for (const column of [...layout.visibleStart, ...layout.visibleMain, ...layout.visibleEnd]) {
      totalWidth += widths[column.id] ?? 0;
    }
    result = { ...layout, widths, totalWidth };
  }
  state.memo = { source: layout, version: state.version, result };
  return result;
};

/**
 * The column layout the shell renders: the snapshot's layout with amount columns raised to their
 * money floor. Observes the snapshot's loaded rows first, so a block that brings a wider value
 * grows the width in the same pass. Same object while no floor binds.
 */
export const effectiveLayout = <TRow>(
  api: GridApi<TRow>,
  snapshot: GridSnapshot<TRow>,
): ColumnLayoutState<TRow> => applyFloors(snapshot.columnLayout, observe(api, snapshot));
