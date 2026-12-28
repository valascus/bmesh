---
"@bmesh/core": patch
---

`InMemoryAdapter` wants an id of its own for each row: a text that is not empty, and there once. `setData` throws for other rows, before anything changes: the rows of before stay, and the next good ones work. An adapter that is made with such rows shows the error in the grid until `setData` brings good rows. Before, an id that was there twice left a row that never loaded.
