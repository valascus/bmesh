// Pure block cache (master plan §7.3, D-7, D-27, INV-3, INV-8, INV-14, INV-15; phase v2-03 stream a1).
//
// Framework-free: no timers, no adapter calls, no clock. The fetch policy (stream a2) decides
// what to request and when; this module only records block state and enforces the rules.

import { ascending } from "../grid/internal/equality";
import { definedProps } from "../grid/internal/defined-props";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { PathKey } from "../diagnostics/fetch-reason";

// ─── Policy ────────────────────────────────────────────────────────────────────

/**
 * Block key = (canonicalQueryKey, scope: PathKey | "root" | `children:${rowId}`, blockIndex).
 * The row-block key excludes `aggregations`; totals and group-list keys include them (NB-6).
 * Range = [i*blockSize, (i+1)*blockSize), in server offsets (§7.2 slots).
 * Invariants: only the current canonical query's blocks are displayed (the previous query's blocks
 * are kept as dimmed lastGood until the first new block lands, then dropped; never reused across
 * keys); blocks intersecting window+overscan are pinned; eviction obeys INV-8; responses obey INV-3;
 * a queued/in-flight block leaving window+overscan+keepAlive is aborted/dropped.
 */
export interface BlockCachePolicy {
  /** Adapter page alignment; server 50; must divide `maxRowsPerRequest`. */
  readonly blockSize: number;
  /** Per grid, all scopes; default 100 (= 5,000 rows at 50). */
  readonly maxBlocks: number;
  /** Default 10. */
  readonly overscanRows: number;
  /** In scroll direction once the window is satisfied; default 1. */
  readonly prefetchBlocks: number;
  /** Abort hysteresis; default 1. */
  readonly keepAliveBlocks: number;
  /** Rows/s above which no fetch is issued, until the speed drops below half of it; default 2000. */
  readonly flingVelocity: number;
  /** Velocity is measured per rAF from scroll deltas and decays to 0 after settleMs with no scroll event
   *  (one timer per grid, cleared on stop/destroy, INV-13); then the settle fetch runs. Default 80. */
  readonly settleMs: number;
  /** Per grid; the shared scheduler may impose less; default 4. */
  readonly maxConcurrent: number;
}

/** The §7.3 defaults (D-7). */
export const DEFAULT_BLOCK_CACHE_POLICY: BlockCachePolicy = /* @__PURE__ */ Object.freeze({
  blockSize: 50,
  maxBlocks: 100,
  overscanRows: 10,
  prefetchBlocks: 1,
  keepAliveBlocks: 1,
  flingVelocity: 2000,
  settleMs: 80,
  maxConcurrent: 4,
});

/** Context for {@link resolveBlockCachePolicy}: the adapter's page cap, when it declares one. */
export interface ResolveBlockCachePolicyContext {
  readonly maxRowsPerRequest?: number | undefined;
}

const MIN_ONE: ReadonlySet<keyof BlockCachePolicy> = /* @__PURE__ */ new Set([
  "blockSize",
  "maxBlocks",
  "maxConcurrent",
  "flingVelocity",
]);

/** `resolveBlockCachePolicy` without the page cap: a grid fits its blocks to that by itself. */
export const mergeBlockCachePolicy = (
  partial: Partial<BlockCachePolicy>,
): AdapterResult<BlockCachePolicy> => {
  const merged: BlockCachePolicy = { ...DEFAULT_BLOCK_CACHE_POLICY, ...definedProps(partial) };
  for (const field of Object.keys(DEFAULT_BLOCK_CACHE_POLICY) as (keyof BlockCachePolicy)[]) {
    const value = merged[field];
    const min = MIN_ONE.has(field) ? 1 : 0;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
      return err(
        gridError(
          "validation",
          `blockCache.${field} must be an integer >= ${min} (got ${String(value)})`,
        ),
      );
    }
  }
  return ok(Object.freeze(merged));
};

/**
 * Merges `partial` over {@link DEFAULT_BLOCK_CACHE_POLICY} and validates it. Every field must be a
 * finite integer (`blockSize`, `maxBlocks`, `maxConcurrent` and `flingVelocity` at least 1, the rest
 * at least 0), and `blockSize` must divide `maxRowsPerRequest` when the adapter declares one.
 * Returns a `"validation"` error otherwise.
 */
