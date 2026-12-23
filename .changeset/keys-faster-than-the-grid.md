---
"@bmesh/react": patch
---

Keys that come faster than the grid draws are no longer lost. Every arrow key, Page, Home and End goes on from where the last key went, also when that row or column is not drawn yet. Space, Enter, Ctrl+A and Shift with an arrow wait for that cell and act there; they could act on the row that still had the focus. In a grid with many columns the arrow keys reach the columns that are not mounted, in the header as well. Tab pressed during such a move leaves the grid for good.
