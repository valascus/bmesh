---
"@bmesh/core": patch
---

With `deferredLive()`, a scroll to rows from before the last refresh no longer leaves them on screen, some places off, when the adapter gives up the page that would replace them (an outdated cursor). The grid reads the rows on screen once, as a newer list, and marks the list as out of date.
