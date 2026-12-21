---
"@bmesh/core": minor
"@bmesh/adapter-kit": minor
---

Add the shared `RequestScheduler` (master plan §7.3, D-8): `createRequestScheduler({ maxConcurrent, fairness })` with priority order `visible > interactive > group-expand > overscan > prefetch > aux`, round-robin by owner (or FIFO), removal of aborted queued tasks without taking a slot, `cancelOwner`, and `SchedulerCancelledError`. `FetchPriority` moves to `fetch/request-scheduler.ts` (still exported from the diagnostics module). `@bmesh/adapter-kit` re-exports the scheduler API.
