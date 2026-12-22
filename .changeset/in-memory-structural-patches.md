---
"@bmesh/core": minor
---

Structural live patches have a written contract: inserts, deletes and moves are successive steps, each index refers to the list after the patches before it, and a row that only shifts is not a move. `InMemoryAdapter.setData()` now keeps it; before, it mixed old and new places and sent one move per shifted row, which left wrong rows on screen after several changes at once. Its cursors follow their row when rows before it come or go. In development, the grid warns with kind `contradicting-patches`. Adapters of your own that send other indices must change, or call `onInvalidate()`.
