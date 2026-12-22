/**
 * Row edits on the cached blocks of a flat view (P3 review, findings 8, 9 and 13).
 *
 * A live insert, delete or move is applied to the loaded rows in place: the block that holds the
 * index grows or shrinks and the blocks after it shift, so the window stays contiguous. Their server
 * offsets moved, so they are stale and are fetched again; before a block lands, `makeRoom` hands the
 * rows that fall outside it to the neighbouring block, so no row disappears or shows twice while the
 * other blocks are still on their way.
 */
import type { StructuralPatch } from "../grid/internal/seams";
import type { Block, BlockCacheCore } from "./block-cache";

type Cache<TRow> = Pick<BlockCacheCore<TRow>, "blocks" | "setRows" | "locate">;

const loadedBlocks = <TRow>(cache: Cache<TRow>, viewKey: string): readonly Block<TRow>[] =>
  cache.blocks(viewKey, "root").filter((block) => block.rows.length > 0);

const spliced = <T>(items: readonly T[], at: number, remove: number, ...add: T[]): T[] => {
  const out = items.slice();
  out.splice(at, remove, ...add);
  return out;
};

const endOf = <TRow>({ start, rows }: Block<TRow>): number => start + rows.length;

export interface PatchEdit {
  /** Change of the total row count. */
  readonly total: -1 | 0 | 1;
  /** The block that held the patched row or index, when it was loaded. */
  readonly block: number | undefined;
  /** That block is up to date, so the count did not include the change yet. */
  readonly sure?: boolean;
  /** Where the patched row was, when that is not where the patch says. */
  readonly at?: number;
}

/**
 * Applies a structural patch to the loaded rows. Rows are found by id, so a patch the blocks
 * already reflect (a response that landed first, a move an insert already caused) changes nothing.
 */
export const applyPatchInPlace = <TRow>(
  cache: Cache<TRow>,
  viewKey: string,
  patch: StructuralPatch<TRow>,
): PatchEdit => {
  const found = cache
    .locate(patch.rowId)
    .filter(({ block }) => block.key.queryKey === viewKey)
    .at(-1);
  const position = found && found.block.start + found.index;
  const containing = (index: number): Block<TRow> | undefined =>
    loadedBlocks(cache, viewKey).find((b) => index >= b.start && index < endOf(b));
  const shift = (from: number, by: 1 | -1, except?: Block<TRow>): void => {
    for (const b of loadedBlocks(cache, viewKey)) {
      if (b.key !== except?.key && b.start >= from) cache.setRows(b.key, b.start + by, b.rows);
    }
  };
  const removeAt = (block: Block<TRow>, local: number): void => {
    const { start } = block;
    cache.setRows(block.key, start, spliced(block.rows, local, 1));
    shift(start + local + 1, -1, block);
  };
  const insertAt = (index: number, row: TRow): Block<TRow> | undefined => {
    // The block that holds the index, else the one that ends right before it (an append).
    const target =
      containing(index) ?? loadedBlocks(cache, viewKey).find((b) => endOf(b) === index);
    shift(index, 1, target);
    if (!target) return undefined;
    cache.setRows(target.key, target.start, spliced(target.rows, index - target.start, 0, row));
    return target;
  };

  if (patch.kind === "row-insert") {
    if (found) return { total: 0, block: found.block.key.blockIndex };
    const block = insertAt(patch.index, patch.row);
    return { total: 1, block: block?.key.blockIndex, sure: block?.state === "ready" };
  }
  if (patch.kind === "row-delete") {
    if (found) {
      removeAt(found.block, found.index);
      const { key, state } = found.block;
      return { total: -1, block: key.blockIndex, sure: state === "ready", at: position! };
    }
    // The index is loaded and the row is not there: the blocks already reflect the delete.
    const at = containing(patch.index);
    if (at) return { total: 0, block: at.key.blockIndex };
    shift(patch.index + 1, -1);
    return { total: -1, block: undefined };
  }
  if (!found) return { total: 0, block: containing(patch.toIndex)?.key.blockIndex };
  const { blockIndex } = found.block.key;
  if (position !== patch.toIndex) {
    const row = found.block.rows[found.index]!;
    removeAt(found.block, found.index);
    insertAt(patch.toIndex, row);
  }
  return { total: 0, block: blockIndex, at: position! };
};

/** The rows (absolute indices, inclusive) whose position a structural patch may change. */
export const patchedRange = <TRow>(
  patch: StructuralPatch<TRow>,
): { readonly from: number; readonly to: number } =>
  patch.kind === "row-move"
    ? {
        from: Math.min(patch.fromIndex, patch.toIndex),
        to: Math.max(patch.fromIndex, patch.toIndex),
      }
    : { from: patch.index, to: Infinity };

/**
 * Clears `[start, end)` for the block `own`, about to land with the row ids `landing`. Other blocks
 * give up the rows they have there. Rows `own` held outside the range (it had grown or shifted)
 * move to the block they touch. A row that is landing is dropped from the edge of a neighbour that
 * is not up to date: the same row never shows twice.
 */
export const makeRoom = <TRow>(
  cache: Cache<TRow>,
  viewKey: string,
  own: Block<TRow>,
  start: number,
  end: number,
  landing: ReadonlySet<string>,
): void => {
  const { rows: ownRows, ids: ownIds, start: ownStart } = own;
  const ownEnd = endOf(own);
  cache.setRows(own.key, start, []);
  for (const block of loadedBlocks(cache, viewKey)) {
    const { ids, rows, start: first } = block;
    // Rows [lo, hi) of the block stay.
    let lo = first < start ? 0 : Math.max(0, end - first);
    let hi = first < start ? Math.min(rows.length, start - first) : rows.length;
    if (block.state !== "ready") {
      if (first + hi === start) while (hi > lo && landing.has(ids[hi - 1]!)) hi -= 1;
      if (first + lo === end) while (lo < hi && landing.has(ids[lo]!)) lo += 1;
    }
    if (lo > 0 || hi < rows.length) cache.setRows(block.key, first + lo, rows.slice(lo, hi));
  }
  if (ownStart < start) {
    let hi = Math.min(ownRows.length, start - ownStart);
    while (hi > 0 && landing.has(ownIds[hi - 1]!)) hi -= 1;
    const before = loadedBlocks(cache, viewKey).find((b) => endOf(b) === ownStart);
    if (before && hi > 0) {
      cache.setRows(before.key, before.start, [...before.rows, ...ownRows.slice(0, hi)]);
    }
  }
  if (ownEnd > end) {
    let lo = Math.max(0, end - ownStart);
    while (lo < ownRows.length && landing.has(ownIds[lo]!)) lo += 1;
    const after = loadedBlocks(cache, viewKey).find((b) => b.start === ownEnd);
    if (after && lo < ownRows.length) {
      cache.setRows(after.key, ownStart + lo, [...ownRows.slice(lo), ...after.rows]);
    }
  }
};
