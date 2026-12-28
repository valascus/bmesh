---
"@bmesh/core": patch
"@bmesh/react": patch
---

A live `cell-update` that gives another id to a ticked row that is not loaded takes its tick away, as a `row-update` does. The tick stayed under the old id, and the next row that got that id had it. `events.selectionNarrowed` says which row it was, with the new `reason: "new-id"`. The event also names a row that was left out of a select-all and is in it with its new id. A `getRowId` that cannot read a copy of a row, or throws for it, changes no mark.
