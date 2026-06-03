import type { CellRef, RangeSelection, Selection } from "@hbfs-grid/core";

export type ExplicitSelection<TRow> = Extract<Selection<TRow>, { kind: "explicit" }>;

const toExplicitSelection = <TRow>(selection: Selection<TRow>): ExplicitSelection<TRow> => {
  if (selection.kind === "explicit") return selection;
  return { kind: "explicit", rowIds: new Set<string>() };
};

const explicitSelection = <TRow>(input: {
  rowIds: Iterable<string>;
  ranges?: readonly RangeSelection[] | undefined;
  rowAnchorId?: string | undefined;
}): ExplicitSelection<TRow> => {
  const next: ExplicitSelection<TRow> = {
    kind: "explicit",
    rowIds: new Set(input.rowIds),
  };
  if (input.ranges !== undefined && input.ranges.length > 0) {
    next.ranges = input.ranges;
  }
  if (input.rowAnchorId !== undefined) {
    next.rowAnchorId = input.rowAnchorId;
  }
  return next;
};

export const replaceRowSelection = <TRow>(
  selection: Selection<TRow>,
  rowId: string,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  return explicitSelection({
    rowIds: [rowId],
    ranges: explicit.ranges,
    rowAnchorId: rowId,
  });
};

export const toggleRowSelection = <TRow>(
  selection: Selection<TRow>,
  rowId: string,
): Selection<TRow> => {
  if (selection.kind === "all-matching") {
    const excludedRowIds = new Set(selection.excludedRowIds);
    if (excludedRowIds.has(rowId)) excludedRowIds.delete(rowId);
    else excludedRowIds.add(rowId);
    return { kind: "all-matching", scope: selection.scope, excludedRowIds };
  }
  const explicit = toExplicitSelection(selection);
  const rowIds = new Set(explicit.rowIds);
  if (rowIds.has(rowId)) {
    rowIds.delete(rowId);
  } else {
    rowIds.add(rowId);
  }
  return explicitSelection({
    rowIds,
    ranges: explicit.ranges,
    rowAnchorId: rowId,
  });
};

/**
 * Resolves the inclusive logical id range between two row ids. Backed by the grid's
 * range-aware lookup (`api.getRowRangeIds`), which spans the full cache rather than the visible
 * window so a Shift-click range survives the anchor scrolling out of the mounted pool. Returns
 * `undefined` when either endpoint is not resolvable, so the reducer can fall back to a single-row
 * replace.
 */
export type RowRangeResolver = (anchorId: string, focusId: string) => readonly string[] | undefined;

export const extendRowSelection = <TRow>(
  selection: Selection<TRow>,
  rowId: string,
  resolveRange: RowRangeResolver,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  const anchorId = explicit.rowAnchorId ?? rowId;
  // Resolve the full logical range from the cache (anchor need not be mounted). The anchor is
  // preserved across the extension so subsequent Shift-clicks keep pivoting on it.
  const rangeIds = resolveRange(anchorId, rowId);

  if (rangeIds === undefined) {
    return replaceRowSelection(explicit, rowId);
  }

  return explicitSelection({
    rowIds: rangeIds,
    ranges: explicit.ranges,
    rowAnchorId: anchorId,
  });
};

export const startRangeSelection = <TRow>(
  selection: Selection<TRow>,
  anchor: CellRef,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  return explicitSelection({
    rowIds: explicit.rowIds,
    ranges: [{ anchor, focus: anchor }],
    rowAnchorId: explicit.rowAnchorId,
  });
};

export const extendRangeSelection = <TRow>(
  selection: Selection<TRow>,
  focus: CellRef,
  fallbackAnchor?: CellRef,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  const anchor = explicit.ranges?.[0]?.anchor ?? fallbackAnchor ?? focus;
  // Phase 4B supports one rectangular range. Multi-range selection is deferred.
  return explicitSelection({
    rowIds: explicit.rowIds,
    ranges: [{ anchor, focus }],
    rowAnchorId: explicit.rowAnchorId,
  });
};

export const dragRangeSelection = <TRow>(
  selection: Selection<TRow>,
  anchor: CellRef,
  focus: CellRef,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  return explicitSelection({
    rowIds: explicit.rowIds,
    ranges: [{ anchor, focus }],
    rowAnchorId: explicit.rowAnchorId,
  });
};

export const clearRangeSelection = <TRow>(selection: Selection<TRow>): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  return explicitSelection({
    rowIds: explicit.rowIds,
    rowAnchorId: explicit.rowAnchorId,
  });
};

export const clearSelectionWithEscape = <TRow>(
  selection: Selection<TRow>,
): ExplicitSelection<TRow> => {
  const explicit = toExplicitSelection(selection);
  if (explicit.ranges !== undefined && explicit.ranges.length > 0) {
    return clearRangeSelection(explicit);
  }
  return explicitSelection({ rowIds: [] });
};

export const isCellInRangeSelection = (
  range: RangeSelection,
  cell: CellRef,
  rowIds: readonly string[],
  columnIds: readonly string[],
): boolean => createRangeMembershipPredicate(range, rowIds, columnIds)(cell);

export type RangeMembershipPredicate = (cell: CellRef) => boolean;

export const createRangeMembershipPredicate = (
  range: RangeSelection,
  rowIds: readonly string[],
  columnIds: readonly string[],
): RangeMembershipPredicate => {
  const anchorRowIndex = rowIds.indexOf(range.anchor.rowId);
  const focusRowIndex = rowIds.indexOf(range.focus.rowId);
  const anchorColumnIndex = columnIds.indexOf(range.anchor.columnId);
  const focusColumnIndex = columnIds.indexOf(range.focus.columnId);
  if (
    anchorRowIndex === -1 ||
    focusRowIndex === -1 ||
    anchorColumnIndex === -1 ||
    focusColumnIndex === -1
  ) {
    return () => false;
  }

  const rowIndexById = new Map(rowIds.map((rowId, index) => [rowId, index]));
  const columnIndexById = new Map(columnIds.map((columnId, index) => [columnId, index]));
  const rowStart = Math.min(anchorRowIndex, focusRowIndex);
  const rowEnd = Math.max(anchorRowIndex, focusRowIndex);
  const columnStart = Math.min(anchorColumnIndex, focusColumnIndex);
  const columnEnd = Math.max(anchorColumnIndex, focusColumnIndex);

  return (cell) => {
    const rowIndex = rowIndexById.get(cell.rowId);
    const columnIndex = columnIndexById.get(cell.columnId);
    return (
      rowIndex !== undefined &&
      columnIndex !== undefined &&
      rowIndex >= rowStart &&
      rowIndex <= rowEnd &&
      columnIndex >= columnStart &&
      columnIndex <= columnEnd
    );
  };
};
