/**
 * Legacy offset math for the projection (phase v2-01 §4 coupling rule): the uniform-rowHeight
 * entry walk with per-entry detail-height deltas. Stream (c) deletes this file when it wires in
 * the Virtualizer's Fenwick tree.
 */
import type { RowCacheEntry } from "../grid/row-cache";
import { getRenderRowId, type RenderRow, type RenderRowMetrics } from "../grid/render-row";

export interface EntryProjector<TRow> {
  rows(entry: RowCacheEntry<TRow>): RenderRow<TRow>[];
  metrics(entry: RowCacheEntry<TRow>): RenderRowMetrics;
}

export interface WindowWalk<TRow> {
  rows: RenderRow<TRow>[];
  rowIds: string[];
  /** Pixel top of the first projected row; `firstIndex * rowHeight` when no row was taken. */
  startOffset: number;
}

/**
 * Walks the cached entries in start-index order and takes the projected (detail-inclusive)
 * render rows in `[firstIndex, lastIndex]`. Each entry's projected start is shifted by the
 * render rows inserted before it; its pixel top by the extra detail height before it.
 */
export const walkWindow = <TRow>(
  entries: readonly RowCacheEntry<TRow>[],
  window: { firstIndex: number; lastIndex: number },
  rowHeight: number,
  project: EntryProjector<TRow>,
): WindowWalk<TRow> => {
  const rows: RenderRow<TRow>[] = [];
  const rowIds: string[] = [];
  let cursor = window.firstIndex;
  let projectedIndexDelta = 0;
  let projectedHeightDelta = 0;
  let startOffset = window.firstIndex * rowHeight;
  for (const entry of entries) {
    if (entry.state !== "success") continue;
    const entryRenderRows = project.rows(entry);
    if (entryRenderRows.length === 0) continue;
    const projectedStart = entry.startIndex + projectedIndexDelta;
    const entryTop = entry.startIndex * rowHeight + projectedHeightDelta;
    const entryMetrics = project.metrics(entry);
    const entryEnd = projectedStart + entryRenderRows.length - 1;
    projectedIndexDelta += entryRenderRows.length - entry.length;
    projectedHeightDelta += entryMetrics.totalHeight - entry.length * rowHeight;
    if (entryEnd < cursor) continue;
    if (projectedStart > cursor) break;
    const offset = cursor - projectedStart;
    const take = Math.min(entryEnd, window.lastIndex) - cursor + 1;
    if (take <= 0) continue;
    if (rows.length === 0) {
      startOffset = entryTop + (entryMetrics.offsets[offset] ?? 0);
    }
    const visibleRows = entryRenderRows.slice(offset, offset + take);
    rows.push(...visibleRows);
    rowIds.push(...visibleRows.map(getRenderRowId));
    cursor += take;
    if (cursor > window.lastIndex) break;
  }
  return { rows, rowIds, startOffset };
};

/**
 * The PROJECTED (detail-inclusive) absolute index and pixel top of a cached row, mirroring
 * `walkWindow`'s entry walk; undefined when no cached entry projects the row.
 */
export const findProjected = <TRow>(
  entries: readonly RowCacheEntry<TRow>[],
  rowId: string,
  rowHeight: number,
  project: EntryProjector<TRow>,
): { index: number; top: number } | undefined => {
  let projectedIndexDelta = 0;
  let projectedHeightDelta = 0;
  for (const entry of entries) {
    if (entry.state !== "success") continue;
    const entryRenderRows = project.rows(entry);
    if (entryRenderRows.length === 0) continue;
    const projectedStart = entry.startIndex + projectedIndexDelta;
    const entryTop = entry.startIndex * rowHeight + projectedHeightDelta;
    const entryMetrics = project.metrics(entry);
    const local = entryRenderRows.findIndex((row) => getRenderRowId(row) === rowId);
    if (local !== -1) {
      return { index: projectedStart + local, top: entryTop + (entryMetrics.offsets[local] ?? 0) };
    }
    projectedIndexDelta += entryRenderRows.length - entry.length;
    projectedHeightDelta += entryMetrics.totalHeight - entry.length * rowHeight;
  }
  return undefined;
};

/** Extra height of the loaded entries over `rowHeight` per row (only detail rows differ). */
export const loadedDetailHeightDelta = <TRow>(
  forEach: (cb: (entry: RowCacheEntry<TRow>) => void) => void,
  rowHeight: number,
  project: EntryProjector<TRow>,
): number => {
  let total = 0;
  forEach((entry) => {
    if (entry.state !== "success") return;
    const metrics = project.metrics(entry);
    total += metrics.totalHeight - metrics.heights.length * rowHeight;
  });
  return total;
};
