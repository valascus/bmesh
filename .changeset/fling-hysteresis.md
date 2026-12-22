---
"@bmesh/core": patch
---

A fast scroll near the fetch limit (`blockCache.flingVelocity`) sends the same number of requests however
long single frames take: fetching resumes when the speed drops below half of the limit or the scroll stops.
