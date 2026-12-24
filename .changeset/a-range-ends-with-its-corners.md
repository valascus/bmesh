---
"@bmesh/core": patch
"@bmesh/react": patch
---

A cell range no longer stretches over rows that nobody picked. When the rows change, it ends if a live change or the user's own save moved the row of a corner, if that row is in another group now, or if the corners are more than one row further apart. It stays when values change, when rows between the corners leave, when a single row comes in between, and when rows above it change. `applyPending()` goes by the same rule: before, it ended a range whenever any row came, went or moved. A drag goes on through all of it.
