---
"@bmesh/core": patch
---

An approximate count that is too low no longer hides rows. The list goes on past the estimate, one block at a time, until its last row is found, and the total and select-all numbers are never less than the rows that are loaded.
