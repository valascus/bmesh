---
"@bmesh/core": minor
"@bmesh/adapter-kit": minor
"@bmesh/react": patch
---

Grouped grids load in blocks at every level. The grid requests only the groups and rows in the window plus the fetch overscan, joins contiguous blocks into one request, and reaches every row of a group: the 500-row cut-off is gone (INV-4).

- `api.expandAllGroups(level?)` and `api.collapseAllGroups(level?)` take constant time. Groups closed afterwards stay closed through refresh and eviction, and changing `groupBy` ends expand-all. `GridState` and the `groupExpansionChange` event gain optional `expansionDefaults` and `collapsedGroups`, present only while a level is expanded by default.
- `refresh()` on a grouped grid keeps its rows on screen, as it does on a flat one. Live patches and adapter invalidations do too.
- Slots that are not loaded are render rows of the new kind `placeholder`. **Code that switches on `RenderRow.kind` must handle it.** A failed block shows the inline retry and is never requested again on its own.
- `Adapter.getGroupChildren` (optional) pages the children of a group. Adapters without it get a scoped `getRows` query, as before. `createLatencyAdapter` forwards it.
- `InMemoryAdapter` pages children instead of attaching them to every group. `groupChildren: "inline"` restores the old response.
- **Changed:** `expandedGroups` is no longer pruned when a group disappears, for example behind a filter: the group is open again when it returns. `setGroupExpansion` now updates the rows and loads the children immediately.
- Rows that appear, disappear or move above the viewport of a grouped grid no longer shift the rows on screen.
