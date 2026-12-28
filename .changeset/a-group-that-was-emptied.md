---
"@bmesh/core": patch
---

A refresh shows the new subgroups of an open group again when pushes had said before that each of its loaded subgroups is empty. They stayed away until `refresh({ mode: "reset" })`. It costs a request only when the counts say that rows are missing, and at most four.
