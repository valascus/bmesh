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
