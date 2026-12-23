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

/**
 * The cells of the rows in both versions that changed, and the whole row where a field without a
 * column did: `childCount`, or a flag that only the app reads.
 */
export const changedCells = <TRow>(
  previousById: ReadonlyMap<string, TRow>,
  nextRows: readonly TRow[],
  columns: readonly ColumnDef<TRow>[],
  getRowId: (row: TRow) => string,
): Patch<TRow>[] => {
  const patches: Patch<TRow>[] = [];
  const fieldColumns = columns.filter(isFieldBackedColumn);
  const shown = new Set<string>(fieldColumns.map(({ field }) => field));
  for (const next of nextRows) {
    const rowId = getRowId(next);
    const previous = previousById.get(rowId);
    if (previous === undefined || previous === next) continue;
    for (const column of fieldColumns) {
      const previousValue = getColumnValue(column, previous);
      const value = getColumnValue(column, next);
      if (!cellEqual(previousValue, value)) {
        patches.push({ kind: "cell-update", rowId, field: column.field, value, previousValue });
      }
    }
    const [before, after] = [previous, next] as Record<string, unknown>[];
    for (const field in { ...before, ...after }) {
      if (shown.has(field) || cellEqual(before![field], after![field])) continue;
      patches.push({ kind: "row-update", rowId, row: next, previousRow: previous });
      break;
    }
  }
  return patches;
};
