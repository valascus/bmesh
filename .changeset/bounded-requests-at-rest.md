---
"@bmesh/core": patch
"@bmesh/react": patch
---

`expandAllGroups`, `collapseAllGroups` and `setGroupExpansion` on a view without `groupBy` no longer send requests: they record the expansion for when the view is grouped. A grid at rest stops asking when an adapter's answers contradict each other, and shows the error with a retry. A sort, filter or group change keeps the scroll position. Cells that change between text, format rules and an app renderer at run time no longer show their text twice.
