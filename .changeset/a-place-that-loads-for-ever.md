---
"@bmesh/core": patch
---

A place of the list does not stay blank any more in three rare cases. Rows with open child or detail rows that load above the window push others into it: those are read now, also when nothing on screen was loaded yet. And a group with cursor pages ends where its last page ends: when a row had come above it unheard, its count left one place at the end that went on loading. With `deferredLive()`, the first page of a query is asked for again when the server cut it short and a row came in both parts, as without that option.
