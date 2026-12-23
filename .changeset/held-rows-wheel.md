---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/editing": patch
---

The wheel is no longer pulled back to a cell that was clicked before all columns of its row were drawn. The first row on screen keeps its place when a row above it goes during a quick scroll upwards. A saved row that stays in its place no longer hides another row, or goes missing itself after a filter is changed and changed back.
