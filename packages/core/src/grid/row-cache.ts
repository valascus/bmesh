import type { Range } from "../adapter/query";
import type { GridError } from "../adapter/errors";
import { patchedRange } from "../fetch/block-rows";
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
  /**
   * Bumped in place by `BlockCacheView.writeRow` (a live patch wrote a row of `rows`). Absent
   * means 0. The projection memo keys on it, since the `rows` array is written in place.
   */
  version?: number;
}

export interface RowCache<TRow> {
  get(viewKey: string, rangeKey: string): RowCacheEntry<TRow> | undefined;
  entriesByStartIndex(viewKey: string): readonly RowCacheEntry<TRow>[];
  markLoading(viewKey: string, rangeKey: string, range: Range, startIndex: number): void;
  commitSuccess(
    viewKey: string,
    rangeKey: string,
    data: {
      rows?: readonly TRow[];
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
  dropLoading(): void;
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
  /** Called for each entry removed by window eviction (not by explicit clear). */
  onEvict?: (viewKey: string, entry: RowCacheEntry<unknown>) => void;
  /** Incremental views only: the oldest entries go once more rows than this are loaded. */
  maxLoadedRows?: number | undefined;
}

/** Entries by range key, in insertion order. */
type ViewBucket<TRow> = Map<string, RowCacheEntry<TRow>>;

export const createRowCache = <TRow>(opts: CreateRowCacheOptions): RowCache<TRow> => {
  const maxLoadedRows =
    opts.mode === "incremental-window" ? (opts.maxLoadedRows ?? Infinity) : Infinity;
  const views = new Map<string, ViewBucket<TRow>>();
  let structureVersion = 0;

  const totalRowsInBucket = (bucket: ViewBucket<TRow>): number => {
    let total = 0;
    for (const entry of bucket.values()) total += entry.length;
    return total;
  };

  const setEntry = (viewKey: string, rangeKey: string, entry: RowCacheEntry<TRow>): void => {
    structureVersion += 1;
    let bucket = views.get(viewKey);
    if (!bucket) views.set(viewKey, (bucket = new Map()));
    bucket.set(rangeKey, entry);
    if (maxLoadedRows === Infinity) return;
    // Eviction must run after any size-affecting change (commitSuccess after markLoading grows
    // the entry from length 0 to length N). The oldest entry goes first: for forward-only
    // scrolling that is the head of the loaded window.
    for (const [oldestKey, oldest] of bucket) {
      if (totalRowsInBucket(bucket) <= maxLoadedRows) return;
      bucket.delete(oldestKey);
      opts.onEvict?.(viewKey, oldest as RowCacheEntry<unknown>);
    }
  };

  return {
    get(viewKey, rangeKey) {
      return views.get(viewKey)?.get(rangeKey);
    },
    entriesByStartIndex(viewKey) {
      return [...(views.get(viewKey)?.values() ?? [])].sort((a, b) => a.startIndex - b.startIndex);
    },
    markLoading(viewKey, rangeKey, range, startIndex) {
      setEntry(viewKey, rangeKey, { state: "loading", range, startIndex, length: 0 });
    },
    commitSuccess(viewKey, rangeKey, data) {
      const existing = views.get(viewKey)?.get(rangeKey);
      const startIndex = existing?.startIndex ?? 0;
      const length = data.length ?? data.rowIdByIndex?.length ?? data.rows?.length ?? 0;
      setEntry(viewKey, rangeKey, {
        ...data,
        state: "success",
        range:
          existing?.range ??
          (data.nextCursor !== undefined
            ? { kind: "cursor", direction: "next", limit: length }
            : { kind: "offset", offset: startIndex, limit: length }),
        startIndex,
        length,
      });
    },
    commitError(viewKey, rangeKey, error) {
      const existing = views.get(viewKey)?.get(rangeKey);
      const range = existing?.range ?? { kind: "offset", offset: 0, limit: 0 };
      const startIndex = existing?.startIndex ?? 0;
      setEntry(viewKey, rangeKey, { state: "error", range, startIndex, length: 0, error });
    },
    clear(viewKey) {
      structureVersion += 1;
      if (viewKey === undefined) views.clear();
      else views.delete(viewKey);
    },
    delete(viewKey, rangeKey) {
      const removed = views.get(viewKey)?.delete(rangeKey) ?? false;
      if (removed) structureVersion += 1;
      return removed;
    },
    setRows(viewKey, rangeKey, startIndex, rows, rowIds) {
      const bucket = views.get(viewKey);
      const existing = bucket?.get(rangeKey);
      if (!bucket || !existing) return;
      structureVersion += 1;
      if (rows.length === 0) {
        bucket.delete(rangeKey);
        return;
      }
      // A new entry object: the projection memo and the patch map key on it.
      bucket.set(rangeKey, {
        ...existing,
        startIndex,
        length: rows.length,
        rows,
        rowIdByIndex: rowIds,
      });
    },
    viewKeys: () => [...views.keys()],
    dropLoading() {
      structureVersion += 1;
      for (const bucket of views.values()) {
        for (const [key, entry] of bucket) if (entry.state === "loading") bucket.delete(key);
      }
    },
    applyStructuralPatch(viewKey, patch) {
      structureVersion += 1;
      const bucket = views.get(viewKey);
      const invalidated: string[] = [];
      if (!bucket || patch.kind === "cell-update" || patch.kind === "row-update") {
        return { applied: false, invalidatedRangeKeys: invalidated };
      }
      // An insert or a delete shifts the entries after it. Inside an entry it changes the tail
      // boundary: without the next row from the adapter-authoritative view, applying locally would
      // drop a cached row or leave a gap, so the entry is invalidated. A move changes the absolute
      // identity of every range between its source and destination: those are all invalidated.
      const { from, to } = patchedRange(patch);
      const delta = patch.kind === "row-insert" ? 1 : -1;
      let shifted = false;
      for (const [rangeKey, entry] of bucket) {
        if (entry.state !== "success") continue;
        const end = entry.startIndex + entry.length - 1;
        if (from > end || to < entry.startIndex) continue;
        if (patch.kind !== "row-move") {
          if (!entry.rows) continue;
          if (from < entry.startIndex) {
            entry.startIndex += delta;
            shifted = true;
            continue;
          }
        }
        invalidated.push(rangeKey);
      }
      for (const key of invalidated) bucket.delete(key);
      const intact = invalidated.length === 0;
      const applied =
        patch.kind === "row-insert"
          ? shifted && intact
          : intact || (patch.kind === "row-delete" && shifted);
      return { applied, invalidatedRangeKeys: invalidated };
    },
    forEach(viewKey, cb) {
      views.get(viewKey)?.forEach((entry, rangeKey) => cb(rangeKey, entry));
    },
    loadedRowCount(viewKey) {
      const bucket = views.get(viewKey);
      return bucket ? totalRowsInBucket(bucket) : 0;
    },
    structureVersion: () => structureVersion,
  };
};
