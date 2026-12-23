---
"@bmesh/react": patch
---

Vertical scrolling with pinned columns does less per frame. A data row is placed with `inset-block-start` and is no stacking context any more: its pinned panes lie over the cells of all rows. Nothing changes for an app that styles the public row and cell classes; a `position: fixed` element or a `z-index` inside a row now counts within its pane or strip, not within the row.
