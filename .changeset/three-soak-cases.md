---
"@bmesh/core": patch
---

Three rare cases of the row fetching. Children that come inline with their group load when reading the list of groups fails, instead of staying in the loading state. A refresh that waited no longer runs after `applyPending()` has read everything. Sorting past the end of a list with an estimated count goes to its last row, not to the one before it.
