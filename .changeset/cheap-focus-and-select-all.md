---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/themes": minor
---

Faster select-all and arrow keys. Selecting rows writes the row elements only, and an arrow-key move inside the window makes no React commit and no forced layout.

**For themes and tests:** the cells of a selected row no longer carry the class `bmesh-cell-selected` or `aria-selected`. The row has both `bmesh-row-selected` and `aria-selected`, as before. `aria-selected` stays on the focused cell of a selected row and on the cells of a range.

- Instead of `.bmesh-cell-selected` use `.bmesh-row-selected .bmesh-cell`. A rule that names every cell makes the browser style every cell again on select-all: where it can, a theme should paint the row or its panes (`.bmesh-row-selected > .bmesh-pane` and `.bmesh-row-selected > .bmesh-row-main > .bmesh-row-inner`).
- The light and dark themes paint the tint of selected cells once per pane, with the same colors.
- The structural custom properties `--bmesh-row-selected` and `--bmesh-cell-selected` are gone; nothing read them.

`focusCell` has an internal third parameter for a renderer that has moved the DOM focus itself.
