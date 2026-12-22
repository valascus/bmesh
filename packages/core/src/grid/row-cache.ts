import type { Range } from "../adapter/query";
import type { GridError } from "../adapter/errors";
import type { GroupRow } from "../grouping/group-rows";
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
  groups?: readonly GroupRow<TRow>[];
  rowIdByIndex?: readonly string[];
  totalCount?: number;
  nextCursor?: string;
  prevCursor?: string;
  terminal?: boolean;
  error?: GridError;
  fetchedAt?: number;
  /**
   * Bumped in place by `BlockCacheView.writeRow` (a live patch wrote a row of `rows`). Absent
   * means 0. The projection memo keys on it, since the `rows` array is written in place.
   */
  version?: number;
}

export interface RowCache<TRow> {
  get(viewKey: string, rangeKey: string): RowCacheEntry<TRow> | undefined;
  entriesByStartIndex(viewKey: string): readonly RowCacheEntry<TRow>[];
  findContaining(viewKey: string, absoluteIndex: number): RowCacheEntry<TRow> | undefined;
  /**
   * Resolves the absolute (projected render-row) index of a rowId across cached entries,
   * or `undefined` when the row is not in any cached `rowIdByIndex`. Used by the
   * absolute-index scroll path to scroll to a cached-but-off-projection row.
   */
  findAbsoluteIndexByRowId(viewKey: string, rowId: string): number | undefined;
  markLoading(viewKey: string, rangeKey: string, range: Range, startIndex: number): void;
  commitSuccess(
    viewKey: string,
    rangeKey: string,
    data: {
      rows?: readonly TRow[];
      groups?: readonly GroupRow<TRow>[];
      rowIdByIndex?: readonly string[];
      length?: number;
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
  /** Removes one entry (block eviction / a superseded entry); not reported to `onEvict`. */
  delete(viewKey: string, rangeKey: string): boolean;
  /**
   * Replaces the rows and the start of a loaded entry (a live patch applied in place, or rows a
   * landing block took over). An entry left without rows is removed.
   */
  setRows(
    viewKey: string,
    rangeKey: string,
    startIndex: number,
    rows: readonly TRow[],
    rowIds: readonly string[],
  ): void;
  /** Every view key with entries. */
  viewKeys(): readonly string[];
  /** Remove entries still in `loading` state (their request was aborted, e.g. on grid stop). */
  dropLoading(viewKey?: string): void;
  applyStructuralPatch(
    viewKey: string,
    patch: Patch<TRow>,
  ): { applied: boolean; invalidatedRangeKeys: readonly string[] };
  forEach(viewKey: string, cb: (rangeKey: string, entry: RowCacheEntry<TRow>) => void): void;
  /** Returns total number of rows in cache across all entries for a view (used by incremental planner). */
  loadedRowCount(viewKey: string): number;
  /**
   * Bumped by every change to the set of entries or to their row ids (set, evict, clear, drop,
   * structural patch). In-place row writes do not bump it. The patch map rebuilds on a change.
   */
  structureVersion(): number;
}

export interface CreateRowCacheOptions {
  mode: "random-access" | "incremental-window";
  /** Called for each entry removed by LRU / window eviction (not by explicit clear). */
  onEvict?: (viewKey: string, entry: RowCacheEntry<unknown>) => void;
  /** A function is read at eviction time (the block cache owns eviction of flat views). */
  maxCachedRanges?: number | (() => number);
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
  const maxCachedRangesOpt = opts.maxCachedRanges ?? Infinity;
  const maxCachedRanges = (): number =>
    typeof maxCachedRangesOpt === "function" ? maxCachedRangesOpt() : maxCachedRangesOpt;
  const maxLoadedRows = opts.maxLoadedRows ?? Infinity;
  const views = new Map<string, ViewBucket<TRow>>();
  let touchCounter = 0;
  let insertionCounter = 0;
  let structureVersion = 0;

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

  const evictRandomAccess = (viewKey: string, bucket: ViewBucket<TRow>): void => {
    const limit = maxCachedRanges();
    while (bucket.byKey.size > limit) {
      let victim: InternalEntry<TRow> | undefined;
      for (const e of bucket.byKey.values()) {
        if (e.protected) continue;
        if (!victim || e.lastTouch < victim.lastTouch) victim = e;
      }
      if (!victim) return;
      bucket.byKey.delete(victim.rangeKey);
      opts.onEvict?.(viewKey, victim.entry as RowCacheEntry<unknown>);
    }
  };

  const evictIncrementalWindow = (viewKey: string, bucket: ViewBucket<TRow>): void => {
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
      opts.onEvict?.(viewKey, victim.entry as RowCacheEntry<unknown>);
    }
  };

  const performEviction = (viewKey: string, bucket: ViewBucket<TRow>): void => {
    if (mode === "random-access") evictRandomAccess(viewKey, bucket);
    else evictIncrementalWindow(viewKey, bucket);
  };

  const setEntry = (viewKey: string, rangeKey: string, entry: RowCacheEntry<TRow>): void => {
    structureVersion += 1;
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
    performEviction(viewKey, bucket);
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
    findAbsoluteIndexByRowId(viewKey, rowId) {
      const bucket = views.get(viewKey);
      if (!bucket) return undefined;
      for (const e of bucket.byKey.values()) {
        const entry = e.entry;
        if (entry.state !== "success" || !entry.rowIdByIndex) continue;
        const local = entry.rowIdByIndex.indexOf(rowId);
        if (local !== -1) return entry.startIndex + local;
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
      const length =
        data.length ?? data.rowIdByIndex?.length ?? data.rows?.length ?? data.groups?.length ?? 0;
      const entry: RowCacheEntry<TRow> = {
        state: "success",
        range:
          range ??
          (data.nextCursor !== undefined
            ? { kind: "cursor", direction: "next", limit: length }
            : { kind: "offset", offset: startIndex, limit: length }),
        startIndex,
        length,
        fetchedAt: data.fetchedAt,
      };
      if (data.rows !== undefined) entry.rows = data.rows;
      if (data.groups !== undefined) entry.groups = data.groups;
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
      structureVersion += 1;
      if (viewKey === undefined) views.clear();
      else views.delete(viewKey);
    },
    delete(viewKey, rangeKey) {
      const removed = views.get(viewKey)?.byKey.delete(rangeKey) ?? false;
      if (removed) structureVersion += 1;
      return removed;
    },
    setRows(viewKey, rangeKey, startIndex, rows, rowIds) {
      const existing = views.get(viewKey)?.byKey.get(rangeKey);
      if (!existing) return;
      structureVersion += 1;
      if (rows.length === 0) {
        views.get(viewKey)?.byKey.delete(rangeKey);
        return;
      }
      // A new entry object: the projection memo and the patch map key on it.
      existing.entry = {
        ...existing.entry,
        startIndex,
        length: rows.length,
        rows,
        rowIdByIndex: rowIds,
      };
    },
    viewKeys: () => [...views.keys()],
    dropLoading(viewKey) {
      structureVersion += 1;
      const buckets = viewKey === undefined ? [...views.values()] : [views.get(viewKey)];
      for (const bucket of buckets) {
        if (!bucket) continue;
        for (const [key, e] of bucket.byKey) {
          if (e.entry.state === "loading") bucket.byKey.delete(key);
        }
      }
    },
    applyStructuralPatch(viewKey, patch) {
      structureVersion += 1;
      const bucket = views.get(viewKey);
      if (!bucket) return { applied: false, invalidatedRangeKeys: [] };
      const invalidated: string[] = [];
      const entries = [...bucket.byKey.values()];

      if (patch.kind === "row-insert") {
        // Inserting inside a sparse cached window changes the tail boundary. Without the next row
        // from the adapter-authoritative view, applying locally would drop one cached row and leave
        // a gap. Invalidate containing ranges and only shift ranges that start after the insertion.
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
          invalidated.push(e.rangeKey);
        }
        for (const key of invalidated) bucket.byKey.delete(key);
        return {
          applied: appliedAny && invalidated.length === 0,
          invalidatedRangeKeys: invalidated,
        };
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
        // Conservative: every range between source and destination changes absolute identity.
        const affectedStart = Math.min(patch.fromIndex, patch.toIndex);
        const affectedEnd = Math.max(patch.fromIndex, patch.toIndex);
        for (const e of entries) {
          const entry = e.entry;
          if (entry.state !== "success") continue;
          const start = entry.startIndex;
          const end = start + entry.length - 1;
          const overlaps = affectedStart <= end && affectedEnd >= start;
          if (overlaps) invalidated.push(e.rangeKey);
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
    structureVersion: () => structureVersion,
  };
};
