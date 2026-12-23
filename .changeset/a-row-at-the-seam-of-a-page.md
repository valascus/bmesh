---
"@bmesh/core": patch
---

When a server cuts a page short and a row moves between its two parts, that row was in both, and one of its two places loaded until the next refresh. The page is read again now, as it was already when the count of the server changed.
