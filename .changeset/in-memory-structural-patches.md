---
"@bmesh/core": minor
---

Structural live patches have a written contract: inserts, deletes and moves are successive steps, each index refers to the list after the patches before it, and a row that only shifts is not a move. `InMemoryAdapter.setData()` now keeps it; before, it mixed old and new places and sent one move per shifted row, which left wrong rows on screen after several changes at once. Its cursors are places: they follow every change, also when their own row is deleted or moved, and give an error with an invalidate when they cannot. When very many rows of a large list change their order at once, `setData()` sends an invalidate. Requests that the grid makes next to its view (`reason.kind: "aux"`) no longer change the view that live patches are about. In development, the grid warns with kind `contradicting-patches`. Adapters of your own that send other indices must change, or call `onInvalidate()`.

`PatchObserver.onPatches` takes the query that the indices are about as a second argument. A grid that shows another query by now, such as after a sort that was taken back before its answer, reads its rows again; it placed rows in the wrong order before. `setData()` with more than about 100,000 new or deleted rows no longer throws, and ids that are there twice lead to an invalidate. The page of an outdated cursor is given up (`aborted`) instead of an error.
