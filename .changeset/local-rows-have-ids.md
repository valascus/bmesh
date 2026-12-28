---
"@bmesh/core": patch
---

`InMemoryAdapter` wants an id of its own for each row: a text that is not empty, and there once. `setData` throws for other rows, before anything changes: the rows of before stay, and the next good ones work. An adapter that is made with such rows shows the error in the grid until `setData` brings good rows. Before, an id that was there twice left a row that never loaded.

Local rows that are grouped by a `Date` column are in one group when their dates are equal. Before, each `Date` object was a group of its own, and all but one of them never loaded.
