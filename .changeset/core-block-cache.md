---
"@bmesh/core": minor
---

Add the pure block cache (`createBlockCache`) and its policy: `DEFAULT_BLOCK_CACHE_POLICY`, `resolveBlockCachePolicy` (validates that `blockSize` divides the adapter's `maxRowsPerRequest`) and the block math helpers `blockIndexOf`, `blockRange`, `blocksForWindow`, `prefetchBlocks` and `keepAliveSet`. Blocks are keyed by `(queryKey, scope, blockIndex)` and carry an epoch (late responses are `stale-dropped`), state, rows and a version. The cache applies the duplicate-fetch rule, scopes errors to their block, treats aborts as non-errors, marks blocks stale on refresh, pins and LRU-touches blocks, and evicts down to `maxBlocks` without ever dropping a pinned block or a row the `retained` predicate protects. It also keeps the previous query's rows as `lastGood` until the new key's first block lands, keeps an O(1) row patch map (`locate`, `writeRow`) and exposes counters, including `refetchAfterEviction`. Nothing in the grid uses it yet.
