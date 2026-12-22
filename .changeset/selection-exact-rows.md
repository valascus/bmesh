---
"@bmesh/core": minor
"@bmesh/adapter-server": minor
"@bmesh/adapter-kit": minor
---

`materialiseSelection` gives exactly the selected rows or an error: a row that is deleted or inserted between two of its pages no longer takes another one with it, and only rows that the server does not have are pruned. It is an error while a Shift-range is being read, like an export of the selection.

**A saved select-all is restored only over the data it was made on.** Give your adapter the new `sourceId` to have it back after a reload; without it, and for states of earlier releases, only ticked ids come back and `selectionNarrowed` says `reason: "other-source"`.

A selection count is no longer called exact after a live patch that may have changed it.

Ticking a row that the filter of a select-all hides, or that is not loaded, is no longer lost: its id is recorded, and the action, the export and the server payload get it. A row on screen that a live patch moved out of the filter, and a pinned row that is no row of the query, no longer look selected under a select-all.
