---
"@bmesh/react": patch
---

Tab reaches the controls of an open detail row from its row, and Tab and Shift+Tab leave it. The grid had set `tabindex="-1"` on them, so no key could reach them, and it took the one tab stop away from a grid in a detail row when Tab was pressed there. A `tabindex` of your own in a detail row stays as you wrote it. The cells of the grid are still one tab stop.
