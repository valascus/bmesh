import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { Patch } from "../live/patch";

const comparableCellValue = (value: unknown): unknown => {
  if (value instanceof Date) {
    return value.getTime();
  }

  return value;
};

const cellEqual = (left: unknown, right: unknown): boolean =>
  Object.is(comparableCellValue(left), comparableCellValue(right));

export const diffRows = <TRow>(
  previousRows: readonly TRow[],
  nextRows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
  getRowId: (row: TRow) => string,
): readonly Patch<TRow>[] => {
  const patches: Patch<TRow>[] = [];
  const previousById = new Map(previousRows.map((row, index) => [getRowId(row), { row, index }]));
  const nextById = new Map(nextRows.map((row, index) => [getRowId(row), { row, index }]));
  const fieldColumns = columns.filter(isFieldBackedColumn);

  for (const [rowId, previous] of previousById) {
    if (!nextById.has(rowId)) {
      patches.push({ kind: "row-delete", rowId, row: previous.row, index: previous.index });
    }
  }

  for (const [rowId, next] of nextById) {
    const previous = previousById.get(rowId);
    if (!previous) {
      patches.push({ kind: "row-insert", rowId, row: next.row, index: next.index });
      continue;
    }

    const cellPatches: Patch<TRow>[] = [];
    for (const column of fieldColumns) {
      const previousValue = getColumnValue(column, previous.row);
      const value = getColumnValue(column, next.row);
      if (!cellEqual(previousValue, value)) {
        cellPatches.push({
          kind: "cell-update",
          rowId,
          field: column.field,
          value,
          previousValue,
        });
      }
    }
    patches.push(...cellPatches);

    if (previous.index !== next.index) {
      patches.push({ kind: "row-move", rowId, fromIndex: previous.index, toIndex: next.index });
    }
  }

  return patches;
};
