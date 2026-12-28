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
 * column did: `childCount`, or a flag that only the app reads. Last, the value of a field that
 * did not change, where another one did that its `filterValue` reads: the row has another group.
 */
export const changedCells = <TRow>(
  previousById: ReadonlyMap<string, TRow>,
  nextById: ReadonlyMap<string, TRow>,
  columns: readonly ColumnDef<TRow>[],
  groupKeyOf: (field: string, row: TRow) => string,
): Patch<TRow>[] => {
  const patches: Patch<TRow>[] = [];
  const fieldColumns = columns.filter(isFieldBackedColumn);
  const shown = new Set<string>(fieldColumns.map(({ field }) => field));
  // `forEach`, as in `structuralSteps`: no array for each entry.
  nextById.forEach((next, rowId) => {
    const previous = previousById.get(rowId);
    if (previous === undefined || previous === next) return;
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
    for (const { field, filterValue } of fieldColumns) {
      const value = after![field];
      if (!filterValue || !cellEqual(before![field], value)) continue;
      if (groupKeyOf(field, previous) === groupKeyOf(field, next)) continue;
      patches.push({ kind: "cell-update", rowId, field, value, previousValue: value });
    }
  });
  return patches;
};
