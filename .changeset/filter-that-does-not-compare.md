---
"@bmesh/core": patch
---

`InMemoryAdapter`: a comparison (`gt`, `gte`, `lt`, `lte`, `between`) with a value that does not compare with the column, such as "1,000" for an amount, matches no row. `gte` and `lte` matched every row.
