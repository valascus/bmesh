---
"@bmesh/base-ui": patch
---

The context menu and the filter popover read the direction where their row or column is, as the column menu does. In a right-to-left part of a left-to-right page they were left to right. A right-to-left context menu now opens at the pointer, to its left; it opened a cell's width away.
