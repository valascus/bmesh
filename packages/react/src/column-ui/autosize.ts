import { clampColumnWidth, type ColumnWidthApi } from "./resize";

export interface AutosizeColumnInput<TMeasureTarget> {
  api: ColumnWidthApi;
  columnId: string;
  header: TMeasureTarget;
  visibleRows: readonly TMeasureTarget[];
  measure(target: TMeasureTarget): number;
  now?: () => number;
  maxRows?: number;
  maxDurationMs?: number;
}

export const autosizeColumn = <TMeasureTarget>(
  input: AutosizeColumnInput<TMeasureTarget>,
): number => {
  const now = input.now ?? Date.now;
  const maxRows = input.maxRows ?? 50;
  const maxDurationMs = input.maxDurationMs ?? 200;
  const startedAt = now();
  let width = input.measure(input.header);
  let measuredRows = 0;

  for (const row of input.visibleRows) {
    if (measuredRows >= maxRows) break;
    if (now() - startedAt >= maxDurationMs) break;

    width = Math.max(width, input.measure(row));
    measuredRows += 1;
  }

  const clampedWidth = clampColumnWidth(width);
  input.api.setColumnWidth(input.columnId, clampedWidth);
  return clampedWidth;
};
