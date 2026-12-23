---
"@bmesh/react": minor
"@bmesh/base-ui": minor
---

A bulk action with `requiresConfirm` asks before it runs. Before, it ran at once. Pass `requestConfirm` to `BMeshToolbar`, as to `BMesh` for the row actions, e.g. `useConfirmDialogState(api).request`; without it the action still runs at once. `BMeshConfirmDialog` says how many rows it is about, only as certain as the number is, and keeps it true while it is open. It also speaks the language of the grid now when the hook got the `api`; before, its title and buttons were always English.

New in `@bmesh/react`: `runBulkActionWithConfirm`, for a control outside the toolbar.
