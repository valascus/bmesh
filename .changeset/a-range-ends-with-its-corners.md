---
"@bmesh/core": patch
"@bmesh/react": patch
---

A cell range, and so a copy, no longer takes rows that nobody picked. When the rows change, the range ends if a row that was not picked is between its corners, even a single one, if a corner is in another group, if the corners swapped order, or if a live change or the user's own save moved a corner past a picked row. It stays when values change, when picked rows leave, and when rows above or below it change. Live, `applyPending()` and `refresh()` go by the same rule; before, `applyPending()` ended a range whenever any row came, went or moved. A drag goes on through all of it.