export const resolveBlockCachePolicy = (
  partial: Partial<BlockCachePolicy> | undefined,
  ctx: ResolveBlockCachePolicyContext = {},
): AdapterResult<BlockCachePolicy> => {
  const merged = mergeBlockCachePolicy(partial ?? {});
  if (!merged.ok) return merged;
  const { blockSize } = merged.value;
  const max = ctx.maxRowsPerRequest;
  if (max !== undefined && (max < blockSize || max % blockSize !== 0)) {
    return err(
      gridError(
        "validation",
        `blockCache.blockSize (${blockSize}) must divide the adapter's maxRowsPerRequest (${max})`,
      ),
    );
  }
  return merged;
};

// ─── Block math ────────────────────────────────────────────────────────────────

/** The block that contains the server offset `offset`. */
export const blockIndexOf = (offset: number, blockSize: number): number =>
  Math.floor(Math.max(0, offset) / blockSize);

/** Server-offset range of a block, end exclusive. */
export interface BlockRange {
  readonly start: number;
  readonly end: number;
}

/**
 * `[i*blockSize, (i+1)*blockSize)`, clipped to `totalCount` when it is known. A block wholly past the
 * end gives an empty range (`start === end`).
 */
export const blockRange = (i: number, blockSize: number, totalCount?: number): BlockRange => {
  const start = i * blockSize;
  const end = (i + 1) * blockSize;
  if (totalCount === undefined) return { start, end };
  const clippedEnd = Math.min(end, Math.max(0, totalCount));
  return { start: Math.min(start, clippedEnd), end: clippedEnd };
};

/** Input of {@link blocksForWindow}. `first`/`last` are inclusive server offsets. */
export interface BlocksForWindowInput {
  readonly first: number;
  readonly last: number;
  readonly overscanRows: number;
  readonly blockSize: number;
  readonly totalCount?: number | undefined;
}

/**
 * The pinned block indices for a window: every block intersecting
 * `[first - overscanRows, last + overscanRows]`, clipped to `[0, totalCount)` when known. Ascending.
 */
export const blocksForWindow = (w: BlocksForWindowInput): readonly number[] => {
  const lo = Math.max(0, w.first - w.overscanRows);
  const hi = Math.min(w.last + w.overscanRows, (w.totalCount ?? Infinity) - 1);
  if (w.last < w.first || hi < lo) return [];
  const out: number[] = [];
  for (let i = blockIndexOf(lo, w.blockSize); i <= blockIndexOf(hi, w.blockSize); i += 1)
    out.push(i);
  return out;
};

/** Scroll direction for prefetch. `"none"` (a jump or no movement) prefetches nothing. */
export type PrefetchDirection = "up" | "down" | "none";

/**
 * The `n` blocks just past the pinned run in the scroll direction (D-7: prefetch 1 block once the
 * window is satisfied). `blockCount`, when known, clips at the last block. Ordered nearest first.
 */
export const prefetchBlocks = (
  pinned: readonly number[],
  direction: PrefetchDirection,
  n: number,
  blockCount?: number,
): readonly number[] => {
  if (pinned.length === 0 || n <= 0 || direction === "none") return [];
  const out: number[] = [];
  const down = direction === "down";
  const edge = down ? Math.max(...pinned) : Math.min(...pinned);
  for (let away = 1; away <= n; away += 1) {
    const i = down ? edge + away : edge - away;
    if (i < 0 || (down && i >= blockCount!)) break;
    out.push(i);
  }
  return out;
};

/**
 * Abort hysteresis (D-7): the pinned blocks plus `n` blocks on each side. A queued or in-flight block
 * outside this set is aborted or dropped by the fetch policy. Ascending, unique, `>= 0` and below
 * `blockCount` when known.
 */
export const keepAliveSet = (
  pinned: readonly number[],
  n: number,
  blockCount?: number,
): readonly number[] => {
  const set = new Set<number>();
  const k = Math.max(0, n);
  for (const p of pinned) {
    for (let i = p - k; i <= p + k; i += 1) {
      if (i < 0 || (blockCount !== undefined && i >= blockCount)) continue;
      set.add(i);
    }
  }
  return ascending(set);
};

// ─── Cache ─────────────────────────────────────────────────────────────────────

/** `"root"`, a group `PathKey`, or `` `children:${rowId}` `` for a parent row's children. */
export type BlockScope = "root" | PathKey | `children:${string}`;

