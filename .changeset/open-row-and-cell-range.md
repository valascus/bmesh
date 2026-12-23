---
"@bmesh/core": minor
"@bmesh/react": minor
---

The open row follows the server (R-PRO-24, E-125, E-156).

- `openRow: trackOpenRow()` for `createGrid` and `useGridApi` adds `api.events.rowRemoved`: rows that a live patch
  deleted, and the open row when it is no longer in the query or on the server. When a refresh or a query change
  did not read the open row, one request (`aux: "resolve-row"`) asks for it, and its row object is refreshed.
- `useGridSelector(api, (s) => s.openRowId)` hears of a row that is opened or closed at once. It was told with the
  next change of the grid.

Cell ranges (R-PRO-04, E-159).

- A drag to the edge of the body scrolls, at most 20 rows a second, sideways too. Its release ends it wherever the
  pointer is; Escape and a window that loses the focus do as well. It was lost at the edge of the grid.
- Shift+click moves the end of the range.
- A change of the query, `refresh({ mode: "reset" })`, an expansion, an `applyPending()` that moves rows and a hidden
  corner column clear the range. It stayed, between other rows.
- A range is drawn, and counted for the screen reader, also when a corner is outside of the window
  (`RowStateExtras.rowIndexOf`).
