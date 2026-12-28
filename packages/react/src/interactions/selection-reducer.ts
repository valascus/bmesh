import { selectRange, type CellRef, type GridApi, type RangeSelection } from "@bmesh/core";

/** A plain click: only this row is selected, and it anchors the next Shift-click. */
export const replaceRowSelection = <TRow>(api: GridApi<TRow>, rowId: string): void => {
  api.selectRows([rowId], { replace: true });
};

/** Ctrl/Cmd-click or Space: changes this row only, also under a select-all. */
export const toggleRowSelection = <TRow>(api: GridApi<TRow>, rowId: string): void => {
  if (api.isRowSelected(rowId)) api.deselectRows([rowId]);
  else api.selectRows([rowId]);
};

/**
 * Shift-click, Shift+Space and Shift+Enter: the rows from the anchor to `rowId`, as
 * `SelectionPolicy.rangeMode` says. True when some of them have to be read first (§8.4.4).
 */
export const extendRowSelection = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  limit?: number,
): boolean => {
  void selectRange(api, rowId, limit === undefined ? {} : { limit });
  return api.getSnapshot().rangeResolving === true;
};

/** Moves the focus end of the cell range. One rectangular range is supported. */
export const extendCellRange = (
  ranges: readonly RangeSelection[] | undefined,
  focus: CellRef,
  fallbackAnchor: CellRef = focus,
): readonly RangeSelection[] => [{ anchor: ranges?.[0]?.anchor ?? fallbackAnchor, focus }];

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
