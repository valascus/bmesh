---
"@bmesh/core": patch
"@bmesh/react": patch
---

`applyState` opens the groups of a state also when the grouping changes with it. Before, they were dropped, so a link, a reload or Back with `useUrlState` showed the groups closed. A patch that changes `groupBy` alone still closes the open groups.
