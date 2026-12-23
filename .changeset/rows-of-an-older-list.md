---
"@bmesh/core": patch
---

With `deferredLive()`, a scroll to rows or groups from before the last refresh no longer leaves them on screen, some places off, when the adapter gives up the page that would replace them (an outdated cursor). The grid reads the rows on screen as a newer list, once for each thing that the user does (a scroll, another size, a group that opens or closes), and marks the list as out of date. An adapter that gives up the same page every time was asked for it without end.
