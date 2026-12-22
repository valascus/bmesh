/**
 * Row edits on the materialized entries of a flat block view (P3 review, findings 8, 9 and 13).
 *
 * A live insert, delete or move is applied to the loaded rows in place: the entry that holds the
 * index grows or shrinks and the entries after it shift, so the window stays contiguous. The
 * blocks behind them are stale (their server offsets moved) and are fetched again; when a block
 * lands, `makeRoom` hands the rows that fall outside it to the neighbouring entry, so no row
 * disappears or shows twice while the other blocks are still on their way.
 */
import type { RowCache, RowCacheEntry } from "../grid/row-cache";
import type { Patch } from "../live/patch";

type StructuralPatch<TRow> = Extract<
  Patch<TRow>,
  { kind: "row-insert" | "row-delete" | "row-move" }
>;

interface Loaded<TRow> {
  readonly key: string;
  readonly entry: RowCacheEntry<TRow>;
  readonly rows: readonly TRow[];
  readonly ids: readonly string[];
}

const loadedEntries = <TRow>(cache: RowCache<TRow>, viewKey: string): Loaded<TRow>[] => {
  const out: Loaded<TRow>[] = [];
  cache.forEach(viewKey, (key, entry) => {
    if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
    out.push({ key, entry, rows: entry.rows, ids: entry.rowIdByIndex });
  });
  return out;
};

const spliced = <T>(items: readonly T[], at: number, remove: number, ...add: T[]): T[] => {
  const out = items.slice();
  out.splice(at, remove, ...add);
  return out;
};

export interface PatchEdit {
  /** Change of the total row count. */
  readonly total: -1 | 0 | 1;
  /** Range key of the entry that held the patched index, when it was loaded. */
  readonly rangeKey: string | undefined;
}

/**
 * Applies a structural patch to the loaded rows. Rows are found by id, so a patch the entries
 * already reflect (a response that landed first, a move an insert already caused) changes nothing.
 */
export const applyPatchInPlace = <TRow>(
  cache: RowCache<TRow>,
  viewKey: string,
  patch: Patch<TRow>,
): PatchEdit => {
  const find = (rowId: string): { at: Loaded<TRow>; local: number } | undefined => {
    for (const at of loadedEntries(cache, viewKey)) {
      const local = at.ids.indexOf(rowId);
      if (local !== -1) return { at, local };
    }
    return undefined;
  };
  const containing = (index: number): Loaded<TRow> | undefined =>
    loadedEntries(cache, viewKey).find(
      ({ entry }) => index >= entry.startIndex && index < entry.startIndex + entry.length,
    );
  const shift = (from: number, delta: 1 | -1, except?: string): void => {
    for (const { key, entry } of loadedEntries(cache, viewKey)) {
      if (key !== except && entry.startIndex >= from) entry.startIndex += delta;
    }
  };
  const removeAt = ({ key, entry, rows, ids }: Loaded<TRow>, local: number): void => {
    const start = entry.startIndex;
    cache.setRows(viewKey, key, start, spliced(rows, local, 1), spliced(ids, local, 1));
    shift(start + local + 1, -1, key);
  };
  const insertAt = (index: number, rowId: string, row: TRow): string | undefined => {
    // The entry that holds the index, else the one that ends right before it (an append).
    const target =
      containing(index) ??
      loadedEntries(cache, viewKey).find(
        ({ entry }) => entry.length > 0 && entry.startIndex + entry.length === index,
      );
    shift(index, 1, target?.key);
    if (!target) return undefined;
    const { key, entry, rows, ids } = target;
    const local = index - entry.startIndex;
    cache.setRows(
      viewKey,
      key,
      entry.startIndex,
      spliced(rows, local, 0, row),
      spliced(ids, local, 0, rowId),
    );
    return key;
  };

  if (patch.kind === "row-insert") {
    const known = find(patch.rowId);
    if (known) return { total: 0, rangeKey: known.at.key };
    return { total: 1, rangeKey: insertAt(patch.index, patch.rowId, patch.row) };
  }
  if (patch.kind === "row-delete") {
    const found = find(patch.rowId);
    if (found) {
      removeAt(found.at, found.local);
      return { total: -1, rangeKey: found.at.key };
    }
    // The index is loaded and the row is not there: the entries already reflect the delete.
    const at = containing(patch.index);
    if (at) return { total: 0, rangeKey: at.key };
    shift(patch.index + 1, -1);
    return { total: -1, rangeKey: undefined };
  }
  if (patch.kind === "row-move") {
    const found = find(patch.rowId);
    if (!found) return { total: 0, rangeKey: containing(patch.toIndex)?.key };
    if (found.at.entry.startIndex + found.local !== patch.toIndex) {
      const row = found.at.rows[found.local]!;
      removeAt(found.at, found.local);
      insertAt(patch.toIndex, patch.rowId, row);
    }
    return { total: 0, rangeKey: found.at.key };
  }
  return { total: 0, rangeKey: undefined };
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
 * Clears `[start, end)` for a landing block with row ids `landing`. Other entries give up the
 * rows they have there. Rows the block's own entry (`ownKey`) held outside the range (it had grown
 * or shifted) move to the entry they touch. A row that is landing is dropped from the edge of a
 * neighbour that is still stale: the same row never shows twice.
 */