/** `(canonicalQueryKey, scope, blockIndex)`. */
export interface BlockKey {
  readonly queryKey: string;
  readonly scope: BlockScope;
  readonly blockIndex: number;
}

/** `missing` is never stored: a block absent from the cache reports `missing`. */
export type BlockState = "missing" | "loading" | "ready" | "stale" | "error";

/** Read-only view of one cached block. */
export interface Block<TRow> {
  readonly key: BlockKey;
  readonly state: Exclude<BlockState, "missing">;
  /** Epoch of the request that owns (or last filled) this block (INV-3). */
  readonly epoch: number;
  /**
   * Rows in server order. Kept while `stale`, while revalidating (`loading` after `stale`) and on
   * a failed revalidation (`error`). Updated in place by `writeRow`; watch `version`.
   */
  readonly rows: readonly TRow[];
  /** The id of each of `rows`. */
  readonly ids: readonly string[];
  /**
   * Position of the first of `rows` in the view: the server offset the block was read at, until a
   * live insert or delete before it moves it (`setRows`).
   */
  readonly start: number;
  /** Bumped by every resolve and every in-place `writeRow`. */
  readonly version: number;
  /** LRU tick (higher is more recent); a counter, not a clock. */
  readonly lastTouch: number;
  /** Tick of the last landing: the newest copy of a row is the one that counts. */
  readonly landed: number;
  readonly error?: GridError;
}

/** Outcome of `resolve` / `reject`. `"aborted"` when `reject` received an `aborted` error (INV-14). */
export type BlockSettleOutcome = "applied" | "stale-dropped" | "aborted";

export interface BlockCacheCounters {
  /** Blocks holding rows or an error (ready, stale, error, or revalidating with rows). */
  readonly resident: number;
  readonly loading: number;
  readonly stale: number;
  readonly error: number;
  /** Cumulative blocks removed by `evict()`. */
  readonly evicted: number;
  /** Cumulative requests for a block that `evict()` had removed (E-20: not a duplicate fetch). */
  readonly refetchAfterEviction: number;
  /** Cumulative responses dropped by INV-3. */
  readonly staleDropped: number;
}

export interface CreateBlockCacheOptions<TRow> {
  /** Only `maxBlocks` is read here, at each eviction; the rest drives the fetch policy. */
  readonly policy: Pick<BlockCachePolicy, "maxBlocks">;
  /**
   * INV-8: true for the focused row, the open row, editing rows, draft rows and keep-on-top rows.
   * A block holding such a row is never evicted.
   */
  readonly retained: (rowId: string) => boolean;
  readonly getRowId: (row: TRow) => string;
  /** Diagnostics: called once for every block removed by `evict()` (not by clear, abort or a key swap). */
  readonly onEvict?: (block: Block<TRow>) => void;
  /** A landing block showed that ready blocks are out of date: they are stale now (see `resolve`). */
  readonly onOutdated?: () => void;
}

