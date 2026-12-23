import { sanitizeFormula, type GridApi, type GridSnapshot, type RangeSelection } from "@bmesh/core";
import { visibleColumnsOf } from "../columns/column-facts";

export type CopyTsvResult =
  | {
      ok: true;
      tsv: string;
      cellCount: number;
      rowCount: number;
      columnCount: number;
      skippedRowCount?: number;
    }
  | {
      ok: false;
      reason: "unloaded-row";
    }
  | {
      ok: false;
      reason: "missing-column";
      columnId: string;
    };

export interface BuildTsvForRangeInput<TRow> {
  api: GridApi<TRow>;
  snapshot: GridSnapshot<TRow>;
  range: RangeSelection;
}

const sanitizeTsvValue = (value: string): string => value.replace(/\t|\r\n|\r|\n/g, " ");

export const buildTsvForRange = <TRow>({
  api,
  snapshot,
  range,
}: BuildTsvForRangeInput<TRow>): CopyTsvResult => {
  const columns = visibleColumnsOf(snapshot.columnLayout);
  const anchorColumnIndex = columns.findIndex((column) => column.id === range.anchor.columnId);
  const focusColumnIndex = columns.findIndex((column) => column.id === range.focus.columnId);
  if (anchorColumnIndex === -1 || focusColumnIndex === -1) {
    return {
      ok: false,
      reason: "missing-column",
      columnId: anchorColumnIndex === -1 ? range.anchor.columnId : range.focus.columnId,
    };
  }

  const anchorRowOffset = snapshot.rowIdByIndex.indexOf(range.anchor.rowId);
  const focusRowOffset = snapshot.rowIdByIndex.indexOf(range.focus.rowId);
  if (anchorRowOffset === -1 || focusRowOffset === -1) {
    return { ok: false, reason: "unloaded-row" };
  }

  const rowStart = Math.min(anchorRowOffset, focusRowOffset);
  const rowEnd = Math.max(anchorRowOffset, focusRowOffset);
  const columnsInRange = columns.slice(
    Math.min(anchorColumnIndex, focusColumnIndex),
    Math.max(anchorColumnIndex, focusColumnIndex) + 1,
  );
  // Group, detail and loading rows have no cells to copy.
  const rowIds = snapshot.rowIdByIndex
    .slice(rowStart, rowEnd + 1)
    .filter((_, index) => snapshot.rows[rowStart + index]?.kind === "data");
  const skippedRowCount = rowEnd - rowStart + 1 - rowIds.length;
  const rowCount = rowIds.length;
  const columnCount = columnsInRange.length;
  return {
    ok: true,
    tsv: rowIds
      .map((rowId) =>
        columnsInRange
          .map((column) =>
            column.copyable
              ? sanitizeTsvValue(sanitizeFormula(api.getFormattedCellValue(rowId, column.id)))
              : "",
          )
          .join("\t"),
      )
      .join("\r\n"),
    rowCount,
    columnCount,
    cellCount: rowCount * columnCount,
    ...(skippedRowCount > 0 ? { skippedRowCount } : {}),
  };
};
