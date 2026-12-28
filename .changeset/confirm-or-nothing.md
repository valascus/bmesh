---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
---

A row or bulk action with `requiresConfirm` no longer runs without a `requestConfirm`; before, it ran at once. Pass it to `BMesh` and `BMeshContextMenu` (or `ActionsCell`) for row actions and to `BMeshToolbar` for bulk actions, e.g. `useConfirmDialogState(api).request` with `BMeshConfirmDialog`. The console says so when one is missing. To run an action without asking, remove `requiresConfirm`. A bulk `requestConfirm` that throws is a no, as one that rejects.
