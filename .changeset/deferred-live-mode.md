---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/themes": minor
---

Deferred live mode, opt-in: `createGrid({ live: deferredLive() })`, or the same option of `useGridApi`. Live patches and invalidations wait; rows on screen keep their place and values until the app calls `api.applyPending()`. `snapshot.live` (`{ mode, stale, pendingCount, staleSince, reason }`) says whether the list is out of date and how many changes wait. `applyPending()` resolves with the `changedRowIds`, which get the class `bmesh-row-changed` for 8 seconds (`changedHighlight`). Without the option live patches apply at once, as before, and the code is not bundled.

New on the grid api: `applyPending`, `markStale` and `setLiveMode` (an error result, or a warning in development, without the option), and `highlight(ids, className, { ttlMs })`. `refresh()` and `invalidate()` drop what waits once their answer has landed, because it contains it. `renderBanner` of `<BMesh>` receives the real live state: `live.pending` is now `live.pendingCount`, and `live.mode` is `apply` or `defer`. New theme tokens `--bmesh-row-changed-bg` and `--bmesh-row-changed-accent`.
