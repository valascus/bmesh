---
"@bmesh/core": patch
---

With `deferredLive()` and no count, the last place on screen does not stay empty until the next scroll, when an apply took a loaded row away and the pages behind it no longer fit. The rows are read again as one newer list, once.
