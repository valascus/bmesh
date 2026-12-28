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
import type { ColumnLayoutState, GridApi, GridSnapshot } from "@bmesh/core";
import { measureText } from "@bmesh/core/internal";
import { columnTypeOf, visibleColumnsOf } from "./column-facts";

/** Horizontal cell padding that the autosize adds to the measured text (px). */
const CELL_PADDING = 16;
const SAFETY = 2;

export type MeasureText = (text: string) => number;

interface FloorState {
  readonly floors: Map<string, number>;
  /** Row objects already measured, per amount column. */
  readonly seen: WeakMap<object, Set<string>>;
  measure: MeasureText;
  /** What was looked at last, and the layout that came of it. */
  rows?: unknown;
  layout?: object;
  result?: unknown;
}

const states = new WeakMap<object, FloorState>();

const stateOf = (api: object): FloorState => {
  let state = states.get(api);
  if (state === undefined) {
    states.set(api, (state = { floors: new Map(), seen: new WeakMap(), measure: measureText }));
  }
  return state;
};

/** Replaces the text measurer (tests; apps with a custom font). Clears nothing already observed. */
export const setMoneyFloorMeasure = (api: object, measure: MeasureText | undefined): void => {
  stateOf(api).measure = measure ?? measureText;
};

/** The observed floor of a column (px), if any. */
export const getMoneyFloor = (api: object, columnId: string): number | undefined =>
  stateOf(api).floors.get(columnId);

/**
 * The column layout the shell renders: the snapshot's layout with amount columns raised to their
 * money floor, never lowered. Observes the snapshot's loaded rows first, so a block that brings a wider
 * value grows the width in the same pass. Same object while no floor binds.
 */
export const effectiveLayout = <TRow>(
  api: GridApi<TRow>,
  { rows, columnLayout: layout }: GridSnapshot<TRow>,
): ColumnLayoutState<TRow> => {
  const state = stateOf(api);
  const { floors, seen } = state;
  if (state.rows !== rows || state.layout !== layout) {
    const columns = visibleColumnsOf(layout);
    for (const column of columns) {
      // The amount column type (R-PRO-01).
      if (columnTypeOf(column) !== "currency") continue;
      const { id } = column;
      for (const row of rows) {
        if (row.kind !== "data") continue;
        let done = seen.get(row.row as object);
        if (done === undefined) seen.set(row.row as object, (done = new Set()));
        if (done.has(id)) continue;
        // It may throw: a formatter of the app. Then this row is measured the next time.
        const text = api.getFormattedCellValue(row.rowId, id);
        done.add(id);
        const width = Math.ceil(state.measure(text)) + CELL_PADDING + SAFETY;
        if (text !== "" && width > (floors.get(id) ?? 0)) {
          floors.set(id, width);
          delete state.layout; // the result is out of date
        }
      }
    }
    if (state.layout !== layout) {
      let { widths } = layout;
      for (const [id, floor] of floors) {
        if (floor > widths[id]!) widths = { ...widths, [id]: floor };
      }
      const totalWidth = columns.reduce((sum, { id }) => sum + (widths[id] ?? 0), 0);
      state.result = widths === layout.widths ? layout : { ...layout, widths, totalWidth };
    }
    state.rows = rows;
    state.layout = layout;
  }
  return state.result as ColumnLayoutState<TRow>;
};
