import type { Range } from "../adapter/query";
import type { GridError } from "../adapter/errors";
import type { Patch } from "../live/patch";

export interface RowCacheEntry<TRow> {
  state: "loading" | "success" | "error";
  /** Original request range that produced this entry. */
  range: Range;
  /**
   * Absolute starting index of this entry in the adapter-authoritative materialized view.
   * For offset mode this equals `range.offset`. For cursor mode the cache maintains a running
   * offset that accumulates as forward cursor responses arrive (the first response starts at 0).
   *
   * Phase 2 scope: incremental cursor mode is forward-only.
   */
  startIndex: number;
  length: number;
  rows?: readonly TRow[];
  rowIdByIndex?: readonly string[];
  totalCount?: number;
  nextCursor?: string;
  prevCursor?: string;
  terminal?: boolean;
  error?: GridError;
  fetchedAt?: number;
}

export interface RowCache<TRow> {
  get(viewKey: string, rangeKey: string): RowCacheEntry<TRow> | undefined;
  entriesByStartIndex(viewKey: string): readonly RowCacheEntry<TRow>[];
  findContaining(viewKey: string, absoluteIndex: number): RowCacheEntry<TRow> | undefined;
  markLoading(viewKey: string, rangeKey: string, range: Range, startIndex: number): void;
  commitSuccess(
    viewKey: string,
    rangeKey: string,
    data: {
      rows: readonly TRow[];
      rowIdByIndex?: readonly string[];
      totalCount?: number;
      nextCursor?: string;
      prevCursor?: string;
      terminal?: boolean;
      fetchedAt: number;
    },
  ): void;
  commitError(viewKey: string, rangeKey: string, error: GridError): void;
  touch(viewKey: string, rangeKey: string): void;
  protect(viewKey: string, rangeKey: string): void;
  unprotect(viewKey: string, rangeKey: string): void;
  clear(viewKey?: string): void;
  applyStructuralPatch(
    viewKey: string,
    patch: Patch<TRow>,
  ): { applied: boolean; invalidatedRangeKeys: readonly string[] };
  forEach(viewKey: string, cb: (rangeKey: string, entry: RowCacheEntry<TRow>) => void): void;
  /** Returns total number of rows in cache across all entries for a view (used by incremental planner). */
  loadedRowCount(viewKey: string): number;
}

export interface CreateRowCacheOptions {
  mode: "random-access" | "incremental-window";
  maxCachedRanges?: number;
  maxLoadedRows?: number;
}

interface InternalEntry<TRow> {
  rangeKey: string;
  entry: RowCacheEntry<TRow>;
  /** Tick of last touch — higher is more recent. */
  lastTouch: number;
  /** Insertion order — used for tie-breaking and incremental-window eviction. */
  insertionOrder: number;
  protected: boolean;
}

interface ViewBucket<TRow> {
  byKey: Map<string, InternalEntry<TRow>>;
}

