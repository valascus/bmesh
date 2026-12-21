---
"@bmesh/core": minor
---

Block-aligned fetching for flat offset views with a total count (master plan §7.3, D-7 amended). Rows are fetched in blocks aligned to the adapter page (`capabilities.pageSize`, default 50); contiguous missing blocks coalesce into one request up to `capabilities.maxPageSize` (default `maxRowsPerRequest`), and a sequential scroll reads ahead to fill one request. Prefetch scales with scroll speed, requests that leave the window are aborted, a fling fetches nothing until it settles, and blocks holding focused, open, editing, draft or keep-on-top rows are never evicted. New options: `blockCache` (policy overrides plus a `retained` predicate) and `requestScheduler` (an app-shared `RequestScheduler`; `destroy` cancels the grid's requests). New optional adapter capabilities: `pageSize` and `maxPageSize`. `createRequestScheduler` gains `startWhenIdle`.
