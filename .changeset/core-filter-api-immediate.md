---
"@bmesh/core": patch
"@bmesh/react": patch
---

`setFilter`, `setColumnFilter` and `clearAllColumnFilters` commit immediately again: an API call is never debounced, so `exportData`, `selectAllMatching` and `getEffectiveFilter` called in the same tick see the new filter. Pass `{ debounce: true }` (new `FilterChangeOptions`) for input-driven changes; it waits `filterDebounceMs` (default 150). The React column-filter editors (`setModel`, `useColumnFilter`) use it. `exportData`, `selectAllMatching`, an all-matching `setSelection` and `getEffectiveFilter` flush a pending debounced change first. Also: reordering the children of an `and`/`or` filter no longer breaks an all-matching selection, and a sort `nulls`, group `direction` or aggregation `by` change now emits its change event.
