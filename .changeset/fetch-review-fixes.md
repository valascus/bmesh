---
"@bmesh/core": minor
"@bmesh/react": minor
---

Fixes blank, stuck and miscounted grids in block-aligned fetching:

- `refresh()` refetches an empty grid, and rows that disappear and come back load again. A shrinking result shows the server's count and its last rows.
- A failed block no longer hides the loaded rows below it. The missing positions are `PlaceholderRenderRow`s (`kind: "placeholder"`, new type) in `snapshot.rows`, drawn as skeleton lines. Code that switches on `row.kind` should handle the new kind.
- A late reply to an aborted request no longer cancels or fails the newer request. A rejected `getRows` promise is a `network` error with "Try again". A failed first load after `setAdapter`, or after stop and start, shows its error.
- Undoing a sort or filter keeps the total and the rows. Rows of old queries are freed.
- Live inserts, deletes and moves change the loaded rows and the total in place, without emptying the window, and the affected window blocks are fetched again.
- Calling `refresh()` faster than the server answers still updates the grid. A sort or refresh during a scroll is fetched at once. Revalidated blocks appear together, without a repeated row.
- Rows that keep their id but come back with other values are repainted after a refresh, retry, reset or live refetch. Only the changed cells and their rows are notified; identical data renders nothing.
- `api.retry()` covers every block of the failed request.
