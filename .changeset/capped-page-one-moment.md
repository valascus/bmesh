---
"@bmesh/core": patch
---

When a server cuts a page short without `capabilities.maxPageSize`, the grid asks for the rest. If the server counts otherwise by then, a row at the seam was missing, or was there twice and its second place never loaded. The page is now asked for again, at most 3 times. When the list ends in that page, it is complete: a cursor view showed the first rows again after the last one.

When an older page has a row more than once, each place that waits for its row has an id of its own. Two of them could have the same one.

A cursor view that had dropped the blocks above the viewport could stop loading when the user scrolled up: no piece of what was missing started at a known cursor, so nothing was asked for. A request now starts at the first block of the piece that has one.
