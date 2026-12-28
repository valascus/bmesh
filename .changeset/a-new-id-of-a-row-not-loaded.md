---
"@bmesh/core": patch
"@bmesh/react": patch
---

A live `cell-update` that gives another id to a ticked row that is not loaded takes its tick away, as a `row-update` does. The tick stayed under the old id, and the next row that got that id had it. `events.selectionNarrowed` says which row it was, with the new `reason: "new-id"`. A `getRowId` that throws for the row that is made up to find out does not stop the push.
