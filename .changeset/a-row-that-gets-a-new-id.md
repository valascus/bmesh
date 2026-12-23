---
"@bmesh/core": patch
---

A row of a flat list that gets a new id shows it, in its place and without a request. That holds for a live `row-update` or `cell-update` that brings another id, which was dropped before, and for a row object that the app gave a new id and that is read again. For what goes by ids it is another row: the old id leaves the selection. An id that another loaded row has already is refused, as before.
