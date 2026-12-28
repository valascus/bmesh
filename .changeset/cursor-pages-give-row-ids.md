---
"@bmesh/core": patch
---

`InMemoryAdapter` with cursor pages answers `getRowIds`. Before, a Shift-click over rows that were not loaded gave an error.
