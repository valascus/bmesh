---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/adapter-kit": minor
---

Child (tree) rows. An adapter with `getChildren(parentId, { signal })` (and optionally `childCount(row)`) gets a chevron on parent rows, lazily loaded and cached lines, and loading, error-with-retry and empty status rows. New on the grid api: `toggleChildren`, `retryChildren`, `invalidateRow`, `getChildRowsState`. New render row kind `child` (**code that switches on `RenderRow.kind` must handle it**) and `DataRenderRow.tree`. New message keys `bmesh.tree.*`. `createLatencyAdapter` delays `getChildren`.
