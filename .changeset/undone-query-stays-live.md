---
"@bmesh/core": patch
---

A grid with live changes no longer misses new rows after a filter, sort or grouping that is undone before its answer came. The rows stay on screen and are read again once. Without `subscribe` in the adapter an undo still sends no request.
