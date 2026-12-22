---
"@bmesh/core": patch
---

A live `cell-update` or `row-update` now shows at once in every copy of the row: in an open group, in the rows that stay on screen while a new query or a reset loads, and in rows kept for an undone query change. Before, a grouped view showed the old value until the groups had been read again, and rows left on screen showed it until the new rows came. A grouped view is still read again after a live change, since its order, groups and totals are the adapter's.
