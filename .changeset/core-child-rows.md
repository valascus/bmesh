---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/adapter-kit": minor
---

Child (tree) rows, opt-in: `createGrid({ childRows: childRows() })`, or the same option of `useGridApi`, with an adapter that has `getChildren(parentId, { signal })` (and optionally `childCount(row)`). Parent rows get a chevron, lazily loaded and cached lines, and loading, error-with-retry and empty status rows. Requests for lines use the grid's request scheduler and follow its rules for aborts, refreshes and errors. Without the option nothing changes and the code is not bundled in core.

The `rowId` of a line is `getChildRowId(parentRowId, lineId)` (exported), so ids of lines may repeat ids of rows or of other parents' lines.

New on the grid api: `toggleChildren`, `retryChildren`, `invalidateRow` (an error result without the option) and `getChildRowsState`. New render row kind `child` (**TypeScript code that switches exhaustively on `RenderRow.kind` must handle it**) and `DataRenderRow.tree`. New message keys `bmesh.tree.*`. `createLatencyAdapter` delays `getChildren`.
