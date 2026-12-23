---
"@bmesh/core": patch
---

A row of a flat list that gets a new id shows it. A live `row-update` or `cell-update` that gives a row another id was dropped before. It is a change of the list now, as it is in a grouped view: the rows are read again once (reason `invalidate`, detail `row id`), at most once a second for a stream of them, and with `deferredLive()` the apply reads them. While an editor is open on the row, that read waits for its end. A row that is kept on top stays there, and a row object that the app gave a new id shows it when it is read again.

An id should stay the same for as long as the row exists (`getRowId`). For the selection a row with a new id is a new row: its tick is gone, under a select-all it is selected like any other, and no other row gets its mark.