export interface BlockCache<TRow> {
  /**
   * Marks the block `loading` at `epoch` and returns true when the caller should fetch. Returns
   * false — do not fetch — for a duplicate (D-3): loading at the same or a newer epoch, or `ready`.
   * A `stale`, `error` or missing block (including one evicted earlier) is fetched. A request for a
   * queryKey other than the current one makes that key current (see `setQueryKey`).
   */
  request(key: BlockKey, epoch: number): boolean;
  /**
   * Applies only if the block is `loading` at `epoch` under the current queryKey (INV-3). A ready
   * block that still holds one of the landing rows was read before the server moved it: it becomes
   * `stale`, once per block until `recheck()`, so a server that repeats rows cannot cause a loop.
   */
  resolve(
    key: BlockKey,
    epoch: number,
    rows: readonly TRow[],
    start?: number,
    /** What the block counts for against `maxBlocks` (default 1): more when its rows hold others. */
    weight?: number,
  ): BlockSettleOutcome;
  /**
   * Scopes the error to this block (INV-15), under the same match rule as `resolve`. Rows of a
   * failed revalidation are kept. An `aborted` error is not an error: it behaves as `abort`.
   */
  reject(key: BlockKey, epoch: number, error: GridError): BlockSettleOutcome;
  /**
   * Caller abort (INV-14): a `loading` block returns to `missing`, or to `stale` when it was
   * revalidating rows. Returns false when the block was not loading.
   */
  abort(key: BlockKey): boolean;
  /**
   * Refresh revalidate (D-27): ready and error blocks with rows become `stale` and keep their rows;
   * in-flight blocks are invalidated so their responses drop (T-BC-06). Blocks without rows are
   * dropped: rows may have appeared there since, and an error may be gone.
   */
  markAllStale(queryKey: string): void;
  /**
   * Marks the blocks of one scope of `queryKey` stale (rows kept, re-requestable), e.g. the two groups
   * a row moved between (E-41). Loading blocks of that scope are dropped like in `markAllStale`.
   */
  markScopeStale(queryKey: string, scope: BlockScope): void;
  /**
   * A structural patch moved the server offsets of blocks `from`..`to` (inclusive) of a scope:
   * settled blocks with rows become `stale`, ready blocks without rows are dropped. Loading blocks
   * and errors without rows are left alone. Returns true when a block changed.
   */
  markRangeStale(queryKey: string, scope: BlockScope, from: number, to: number): boolean;
  /**
   * Drops one block without counting an eviction (its rows were invalidated by a structural
   * patch). Returns false when the block was not cached.
   */
  remove(key: BlockKey): boolean;
  /** Drops every block of `queryKey`, or everything (refresh reset). */
  clear(queryKey?: string): void;
  /**
   * Makes `queryKey` current. The previous key becomes `lastGood` if it has rows to show; every
   * other key's blocks are dropped. In-flight blocks of the old key are dropped (INV-3).
   */
  setQueryKey(queryKey: string): void;
  currentKey(): string | undefined;
  /** Changes whenever a block with rows comes, goes or gets other rows (not on `writeRow`). */
  structure(): number;
  /** The key whose rows to display: the current key, or `lastGood` (dimmed) until its first block lands. */
  displayKey(): string | undefined;
  /** Replaces the pinned set (window + overscan blocks). Pinned blocks are never evicted. */
  pin(keys: Iterable<BlockKey>): void;
  isPinned(key: BlockKey): boolean;
  /** LRU touch on projection, in order (the last key is the most recent). */
  touch(keys: Iterable<BlockKey>): void;
  /**
   * Call after inserts. Evicts least-recently-touched blocks until those left weigh at most `maxBlocks`,
   * across all scopes, skipping pinned blocks, loading blocks and blocks holding a `retained` row
   * (INV-8). May stay above `maxBlocks` when nothing else is evictable. Returns the evicted blocks.
   */
  evict(): readonly Block<TRow>[];
  get(key: BlockKey): Block<TRow> | undefined;
  stateOf(key: BlockKey): BlockState;
  /** The user moved on (a scroll, an expansion): blocks may be found out of date again. */
  recheck(): void;
  /** Blocks of a key (and optionally one scope), ordered by scope then blockIndex. */
  blocks(queryKey: string, scope?: BlockScope): readonly Block<TRow>[];
  /** Patch map: every resident location of `rowId`, O(1). The copy that landed last comes last. */
  locate(rowId: string): readonly { readonly block: Block<TRow>; readonly index: number }[];
  /** The row itself, from the copy that landed last. The hot path of every cell read. */
  row(rowId: string): TRow | undefined;
  /**
   * Replaces the row in place at every location and bumps those blocks' versions. Returns false
   * when the row is not resident or `getRowId(row) !== rowId`.
   */
  writeRow(rowId: string, row: TRow): boolean;
  /**
   * Replaces the rows of a cached block and their position without a request (a live insert or
   * delete, or rows handed over by a landing neighbour). A settled block left without rows is
   * dropped.
   */
  setRows(key: BlockKey, start: number, rows: readonly TRow[]): void;
  getCounters(): BlockCacheCounters;
}

interface Entry<TRow> {
  readonly id: string;
  readonly key: BlockKey;
  state: Exclude<BlockState, "missing">;
  epoch: number;
  rows: TRow[];
  ids: string[];
  start: number;
  weight: number;
  version: number;
  lastTouch: number;
  /** Tick of the last landing: the newest copy of a row is the one that counts. */
  landed: number;
  error?: GridError;
}

interface Location<TRow> {
  readonly block: Entry<TRow>;
  readonly index: number;
}

const idOf = (k: BlockKey): string => `${k.queryKey}\u0000${k.scope}\u0000${k.blockIndex}`;

