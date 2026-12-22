---
"@bmesh/react": patch
---

In grouped views the focused row (a data row or a group row) stays mounted and focused when it scrolls
out of the window, collapsing its group moves the focus to the group row, and arrow keys wait for rows
that are still loading instead of passing over them. Text of a cell stays clipped when app CSS enlarges
the font of a column or of a row state.
