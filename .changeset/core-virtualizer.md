---
"@bmesh/core": minor
---

Add `createVirtualizer`, a pure vertical virtualizer: Fenwick-tree row offsets (O(1) for uniform rows, O(log n) with overrides), a paged-offset scaled scroll domain above 10,000,000 px (local moves 1:1, long jumps proportional, both ends exact; 2,000,000 rows at 32 px supported) and scroll anchoring (`captureAnchor`/`restoreAnchor`) for density changes, height corrections, insertions and total shrink. Also adds `createHeightModel` for measured row heights. Not wired into `createGrid` yet.
