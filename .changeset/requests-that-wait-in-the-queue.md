---
"@bmesh/core": patch
---

A request that waited in the request scheduler counts as asked when it reaches the adapter. A live insert or delete that came while it waited was taken for newer than its answer: the count was off by one for about a second, and was then read again for nothing.
