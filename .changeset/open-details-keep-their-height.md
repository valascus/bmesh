---
"@bmesh/core": patch
---

An open detail row keeps its measured height after a live change of a list with groups and after `refresh({ mode: "reset" })`. It fell back to the estimate of 96 px, and the next rows covered its content. When one detail row grows by what another one loses, the rows between them move.
