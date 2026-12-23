---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
"@bmesh/editing": minor
---

`interaction.isRowLocked` works. `useCellEditing` asks it, so it is said once: no cell of such a row opens, and `editRejected` has the reason `row-locked`. The option `isRowLocked` of the session stays; with both, a row is locked when one of them says so. An app that gave the option to the grid alone gets locked cells now.

New for row actions: `unlessRowLocked(action, reason)` makes an action unavailable on a locked row, `RowAction.disabledReason` says why any action is disabled, and `renderCell: renderRowActions` on the actions column draws buttons that say it and that the arrow keys reach. `BMeshContextMenu` says it too. When the lock comes after the choice, the reason is shown at the row and announced, and the warning `action-failed` has the reason `row-locked` (new) and your text. `isRowLocked(api, row)` is for your own controls. Bulk actions and the selection do not ask the option.
