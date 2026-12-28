/**
 * Cell ranges. Row selection itself is the scoped algebra in `sel.ts` (master plan §7.1); cell
 * ranges are a separate store (`GridSnapshot.cellRanges`).
 */
export interface CellRef {
  rowId: string;
  columnId: string;
}

export interface RangeSelection {
  anchor: CellRef;
  focus: CellRef;
}

export type FocusedCell = CellRef;