export const makeRoom = <TRow>(
  cache: RowCache<TRow>,
  viewKey: string,
  range: { readonly start: number; readonly end: number; readonly ownKey: string },
  landing: ReadonlySet<string>,
  isStale: (rangeKey: string) => boolean,
): void => {
  const { start, end, ownKey } = range;
  const own = loadedEntries(cache, viewKey).find((e) => e.key === ownKey);
  if (own) cache.delete(viewKey, ownKey);
  for (const { key, entry, rows, ids } of loadedEntries(cache, viewKey)) {
    const first = entry.startIndex;
    const past = first + entry.length;
    if (first >= start && past <= end) {
      if (entry.length > 0) cache.delete(viewKey, key);
      continue;
    }
    // Rows [lo, hi) of the entry stay.
    let lo = 0;
    let hi = entry.length;
    if (first < start) hi = Math.min(hi, start - first);
    else lo = Math.max(0, end - first);
    if (isStale(key)) {
      if (first + hi === start) while (hi > lo && landing.has(ids[hi - 1]!)) hi -= 1;
      if (first + lo === end) while (lo < hi && landing.has(ids[lo]!)) lo += 1;
    }
    if (lo === 0 && hi === entry.length) continue;
    cache.setRows(viewKey, key, first + lo, rows.slice(lo, hi), ids.slice(lo, hi));
  }
  if (!own) return;
  const ownStart = own.entry.startIndex;
  const ownEnd = ownStart + own.entry.length;
  if (ownStart < start) {
    let hi = Math.min(own.entry.length, start - ownStart);
    while (hi > 0 && landing.has(own.ids[hi - 1]!)) hi -= 1;
    const before = loadedEntries(cache, viewKey).find(
      ({ entry }) => entry.startIndex + entry.length === ownStart,
    );
    if (before && hi > 0) {
      cache.setRows(
        viewKey,
        before.key,
        before.entry.startIndex,
        [...before.rows, ...own.rows.slice(0, hi)],
        [...before.ids, ...own.ids.slice(0, hi)],
      );
    }
  }
  if (ownEnd > end) {
    let lo = Math.max(0, end - ownStart);
    while (lo < own.entry.length && landing.has(own.ids[lo]!)) lo += 1;
    const after = loadedEntries(cache, viewKey).find(({ entry }) => entry.startIndex === ownEnd);
    if (after && lo < own.entry.length) {
      cache.setRows(
        viewKey,
        after.key,
        ownStart + lo,
        [...own.rows.slice(lo), ...after.rows],
        [...own.ids.slice(lo), ...after.ids],
      );
    }
  }
};
