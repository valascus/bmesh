---
"@bmesh/react": minor
"@bmesh/core": patch
---

`usesClock: true` works: the cells of such a column are written again when the day changes in the time zone of the `clock` option, so a page that is left open says "Overdue" from midnight on. Nothing is requested and the grid does not render. A grid without such a column, or with it hidden, has no timer.
