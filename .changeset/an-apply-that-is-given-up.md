---
"@bmesh/core": patch
---

`applyPending()` ends with an error when the adapter gives up the only page that it asked for. It never ended before, and another call did nothing. What waits goes on waiting, and the next call reads again.
