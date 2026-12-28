import {
  cellText,
  type OutputType,
  type GridApi,
  type GridSnapshot,
  type RangeSelection,
} from "@bmesh/core";
import { withSheetMinus } from "@bmesh/core/internal";
import { columnTypeOf, visibleColumnsOf } from "../columns/column-facts";

export type CopyTsvResult =
  | {
      ok: true;
      tsv: string;
      cellCount: number;
      skippedRowCount: number;
    }
  /** A corner of the range is not loaded, or its column is not shown. */
  | { ok: false };

export interface BuildTsvForRangeInput<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  range: RangeSelection;
}

export const buildTsvForRange = <TRow>({
  api,
  snapshot,
  range,
}: BuildTsvForRangeInput<TRow>): CopyTsvResult => {
  const columns = visibleColumnsOf(snapshot.columnLayout);
  const columnIds = columns.map(({ id }) => id);
  /** Both ends, the lower one first; -1 for one that is not there. */
  const ends = (ids: readonly string[], key: "rowId" | "columnId") =>
    [range.anchor, range.focus].map((corner) => ids.indexOf(corner[key])).sort((a, b) => a - b);
  const [columnStart = -1, columnEnd = -1] = ends(columnIds, "columnId");
  const [rowStart = -1, rowEnd = -1] = ends(snapshot.rowIdByIndex, "rowId");
  if (columnStart < 0 || rowStart < 0) return { ok: false };

  // Checkboxes are no cells to copy.
  const columnsInRange = columns
    .slice(columnStart, columnEnd + 1)
    .filter((column) => columnTypeOf(column) !== "selection");
  // Group, detail and loading rows have no cells to copy.
  const rowIds = snapshot.rowIdByIndex
    .slice(rowStart, rowEnd + 1)
    .filter((_, index) => snapshot.rows[rowStart + index]?.kind === "data");
  return {
    ok: true,
    tsv: rowIds
      .map((rowId) =>
        columnsInRange
          .map((column) =>
            column.copyable
              ? cellText(
                  withSheetMinus(api.getFormattedCellValue(rowId, column.id), columnTypeOf(column)),
                  columnTypeOf(column) as OutputType,
                ).replace(/\t|\r?\n|\r/g, " ")
              : "",
          )
          .join("\t"),
      )
      .join("\r\n"),
    cellCount: rowIds.length * columnsInRange.length,
    skippedRowCount: rowEnd - rowStart + 1 - rowIds.length,
  };
};
