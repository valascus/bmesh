/**
 * Cell ranges and the persisted selection forms. Row selection itself is the scoped algebra in
 * `sel.ts` (master plan §7.1); cell ranges are a separate store (`GridSnapshot.cellRanges`).
 */
import type { FilterExpr } from "../adapter/query";
import type { SerializedSelection } from "./sel";

export interface CellRef {
  rowId: string;
  columnId: string;
}

export interface RangeSelection {
  anchor: CellRef;
  focus: CellRef;
}

export type FocusedCell = CellRef;

/** The selection of states saved before the scoped model. Read on restore, never written. */
export type LegacyGridStateSelection<TRow> =
  | {
      kind: "explicit";
      rowIds: readonly string[];
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      scope: { filter?: FilterExpr<TRow> };
      excludedRowIds: readonly string[];
    };

/** Every selection form a saved state may hold; `getState()` writes `SerializedSelection`. */
export type GridStateSelection<TRow> = SerializedSelection | LegacyGridStateSelection<TRow>;
