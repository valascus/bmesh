---
"@bmesh/base-ui": patch
"@bmesh/core": patch
---

`<DataGrid>` with `bulkActions` on a grid that selects nothing (`createGrid` without `selection`) no longer
keeps an empty line above the header.
