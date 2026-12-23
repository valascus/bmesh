---
"@bmesh/core": patch
"@bmesh/react": patch
---

`getSelectionSummary` is not asked again when a ticked row lands as it was, for instance after a filter that scrolls to the top. The focus of a cell whose row a new query took out of the window goes to a row that can be seen.
