import {
  sanitizeFormula,
  type GridApi,
  type GridSnapshot,
  type RangeSelection,
} from "@hbfs-grid/core";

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
      rowIndex?: number;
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

export const getVisibleCopyColumns = <TRow>(snapshot: GridSnapshot<TRow>) => [
  ...snapshot.columnLayout.visibleStart,
  ...snapshot.columnLayout.visibleMain,
  ...snapshot.columnLayout.visibleEnd,
];

export const buildTsvForRange = <TRow>({
  api,
  snapshot,
  range,
}: BuildTsvForRangeInput<TRow>): CopyTsvResult => {
  const columns = getVisibleCopyColumns(snapshot);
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
  const columnStart = Math.min(anchorColumnIndex, focusColumnIndex);
  const columnEnd = Math.max(anchorColumnIndex, focusColumnIndex);
  const rowIds: string[] = [];
  let skippedRowCount = 0;
  for (let rowOffset = rowStart; rowOffset <= rowEnd; rowOffset += 1) {
    const rowId = snapshot.rowIdByIndex[rowOffset];
    if (rowId === undefined) {
      return {
        ok: false,
        reason: "unloaded-row",
        rowIndex: snapshot.rowsStartIndex + rowOffset,
      };
    }
    const renderRow = snapshot.rows[rowOffset];
    if (renderRow?.kind !== "data") {
      skippedRowCount += 1;
      continue;
    }
    rowIds.push(rowId);
  }

  const rows: string[] = [];

  for (const rowId of rowIds) {
    const fields: string[] = [];
    for (let columnIndex = columnStart; columnIndex <= columnEnd; columnIndex += 1) {
      const column = columns[columnIndex];
      if (column === undefined) {
        return { ok: false, reason: "missing-column", columnId: "" };
      }
      fields.push(
        column.copyable
          ? sanitizeTsvValue(sanitizeFormula(api.getFormattedCellValue(rowId, column.id)))
          : "",
      );
    }
    rows.push(fields.join("\t"));
  }

  const rowCount = rowIds.length;
  const columnCount = columnEnd - columnStart + 1;
  return {
    ok: true,
    tsv: rows.join("\r\n"),
    rowCount,
    columnCount,
    cellCount: rowCount * columnCount,
    ...(skippedRowCount > 0 ? { skippedRowCount } : {}),
  };
};
