---
"@bmesh/core": patch
"@bmesh/react": patch
---

Arrow keys take about a quarter less script time, and no longer get slower with the size of the selection. Moving the focus updates the two rows it concerns and what reads the focused cell; the rest of the grid is not asked.
