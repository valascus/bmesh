---
"@bmesh/core": minor
"@bmesh/react": minor
---

`api.refresh({ mode, selection })` (D-27). The default `revalidate` keeps rows on screen, marks every cached block stale, refetches the window first and off-window blocks only when they scroll back into view (`stale-revalidate`); expansion, focus and scroll are kept. `reset` clears the cache and scrolls to the top; `selection: "clear"` clears the selection. `refetch()` is deprecated and is now an alias of `refresh({ mode: "reset" })`. New type `RefreshOptions`.

Errors are scoped to blocks (INV-15). `api.retry()` re-requests the errored blocks of the visible window; blocks are never retried automatically. The grid-level `error` state applies only when every visible block failed with nothing on screen; otherwise `queryState.blockError` carries the error and `<BMesh>` shows an inline "Try again" row (through `renderError` with `hasRows: true`). The React state-row retry calls `api.retry()`, and the row and toolbar action `refresh` calls `api.refresh()`.
