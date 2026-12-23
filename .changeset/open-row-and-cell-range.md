---
"@bmesh/core": minor
"@bmesh/react": minor
---

The open row follows the server (R-PRO-24, E-125, E-156).

- `openRow: trackOpenRow()` for `createGrid` and `useGridApi` adds `api.events.rowRemoved`: rows that a live patch
  deleted, and the open row when it is no longer in the query or on the server. When a refresh, an `invalidate()` or
  a query change did not read the open row, one request (`aux: "resolve-row"`) asks for it, and its row object is
  refreshed.
- `useGridSelector(api, (s) => s.openRowId)` hears of a row that is opened or closed at once. It was told with the
  next change of the grid.

Cell ranges (R-PRO-04, E-159).

- A drag ends wherever the pointer is released; Escape and a window that loses the focus end it as well. It was lost
  at the edge of the grid. With `copier: cellCopy()` it scrolls at the edge, at most 20 rows a second, sideways too.
- The press sets the range, it was the release. Shift+click moves the end of the range. The right button leaves the
  range alone; it collapsed it.
- A change of the query, `refresh({ mode: "reset" })`, an expansion, an `applyPending()` that moves rows, and a corner
  whose row or column goes away clear the range. It stayed, between other rows.
- A range is drawn, and counted for the screen reader, also when a corner is outside of the window. The blocks of its
  corners stay in the cache.
- **One copy is of one moment.** After a refresh `cellCopy()` and `readCells` read the rows of the range again that
  the refresh did not. They mixed old rows with new ones.