/** Members only `createBlockCache` adds; the grid runs on the core alone, so it does not ship them. */
type BlockCacheExtras = "isPinned" | "getCounters";

/** The block cache the grid runs on. */
export type BlockCacheCore<TRow> = Omit<BlockCache<TRow>, BlockCacheExtras>;

/** What the extras of `createBlockCache` read of the core. */
interface BlockCacheInternals<TRow> {
  readonly entries: ReadonlyMap<string, Entry<TRow>>;
  readonly pinned: () => ReadonlySet<string>;
}

const isResident = <TRow>(e: Entry<TRow>): boolean => e.state !== "loading" || e.rows.length > 0;

/** `createBlockCache` without its extras. No side effects. */
export const createBlockCacheCore = <TRow>(
  opts: Omit<CreateBlockCacheOptions<TRow>, "onEvict">,
): BlockCacheCore<TRow> & { readonly internals: BlockCacheInternals<TRow> } => {
  const entries = new Map<string, Entry<TRow>>();
  const patchMap = new Map<string, Location<TRow>[]>();
  const NOWHERE: readonly Location<TRow>[] = [];
  let structure = 0;
  /** Blocks a landing already found out of date, see `resolve`. */
  const rechecked = new Set<string>();
  let pinned = new Set<string>();
  let tick = 0;
  let current: string | undefined;
  let lastGood: string | undefined;

  const view = (e: Entry<TRow>): Block<TRow> => e;

  const unindex = (e: Entry<TRow>): void => {
    structure += 1;
    for (const rowId of e.ids) {
      const locs = patchMap.get(rowId);
      if (!locs) continue;
      if (locs.length === 1 && locs[0]!.block === e) {
        patchMap.delete(rowId);
        continue;
      }
      const kept = locs.filter((l) => l.block !== e);
      if (kept.length === 0) patchMap.delete(rowId);
      else patchMap.set(rowId, kept);
    }
  };

  const index = (e: Entry<TRow>): void => {
    e.ids.forEach((rowId, i) => {
      const at = { block: e, index: i };
      const locs = patchMap.get(rowId);
      if (!locs) {
        patchMap.set(rowId, [at]);
        return;
      }
      let place = locs.length;
      while (place > 0 && locs[place - 1]!.block.landed > e.landed) place -= 1;
      locs.splice(place, 0, at);
    });
  };

  const fill = (e: Entry<TRow>, start: number, rows: readonly TRow[]): void => {
    unindex(e);
    e.rows = [...rows];
    e.ids = e.rows.map(opts.getRowId);
    e.start = start;
    e.version += 1;
    index(e);
  };

  const remove = (e: Entry<TRow>): void => {
    unindex(e);
    entries.delete(e.id);
  };

  const dropKey = (queryKey: string): void => {
    for (const e of entries.values()) if (e.key.queryKey === queryKey) remove(e);
  };

  /** Ready blocks that hold a row which has just landed elsewhere were read before it moved. */
  const outdateCopies = (landed: Entry<TRow>): void => {
    let found = false;
    for (const rowId of landed.ids) {
      for (const { block: entry } of patchMap.get(rowId)!) {
        if (entry === landed || entry.state !== "ready") continue;
        if (entry.key.queryKey !== current || rechecked.has(entry.id)) continue;
        rechecked.add(entry.id);
        entry.state = "stale";
        found = true;
      }
    }
    if (found) opts.onOutdated?.();
  };

  const abortEntry = (e: Entry<TRow>): void => {
    if (e.rows.length > 0) {
      e.state = "stale";
      delete e.error;
    } else {
      remove(e);
    }
  };

  const hasRows = (queryKey: string): boolean => {
    for (const e of entries.values()) {
      if (e.key.queryKey === queryKey && (e.state === "ready" || e.state === "stale")) return true;
    }
    return false;
  };

  const setQueryKey = (queryKey: string): void => {
    if (queryKey === current) return;
    const prev = current;
    current = queryKey;
    if (prev !== undefined && hasRows(prev)) lastGood = prev;
    if (lastGood === queryKey) lastGood = undefined;
    for (const e of entries.values()) {
      const k = e.key.queryKey;
      if (k === current) continue;
      if (k !== lastGood) {
        remove(e);
        continue;
      }
      // The lastGood key never loads again: in-flight blocks fall back to their rows or go away.
      if (e.state === "loading") abortEntry(e);
    }
  };

  const matches = (key: BlockKey, epoch: number): Entry<TRow> | undefined => {
    if (key.queryKey !== current) return undefined;
    const e = entries.get(idOf(key));
    if (!e || e.state !== "loading" || e.epoch !== epoch) return undefined;
    return e;
  };

  const markStale = (queryKey: string, scope?: BlockScope): void => {
    for (const e of entries.values()) {
      if (e.key.queryKey !== queryKey || (scope !== undefined && e.key.scope !== scope)) continue;
      // Without rows there is nothing to keep: a refresh checks an empty block and retries an error.
      abortEntry(e);
    }
  };

  return {
    request(key, epoch) {
      if (key.queryKey !== current) setQueryKey(key.queryKey);
      const id = idOf(key);
      const e = entries.get(id);
      tick += 1;
      if (e) {
        if (e.state === "ready") return false;
        if (e.state === "loading" && e.epoch >= epoch) return false;
        e.state = "loading";
        e.epoch = epoch;
        e.lastTouch = tick;
        delete e.error;
        return true;
      }
      entries.set(id, {
        id,
        key,
        state: "loading",
        epoch,
        rows: [],
        ids: [],
        start: 0,
        weight: 1,
        version: 0,
        lastTouch: tick,
        landed: 0,
      });
      return true;
    },

    resolve(key, epoch, rows, start = 0, weight = 1) {
      const e = matches(key, epoch);
      if (!e) return "stale-dropped";
      tick += 1;
      e.state = "ready";
      e.lastTouch = tick;
      e.landed = tick;
      e.weight = weight;
      delete e.error;
      fill(e, start, rows);
      if (lastGood !== undefined) {
        dropKey(lastGood);
        lastGood = undefined;
      }
      outdateCopies(e);
      return "applied";
    },

    reject(key, epoch, error) {
      const e = matches(key, epoch);
      if (!e) return "stale-dropped";
      if (error.kind === "aborted") {
        abortEntry(e);
        return "aborted";
      }
      e.state = "error";
      e.error = error;
      return "applied";
    },

    abort(key) {
      const e = entries.get(idOf(key));
      if (!e || e.state !== "loading") return false;
      abortEntry(e);
      return true;
    },

    markScopeStale: markStale,

    markAllStale(queryKey) {
      rechecked.clear();
      markStale(queryKey);
    },

    markRangeStale(queryKey, scope, from, to) {
      let changed = false;
      for (const e of entries.values()) {
        const { blockIndex } = e.key;
        if (e.key.queryKey !== queryKey || e.key.scope !== scope) continue;
        if (blockIndex < from || blockIndex > to || e.state === "loading") continue;
        if (e.rows.length > 0) {
          if (e.state === "stale") continue;
          e.state = "stale";
          delete e.error;
        } else if (e.state === "ready") {
          remove(e);
        } else continue;
        changed = true;
      }
      return changed;
    },

    remove(key) {
      const e = entries.get(idOf(key));
      if (!e) return false;
      remove(e);
      return true;
    },

    clear(queryKey) {
      if (queryKey === undefined) {
        structure += 1;
        entries.clear();
        patchMap.clear();
        rechecked.clear();
        lastGood = undefined;
        return;
      }
      dropKey(queryKey);
      rechecked.clear();
      if (queryKey === lastGood) lastGood = undefined;
    },

    setQueryKey,

    recheck: () => rechecked.clear(),

    currentKey: () => current,

    structure: () => structure,

    displayKey() {
      if (lastGood !== undefined && current !== undefined && !hasRows(current)) return lastGood;
      return current;
    },

    pin(keys) {
      const next = new Set<string>();
      for (const k of keys) next.add(idOf(k));
      pinned = next;
    },

    touch(keys) {
      for (const k of keys) {
        const e = entries.get(idOf(k));
        if (!e) continue;
        tick += 1;
        e.lastTouch = tick;
      }
    },

    evict() {
      const { maxBlocks } = opts.policy;
      let resident = 0;
      for (const e of entries.values()) if (isResident(e)) resident += e.weight;
      // `retained` is asked for every row of every candidate: only when over the cap.
      if (resident <= maxBlocks) return [];
      const candidates = [...entries.values()].filter(
        (e) => e.state !== "loading" && !pinned.has(e.id) && !e.ids.some(opts.retained),
      );
      candidates.sort((a, b) => a.lastTouch - b.lastTouch);
      const out: Block<TRow>[] = [];
      for (const e of candidates) {
        if (resident <= maxBlocks) break;
        remove(e);
        resident -= e.weight;
        out.push(view(e));
      }
      return out;
    },

    get(key) {
      const e = entries.get(idOf(key));
      return e ? view(e) : undefined;
    },

    stateOf(key) {
      return entries.get(idOf(key))?.state ?? "missing";
    },

    blocks(queryKey, scope) {
      const out: Entry<TRow>[] = [];
      for (const e of entries.values()) {
        if (e.key.queryKey !== queryKey) continue;
        if (scope !== undefined && e.key.scope !== scope) continue;
        out.push(e);
      }
      out.sort((a, b) =>
        a.key.scope === b.key.scope
          ? a.key.blockIndex - b.key.blockIndex
          : a.key.scope < b.key.scope
            ? -1
            : 1,
      );
      return out.map(view);
    },

    locate(rowId) {
      return patchMap.get(rowId) ?? NOWHERE;
    },

    row(rowId) {
      const locs = patchMap.get(rowId);
      if (locs === undefined) return undefined;
      const { block, index } = locs[locs.length - 1]!;
      return block.rows[index];
    },

    writeRow(rowId, row) {
      const locs = patchMap.get(rowId);
      // A row whose id changed is a structural change, not an in-place write.
      if (!locs || opts.getRowId(row) !== rowId) return false;
      for (const l of locs) {
        l.block.rows[l.index] = row;
        l.block.version += 1;
      }
      return true;
    },

    setRows(key, start, rows) {
      const e = entries.get(idOf(key));
      if (!e) return;
      if (rows === e.rows) e.start = start;
      else if (rows.length > 0 || e.state === "loading") fill(e, start, rows);
      else remove(e);
    },

    internals: { entries, pinned: () => pinned },
  };
};

