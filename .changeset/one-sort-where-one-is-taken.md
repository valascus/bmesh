---
"@bmesh/core": minor
"@bmesh/react": patch
---

Where an adapter declares `sorting.multi: false`, the grid asks it for one sort. A state that has several (`initialState`, `applyState`, a link, a saved view, or the sort of a grid whose adapter is swapped) keeps the first; the others are dropped, and each gives the warning `column-filter-dropped` with the `reason` `"single-sort"`. A saved view reports them in `dropped`. Before, such a state ended in an error of the adapter in place of the rows.

Shift+click, Shift+Enter on a header and `setColumnSortDirection` put the new sort in the place of the old ones.
