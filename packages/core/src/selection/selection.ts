import type { TotalCountPrecision } from "../adapter/capabilities";
import type { FilterExpr } from "../adapter/query";

export interface AllMatchingScope<TRow> {
  filter?: FilterExpr<TRow>;
}

export interface CellRef {
  rowId: string;
  columnId: string;
}

export interface RangeSelection {
  anchor: CellRef;
  focus: CellRef;
}

export type Selection<TRow> =
  | {
      kind: "explicit";
      rowIds: ReadonlySet<string>;
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      scope: AllMatchingScope<TRow>;
      excludedRowIds: ReadonlySet<string>;
    };

export type FocusedCell = CellRef;

export type GridStateSelection<TRow> =
  | {
      kind: "explicit";
      rowIds: readonly string[];
      ranges?: readonly RangeSelection[];
      rowAnchorId?: string;
    }
  | {
      kind: "all-matching";
      scope: AllMatchingScope<TRow>;
      excludedRowIds: readonly string[];
    };

export const serializeSelection = <TRow>(selection: Selection<TRow>): GridStateSelection<TRow> => {
  if (selection.kind === "explicit") {
    const serialized: GridStateSelection<TRow> = {
      kind: "explicit",
      rowIds: [...selection.rowIds],
    };
    if (selection.ranges) {
      serialized.ranges = selection.ranges;
    }
    if (selection.rowAnchorId !== undefined) {
      serialized.rowAnchorId = selection.rowAnchorId;
    }
    return serialized;
  }

  return {
    kind: "all-matching",
    scope: selection.scope,
    excludedRowIds: [...selection.excludedRowIds],
  };
};

export const deserializeSelection = <TRow>(
  selection: GridStateSelection<TRow>,
): Selection<TRow> => {
  if (selection.kind === "explicit") {
    const deserialized: Selection<TRow> = {
      kind: "explicit",
      rowIds: new Set(selection.rowIds),
    };
    if (selection.ranges) {
      deserialized.ranges = selection.ranges;
    }
    if (selection.rowAnchorId !== undefined) {
      deserialized.rowAnchorId = selection.rowAnchorId;
    }
    return deserialized;
  }

  return {
    kind: "all-matching",
    scope: selection.scope,
    excludedRowIds: new Set(selection.excludedRowIds),
  };
};

export interface SelectedRowCount {
  count: number | undefined;
  precision: TotalCountPrecision;
}

/**
 * Pure membership test over **data-row ids only**. Synthetic group/detail/pinned ids must
 * be filtered out by the caller (using the render-row kind) before calling — this helper
 * never receives a row-kind parameter.
 */
export const isRowSelected = <TRow>(selection: Selection<TRow>, rowId: string): boolean => {
  if (selection.kind === "explicit") return selection.rowIds.has(rowId);
  return !selection.excludedRowIds.has(rowId);
};

/**
 * Precision-aware selected count. Explicit selections always return an exact size. All-matching
 * counts are `totalCount − excluded` for `exact`/`approximate`, mirroring the supplied precision,
 * and `undefined` for `none`.
 */
export const getSelectedRowCount = <TRow>(
  selection: Selection<TRow>,
  totalCount: number | undefined,
  precision: TotalCountPrecision,
): SelectedRowCount => {
  if (selection.kind === "explicit") {
    return { count: selection.rowIds.size, precision: "exact" };
  }
  if (precision === "none" || totalCount === undefined) {
    return { count: undefined, precision: "none" };
  }
  const count = Math.max(0, totalCount - selection.excludedRowIds.size);
  return { count, precision };
};
