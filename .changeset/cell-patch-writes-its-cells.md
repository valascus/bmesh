---
"@bmesh/core": patch
"@bmesh/react": patch
---

A live cell patch re-formats the cells it can change (its field, and columns with a `valueGetter` or `formatValue`) instead of every text cell of the row. `subscribeRow` listeners receive the field after a cell patch, and nothing when anything of the row may be new.