/**
 * Creates the pure block cache (§7.3). Blocks are keyed by `(queryKey, scope, blockIndex)` and
 * carry state, epoch, rows, version and an LRU tick. See {@link BlockCache} for the rules.
 */
export const createBlockCache = <TRow>(opts: CreateBlockCacheOptions<TRow>): BlockCache<TRow> => {
  const { internals, ...core } = createBlockCacheCore(opts);
  const { entries, pinned } = internals;
  const evictedIds = new Set<string>();
  let evicted = 0;
  let refetchAfterEviction = 0;
  let staleDropped = 0;
  const forget = (gone: (id: string) => boolean): void => {
    for (const id of evictedIds) if (gone(id)) evictedIds.delete(id);
  };
  const setQueryKey = (queryKey: string): void => {
    if (queryKey !== core.currentKey()) forget((id) => !id.startsWith(`${queryKey}\u0000`));
    core.setQueryKey(queryKey);
  };
  const settled = (outcome: BlockSettleOutcome): BlockSettleOutcome => {
    if (outcome === "stale-dropped") staleDropped += 1;
    return outcome;
  };

  return {
    ...core,
    setQueryKey,
    request(key, epoch) {
      setQueryKey(key.queryKey);
      const accepted = core.request(key, epoch);
      if (accepted && evictedIds.delete(idOf(key))) refetchAfterEviction += 1;
      return accepted;
    },
    resolve: (key, epoch, rows, start, weight) =>
      settled(core.resolve(key, epoch, rows, start, weight)),
    reject: (key, epoch, error) => settled(core.reject(key, epoch, error)),
    clear(queryKey) {
      core.clear(queryKey);
      forget((id) => queryKey === undefined || id.startsWith(`${queryKey}\u0000`));
    },
    evict() {
      const out = core.evict();
      for (const block of out) {
        evictedIds.add(idOf(block.key));
        opts.onEvict?.(block);
      }
      evicted += out.length;
      return out;
    },
    isPinned: (key) => pinned().has(idOf(key)),
    getCounters() {
      let resident = 0;
      let loading = 0;
      let stale = 0;
      let error = 0;
      for (const e of entries.values()) {
        if (isResident(e)) resident += 1;
        if (e.state === "loading") loading += 1;
        else if (e.state === "stale") stale += 1;
        else if (e.state === "error") error += 1;
      }
      return {
        resident,
        loading,
        stale,
        error,
        evicted,
        refetchAfterEviction,
        staleDropped,
      };
    },
  };
};