export const createRowCache = <TRow>(opts: CreateRowCacheOptions): RowCache<TRow> => {
  const mode = opts.mode;
  const maxCachedRanges = opts.maxCachedRanges ?? Infinity;
  const maxLoadedRows = opts.maxLoadedRows ?? Infinity;
  const views = new Map<string, ViewBucket<TRow>>();
  let touchCounter = 0;
  let insertionCounter = 0;

  const getBucket = (viewKey: string): ViewBucket<TRow> => {
    let bucket = views.get(viewKey);
    if (!bucket) {
      bucket = { byKey: new Map() };
      views.set(viewKey, bucket);
    }
    return bucket;
  };

  const totalRowsInBucket = (bucket: ViewBucket<TRow>): number => {
    let total = 0;
    for (const e of bucket.byKey.values()) total += e.entry.length;
    return total;
  };

  const evictRandomAccess = (bucket: ViewBucket<TRow>): void => {
    while (bucket.byKey.size > maxCachedRanges) {
      let victim: InternalEntry<TRow> | undefined;
      for (const e of bucket.byKey.values()) {
        if (e.protected) continue;
        if (!victim || e.lastTouch < victim.lastTouch) victim = e;
      }
      if (!victim) return;
      bucket.byKey.delete(victim.rangeKey);
    }
  };

  const evictIncrementalWindow = (bucket: ViewBucket<TRow>): void => {
    if (maxLoadedRows === Infinity) return;
    while (totalRowsInBucket(bucket) > maxLoadedRows) {
      // Evict from the far end opposite scroll direction. Heuristic: drop the entry with the
      // oldest insertion order whose entry is not protected — for forward-only scrolling that
      // corresponds to the head of the loaded window.
      let victim: InternalEntry<TRow> | undefined;
      for (const e of bucket.byKey.values()) {
        if (e.protected) continue;
        if (!victim || e.insertionOrder < victim.insertionOrder) victim = e;
      }
      if (!victim) return;
      bucket.byKey.delete(victim.rangeKey);
    }
  };

  const performEviction = (bucket: ViewBucket<TRow>): void => {
    if (mode === "random-access") evictRandomAccess(bucket);
    else evictIncrementalWindow(bucket);
  };

  const setEntry = (viewKey: string, rangeKey: string, entry: RowCacheEntry<TRow>): void => {
    const bucket = getBucket(viewKey);
    const existing = bucket.byKey.get(rangeKey);
    touchCounter += 1;
    if (existing) {
      existing.entry = entry;
      existing.lastTouch = touchCounter;
    } else {
      insertionCounter += 1;
      bucket.byKey.set(rangeKey, {
        rangeKey,
        entry,
        lastTouch: touchCounter,
        insertionOrder: insertionCounter,
        protected: false,
      });
    }
    // Eviction must run after any size-affecting change (commitSuccess after markLoading grows
    // the entry from length 0 to length N).
    performEviction(bucket);
  };

  return {
    get(viewKey, rangeKey) {
      return views.get(viewKey)?.byKey.get(rangeKey)?.entry;
    },
    entriesByStartIndex(viewKey) {
      const bucket = views.get(viewKey);
      if (!bucket) return [];
      return [...bucket.byKey.values()]
        .map((e) => e.entry)
        .sort((a, b) => a.startIndex - b.startIndex);
    },
    findContaining(viewKey, absoluteIndex) {
      const bucket = views.get(viewKey);
      if (!bucket) return undefined;
      for (const e of bucket.byKey.values()) {
        const start = e.entry.startIndex;
        const end = start + e.entry.length - 1;
        if (absoluteIndex >= start && absoluteIndex <= end) return e.entry;
      }
      return undefined;
    },
    markLoading(viewKey, rangeKey, range, startIndex) {
      setEntry(viewKey, rangeKey, { state: "loading", range, startIndex, length: 0 });
    },
    commitSuccess(viewKey, rangeKey, data) {
      const bucket = getBucket(viewKey);
      const existing = bucket.byKey.get(rangeKey);
      const range = existing?.entry.range;
      const startIndex = existing?.entry.startIndex ?? 0;
      const entry: RowCacheEntry<TRow> = {
        state: "success",
        range:
          range ??
          (data.nextCursor !== undefined
            ? { kind: "cursor", direction: "next", limit: data.rows.length }
            : { kind: "offset", offset: startIndex, limit: data.rows.length }),
        startIndex,
        length: data.rows.length,
        rows: data.rows,
        fetchedAt: data.fetchedAt,
      };
      if (data.rowIdByIndex !== undefined) entry.rowIdByIndex = data.rowIdByIndex;
      if (data.totalCount !== undefined) entry.totalCount = data.totalCount;
      if (data.nextCursor !== undefined) entry.nextCursor = data.nextCursor;
      if (data.prevCursor !== undefined) entry.prevCursor = data.prevCursor;
      if (data.terminal !== undefined) entry.terminal = data.terminal;
      setEntry(viewKey, rangeKey, entry);
    },
    commitError(viewKey, rangeKey, error) {
      const bucket = getBucket(viewKey);
      const existing = bucket.byKey.get(rangeKey);
      const range = existing?.entry.range ?? { kind: "offset", offset: 0, limit: 0 };
      const startIndex = existing?.entry.startIndex ?? 0;
      setEntry(viewKey, rangeKey, { state: "error", range, startIndex, length: 0, error });
    },
    touch(viewKey, rangeKey) {
      const bucket = views.get(viewKey);
      const e = bucket?.byKey.get(rangeKey);
      if (e) {
        touchCounter += 1;
        e.lastTouch = touchCounter;
      }
    },
    protect(viewKey, rangeKey) {
      const e = views.get(viewKey)?.byKey.get(rangeKey);
      if (e) e.protected = true;
    },
    unprotect(viewKey, rangeKey) {
      const e = views.get(viewKey)?.byKey.get(rangeKey);
      if (e) e.protected = false;
    },
    clear(viewKey) {
      if (viewKey === undefined) views.clear();
      else views.delete(viewKey);
    },
    applyStructuralPatch(viewKey, patch) {
      const bucket = views.get(viewKey);
      if (!bucket) return { applied: false, invalidatedRangeKeys: [] };
      const invalidated: string[] = [];
      const entries = [...bucket.byKey.values()];

      if (patch.kind === "row-insert") {
        // Need a known boundary row. Find the entry whose [startIndex, startIndex+length-1]
        // contains `patch.index`. If absent, all entries with startIndex >= patch.index need
        // their startIndex bumped — but only for entries that don't span the insert point.
        let appliedAny = false;
        for (const e of entries) {
          const entry = e.entry;
          if (entry.state !== "success" || !entry.rows) continue;
          const end = entry.startIndex + entry.length - 1;
          if (patch.index > end) continue; // unaffected (before insertion)
          if (patch.index < entry.startIndex) {
            // Entry starts after the insert point — shift its startIndex by +1.
            entry.startIndex += 1;
            appliedAny = true;
            continue;
          }
          // Insertion lies within this entry's range. We can apply locally:
          // - Splice the new row in.
          // - Drop the tail row to preserve window length.
          const offset = patch.index - entry.startIndex;
          const newRows = [...entry.rows];
          newRows.splice(offset, 0, patch.row);
          newRows.length = entry.length;
          (entry as { rows?: readonly TRow[] }).rows = newRows;
          if (entry.rowIdByIndex) {
            const ids = [...entry.rowIdByIndex];
            ids.splice(offset, 0, patch.rowId);
            ids.length = entry.length;
            (entry as { rowIdByIndex?: readonly string[] }).rowIdByIndex = ids;
          }
          appliedAny = true;
        }
        return { applied: appliedAny, invalidatedRangeKeys: invalidated };
      }

      if (patch.kind === "row-delete") {
        let appliedAny = false;
        for (const e of entries) {
          const entry = e.entry;
          if (entry.state !== "success" || !entry.rows) continue;
          const end = entry.startIndex + entry.length - 1;
          if (patch.index > end) continue;
          if (patch.index < entry.startIndex) {
            // Entry starts after deletion — shift startIndex by -1.
            entry.startIndex -= 1;
            appliedAny = true;
            continue;
          }
          // Deletion within this entry. We cannot reliably know the new tail row unless we have
          // an adjacent loaded entry — invalidate this entry.
          invalidated.push(e.rangeKey);
        }
        // Remove invalidated entries.
        for (const key of invalidated) bucket.byKey.delete(key);
        return {
          applied: appliedAny || invalidated.length === 0,
          invalidatedRangeKeys: invalidated,
        };
      }

      if (patch.kind === "row-move") {
        // Conservative: invalidate any entry whose range spans either fromIndex or toIndex.
        for (const e of entries) {
          const entry = e.entry;
          if (entry.state !== "success") continue;
          const start = entry.startIndex;
          const end = start + entry.length - 1;
          const spansFrom = patch.fromIndex >= start && patch.fromIndex <= end;
          const spansTo = patch.toIndex >= start && patch.toIndex <= end;
          if (spansFrom || spansTo) invalidated.push(e.rangeKey);
        }
        for (const key of invalidated) bucket.byKey.delete(key);
        return { applied: invalidated.length === 0, invalidatedRangeKeys: invalidated };
      }

      return { applied: false, invalidatedRangeKeys: [] };
    },
    forEach(viewKey, cb) {
      const bucket = views.get(viewKey);
      if (!bucket) return;
      for (const e of bucket.byKey.values()) cb(e.rangeKey, e.entry);
    },
    loadedRowCount(viewKey) {
      const bucket = views.get(viewKey);
      if (!bucket) return 0;
      return totalRowsInBucket(bucket);
    },
  };
};
