---
"@bmesh/core": patch
---

When a server cuts a page short without `capabilities.maxPageSize`, the grid asks for the rest. If the server counts otherwise by then, a row at the seam was missing, or was there twice and its second place never loaded. The page is now asked for again, at most 3 times.
