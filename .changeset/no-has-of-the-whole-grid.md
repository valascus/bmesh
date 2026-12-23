---
"@bmesh/react": patch
"@bmesh/themes": patch
---

The room for chevrons and the reveal of row actions no longer ask `:has()` of the whole grid and of every row: with child rows or row actions that was several milliseconds of each vertical scroll frame. The theme rule for row actions looks for an open menu in the actions cell itself.
