/**
 * `BlockCacheView` over today's `grid/row-cache.ts` (phase v2-01 §1, stream b2). The only way the
 * projection, group and live regions read or write cached rows. P3 swaps the row cache for
 * `fetch/block-cache.ts` behind this same view.
 *
 * Patch map (§5 item 5): `rowId → {entry, index}[]` over the current view's flat entries. It is
 * built lazily on the first `locate` after the cache structure changed (a block landed, was
 * evicted or cleared, or a structural patch ran), so a burst of live patches between two
 * structural changes costs O(1) per patch instead of a scan of every cached row. `writeRow`
 * writes in place and bumps `entry.version`; the projection memo keys on it.
 */
import type { BlockCacheView } from "../grid/internal/seams";
import type { RowCache, RowCacheEntry } from "../grid/row-cache";

export interface BlockCacheViewDeps<TRow> {
  /** Read live: `setAdapter` may rebuild the row cache. */
  cache(): RowCache<TRow>;
  /** The view key whose entries `locate` / `writeRow` address (the committed row key). */
  viewKey(): string;
}

type Location<TRow> = { entry: RowCacheEntry<TRow>; index: number };

export const createBlockCacheView = <TRow>(
  deps: BlockCacheViewDeps<TRow>,
): BlockCacheView<TRow> => {
  const NONE: readonly Location<TRow>[] = [];
  let patchMap: Map<string, Location<TRow>[]> | undefined;
  let mapCache: RowCache<TRow> | undefined;
  let mapViewKey = "";
  let mapVersion = -1;
  // Entries whose `rows` array the view owns (copied once on the first write, never the
  // adapter's response array).
  const ownedRows = new WeakSet<RowCacheEntry<TRow>>();

  const buildMap = (cache: RowCache<TRow>, viewKey: string): Map<string, Location<TRow>[]> => {
    const map = new Map<string, Location<TRow>[]>();
    cache.forEach(viewKey, (_key, entry) => {
      if (entry.state !== "success" || !entry.rows || !entry.rowIdByIndex) return;
      const ids = entry.rowIdByIndex;
      for (let index = 0; index < ids.length; index += 1) {
        const id = ids[index]!;
        const loc = { entry, index };
        const list = map.get(id);
        if (list) list.push(loc);
        else map.set(id, [loc]);
      }
    });
    return map;
  };

  const currentMap = (force = false): Map<string, Location<TRow>[]> => {
    const cache = deps.cache();
    const viewKey = deps.viewKey();
    const version = cache.structureVersion();
    if (
      force ||
      !patchMap ||
      mapCache !== cache ||
      mapViewKey !== viewKey ||
      mapVersion !== version
    ) {
      patchMap = buildMap(cache, viewKey);
      mapCache = cache;
      mapViewKey = viewKey;
      mapVersion = version;
    }
    return patchMap;
  };

  const isValid = (rowId: string, loc: Location<TRow>): boolean =>
    loc.entry.state === "success" && loc.entry.rowIdByIndex?.[loc.index] === rowId;

  const locate = (rowId: string): readonly Location<TRow>[] => {
    const found = currentMap().get(rowId);
    if (!found) return NONE;
    // Row ids can be rewritten in place without a structure bump (grouped metadata refresh):
    // verify, and rebuild once on a mismatch.
    for (const loc of found) {
      if (!isValid(rowId, loc)) return currentMap(true).get(rowId) ?? NONE;
    }
    return found;
  };

  return {
    entries: (viewKey) => deps.cache().entriesByStartIndex(viewKey),
    forEach: (viewKey, cb) => deps.cache().forEach(viewKey, cb),
    loadedRowCount: (viewKey) => deps.cache().loadedRowCount(viewKey),
    locate,
    writeRow(rowId, row) {
      const found = locate(rowId);
      if (found.length === 0) return false;
      for (const { entry, index } of found) {
        if (!entry.rows) continue;
        if (!ownedRows.has(entry)) {
          entry.rows = entry.rows.slice();
          ownedRows.add(entry);
        }
        (entry.rows as TRow[])[index] = row;
        entry.version = (entry.version ?? 0) + 1;
      }
      return true;
    },
    applyStructural: (viewKey, patch) => deps.cache().applyStructuralPatch(viewKey, patch),
    clear: (viewKey) => deps.cache().clear(viewKey),
  };
};
