---
"@bmesh/core": patch
---

A row of a flat list that gets a new id shows it. A live `row-update` or `cell-update` that gives a row another id was dropped before. It is a change of the list now, as it is in a grouped view: the rows are read again once (reason `invalidate`, detail `row id`), and with `deferredLive()` the apply reads them. A row that is ticked, left out of a select-all, or kept on top stays so under its new id. A row object that the app gave a new id shows it too when it is read again.
