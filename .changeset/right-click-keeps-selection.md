---
"@bmesh/react": patch
---

`handleRowContextMenu` and `handleCellContextMenu` follow `interaction.contextMenuSelection` and `isRowSelectable`. Before, a right-click on a row that was not selected always replaced the selection: in rows of an app's own markup, and in the grid itself inside something that a cell draws elsewhere, such as an open popover.
