import type { CellRef, GridSnapshot } from "@bmesh/core";

export type NavigationKey =
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowLeft"
  | "ArrowRight"
  | "Home"
  | "End"
  | "PageUp"
  | "PageDown";

export interface CellNavigationInput {
  key: NavigationKey;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export const getVisibleColumnIds = <TRow>(snapshot: GridSnapshot<TRow>): string[] => [
  ...snapshot.columnLayout.visibleStart.map((column) => column.id),
  ...snapshot.columnLayout.visibleMain.map((column) => column.id),
  ...snapshot.columnLayout.visibleEnd.map((column) => column.id),
];

const getNavigableRowIds = <TRow>(snapshot: GridSnapshot<TRow>): readonly string[] => {
  if (snapshot.rows.length === 0) return snapshot.rowIdByIndex;
  return snapshot.rows
    .filter((row) => row.kind !== "detail" && row.kind !== "placeholder")
    .map((row) => row.rowId);
};

export const getVisibleRowCount = <TRow>(snapshot: GridSnapshot<TRow>): number => {
  const { containerHeight, rowHeight } = snapshot.viewport;
  if (containerHeight <= 0 || rowHeight <= 0) return 1;
  return Math.max(1, Math.floor(containerHeight / rowHeight));
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const getVisibleCellNavigationTarget = <TRow>(
  snapshot: GridSnapshot<TRow>,
  current: CellRef,
  input: CellNavigationInput,
): CellRef | undefined => {
  const rowIds = getNavigableRowIds(snapshot);
  const columnIds = getVisibleColumnIds(snapshot);
  if (rowIds.length === 0 || columnIds.length === 0) return undefined;

  const rowIndex = rowIds.indexOf(current.rowId);
  const columnIndex = columnIds.indexOf(current.columnId);
  if (rowIndex === -1 || columnIndex === -1) return undefined;

  let nextRowIndex = rowIndex;
  let nextColumnIndex = columnIndex;
  const lastRowIndex = rowIds.length - 1;
  const lastColumnIndex = columnIds.length - 1;
  const toGridEdge = input.ctrlKey === true || input.metaKey === true;

  switch (input.key) {
    case "ArrowUp":
      nextRowIndex = clamp(rowIndex - 1, 0, lastRowIndex);
      break;
    case "ArrowDown":
      nextRowIndex = clamp(rowIndex + 1, 0, lastRowIndex);
      break;
    case "ArrowLeft":
      nextColumnIndex = clamp(columnIndex - 1, 0, lastColumnIndex);
      break;
    case "ArrowRight":
      nextColumnIndex = clamp(columnIndex + 1, 0, lastColumnIndex);
      break;
    case "Home":
      nextRowIndex = toGridEdge ? 0 : rowIndex;
      nextColumnIndex = 0;
      break;
    case "End":
      nextRowIndex = toGridEdge ? lastRowIndex : rowIndex;
      nextColumnIndex = lastColumnIndex;
      break;
    case "PageUp":
      nextRowIndex = clamp(rowIndex - getVisibleRowCount(snapshot), 0, lastRowIndex);
      break;
    case "PageDown":
      nextRowIndex = clamp(rowIndex + getVisibleRowCount(snapshot), 0, lastRowIndex);
      break;
  }

  const rowId = rowIds[nextRowIndex];
  const columnId = columnIds[nextColumnIndex];
  if (rowId === undefined || columnId === undefined) return undefined;
  return { rowId, columnId };
};
