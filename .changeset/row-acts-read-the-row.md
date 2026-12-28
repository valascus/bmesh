---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
---

A row action of the context menu, of a button of the grid or of `ActionsCell` reads its row again before it runs, also after a yes in a dialog. It ran on a row that had left, or that did not allow it any more; now it does not, and `action-confirm-dismissed` says so (new reason `not-allowed`, new message `bmesh.action.notAllowed`). An act on a row that asks or runs does not start again from a menu that was opened once more. `runRowActionWithConfirm` takes `api` for the same.

When the grid of `useContextMenuState` or `useConfirmDialogState` changes, the open menu and the open question go; the answer is no.
