---
"@bmesh/core": patch
---

The requests of a scroll no longer depend on how long single frames take. The scroll speed is averaged over
about 100 ms, a request that is still ahead of the scroll is never cancelled and sent again, and a fast
scroll near `blockCache.flingVelocity` resumes fetching when the speed drops below half of it or the scroll
stops.
