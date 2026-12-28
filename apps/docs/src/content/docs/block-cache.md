---
title: Block cache
summary: The pure block cache behind block-aligned fetching — epochs, pinning, LRU, stale marks and eviction that never drops a row the user is working with.
group: internals
order: 32
---

Every grid keeps its rows in a pure, framework-free block cache: no timers, no adapter calls. The grid's
fetch policy decides what to request and when; the cache records block state and enforces the rules. An app
sets its policy, with `createGrid({ blockCache })` and the type `BlockCachePolicy` of `@bmesh/core`. The cache
itself and the block math are engine: [`@bmesh/core/internal`](../internal/) exports them, without a promise.

## Policy

`BlockCachePolicy` has these defaults, exported as `DEFAULT_BLOCK_CACHE_POLICY`:

| Field             | Default | Meaning                                                                                 |
| ----------------- | ------- | --------------------------------------------------------------------------------------- |
| `blockSize`       | 50      | Adapter page alignment; must divide `maxRowsPerRequest`.                                |
| `maxBlocks`       | 100     | Resident blocks per grid, across all scopes.                                            |
| `overscanRows`    | 10      | Rows beyond the window that are pinned too.                                             |
| `prefetchBlocks`  | 1       | Blocks fetched ahead in the scroll direction.                                           |
| `keepAliveBlocks` | 1       | Abort hysteresis around the pinned blocks.                                              |
| `flingVelocity`   | 2000    | Rows per second above which no fetch is issued, until the speed drops below half of it. |
| `settleMs`        | 80      | Time without a scroll event before the velocity decays to 0.                            |
| `maxConcurrent`   | 4       | Per grid; a shared `RequestScheduler` may impose less.                                  |

`resolveBlockCachePolicy(partial, { maxRowsPerRequest })` merges a partial policy over the
defaults and returns a `validation` error for a non-integer or out-of-range field, or a `blockSize`
that does not divide the adapter's `maxRowsPerRequest`. It takes a `ResolveBlockCachePolicyContext`.

```ts
import { resolveBlockCachePolicy } from "@bmesh/core/internal";

const policy = resolveBlockCachePolicy({ maxBlocks: 40 }, { maxRowsPerRequest: 500 });
if (!policy.ok) throw new Error(policy.error.message);
```

## Block math

A block is `[i * blockSize, (i + 1) * blockSize)` in server offsets.

- `blockIndexOf(offset, blockSize)`: the block containing an offset.
- `blockRange(i, blockSize, totalCount?)`: a `BlockRange` (`start`, exclusive `end`), clipped to
  `totalCount` when known.
- `blocksForWindow(input)`: takes a `BlocksForWindowInput` (`first`, `last`, `overscanRows`,
  `blockSize`, `totalCount`) and returns the pinned block indices. A scrollbar jump maps only to the
  target blocks, never to the gap.
- `prefetchBlocks(pinned, direction, n, blockCount?)`: the next `n` blocks in a
  `PrefetchDirection` (`"up"`, `"down"` or `"none"`).
- `keepAliveSet(pinned, n, blockCount?)`: the pinned blocks plus `n` on each side. A request for a
  block outside it is aborted by the fetch policy.

## The cache

`createBlockCache(options)` takes `CreateBlockCacheOptions` (`policy`, `retained`, `getRowId`,
`onEvict`) and returns a `BlockCache`. A `BlockKey` is `(queryKey, scope, blockIndex)`; a
`BlockScope` is `"root"`, a group path key, or `children:${rowId}`. Each `Block` has a
`BlockState` (`missing`, `loading`, `ready`, `stale` or `error`), an `epoch`, `rows`, a `version` and
an LRU tick.

- **Duplicate rule.** `request(key, epoch)` returns `false` (do not fetch) when the block is
  loading at the same or a newer epoch, or ready. Stale, errored, missing and evicted blocks are
  fetched; a request for an evicted block counts as `refetchAfterEviction`, not as a duplicate.
- **No stale response applied.** `resolve` and `reject` return a `BlockSettleOutcome`. They apply
  only while the block is loading at that epoch under the current query key; otherwise the outcome
  is `"stale-dropped"`.
- **Errors stay in their block.** `reject` puts only that block into `error`. An abort is not an
  error: `abort(key)` (or a `reject` with an `aborted` error) returns the block to `missing`, or to
  `stale` when it was revalidating rows.
- **Refresh.** `markAllStale(queryKey)` keeps rows on screen and marks them stale; in-flight
  responses from before the refresh drop. `clear(queryKey?)` is the reset mode.
  `markScopeStale(queryKey, scope)` does the same for one scope only, for example the two groups a
  row moved between (E-41).
- **Pinning and LRU.** `pin(keys)` replaces the pinned set (window plus overscan); `touch(keys)`
  marks blocks as recently projected.
- **Eviction.** Call `evict()` after inserts. It removes least-recently-touched blocks until at most
  `maxBlocks` are resident, and never removes a pinned block, a loading block, or a block holding a
  row for which `retained(rowId)` is true: the focused row, the open row, editing rows and
  keep-on-top rows.
- **lastGood.** When the query key changes (`setQueryKey`, or a request for a new key),
  `displayKey()` keeps returning the previous key, shown dimmed, until the first block of the new key
  resolves. Then the old key's blocks are dropped.
- **Patch map.** `locate(rowId)` returns every resident location of a row in O(1);
  `writeRow(rowId, row)` updates it in place and bumps each block's `version`.
- **Counters.** `getCounters()` returns `BlockCacheCounters`: `resident`, `loading`, `stale`,
  `error`, `evicted`, `refetchAfterEviction` and `staleDropped`.

```ts
import { DEFAULT_BLOCK_CACHE_POLICY } from "@bmesh/core";
import { blocksForWindow, createBlockCache } from "@bmesh/core/internal";

const cache = createBlockCache<Row>({
  policy: DEFAULT_BLOCK_CACHE_POLICY,
  getRowId: (row) => row.id,
  retained: (rowId) => rowId === focusedId || rowId === openId || editing.has(rowId),
});

const pinned = blocksForWindow({ first: 120, last: 160, overscanRows: 10, blockSize: 50 }).map(
  (blockIndex) => ({ queryKey, scope: "root", blockIndex }),
);
cache.pin(pinned);
for (const key of pinned) {
  if (cache.request(key, epoch)) {
    fetchBlock(key).then((rows) => {
      cache.resolve(key, epoch, rows);
      cache.evict();
    });
  }
}
```
