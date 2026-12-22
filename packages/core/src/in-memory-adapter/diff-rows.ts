import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { Patch } from "../live/patch";
import { structuralSteps } from "../live/structural-steps";

const comparableCellValue = (value: unknown): unknown => {
  if (value instanceof Date) {
    return value.getTime();
  }

  return value;
};

const cellEqual = (left: unknown, right: unknown): boolean =>
  Object.is(comparableCellValue(left), comparableCellValue(right));

/** The changed cells, then the deletes, moves and inserts as successive steps (see `Patch`). */
export const diffRows = <TRow>(
  previousRows: readonly TRow[],
  nextRows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
  getRowId: (row: TRow) => string,
): readonly Patch<TRow>[] => {
  const patches: Patch<TRow>[] = [];
  const previousById = new Map(previousRows.map((row) => [getRowId(row), row]));
  const fieldColumns = columns.filter(isFieldBackedColumn);
  for (const next of nextRows) {
    const rowId = getRowId(next);
    const previous = previousById.get(rowId);
    if (previous === undefined) continue;
    for (const column of fieldColumns) {
      const previousValue = getColumnValue(column, previous);
      const value = getColumnValue(column, next);
      if (!cellEqual(previousValue, value)) {
        patches.push({ kind: "cell-update", rowId, field: column.field, value, previousValue });
      }
    }
  }
  const steps = structuralSteps(
    previousRows.map(getRowId),
    (rowId) => previousById.get(rowId)!,
    nextRows,
    getRowId,
  );
  return patches.concat(steps);
};
