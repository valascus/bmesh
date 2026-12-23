---
"@bmesh/react": patch
---

`useGridApi` passes `requestScheduler` and `blockCache` on to the grid. They were ignored: grids that shared a scheduler did not share its limit, and the block size and number of blocks were the defaults.
