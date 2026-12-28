---
"@bmesh/core": patch
---

An open detail row keeps its measured height when the list is read again: after a sort, a filter, another grouping, a live change of a list with groups and `refresh({ mode: "reset" })`. It fell back to the estimate of 96 px, and the next rows covered its content for good. When one detail row grows by what another one loses, the rows between them move.
