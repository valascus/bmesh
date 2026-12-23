---
"@bmesh/core": patch
---

With `deferredLive()`, `applyPending()` followed by a scroll no longer ends before a page of it is in the list. The list was marked as out of date again soon after, with nothing waiting, and its rows were read once more.
