---
"@bmesh/core": minor
"@bmesh/react": minor
---

Search, filter slots, params and computed columns, opt-in: `createGrid({ querySurface: querySurface() })`, or the same option of `useGridApi`. Without it nothing changes and the code is not bundled.

New on the grid api (the setters are an error result without the option): `setSearch` (debounced 250 ms, at once for an adapter in memory), `getSearch`, `flushQuery`, `setFilterSlot`, `getFilterSlots`, `validateFilter`, `setParams`, `getParams` and `setComputedColumns`. Changes of one turn are one request; a change that leaves the query as it is asks for nothing. Exports carry the search, params and computed columns. `useGridSelector` reports `search` and `filterSlots`.

- New `computeColumns()` for `InMemoryAdapter({ computedColumns })`, and `Adapter.local` for adapters that answer from memory.
- A select-all or a ticked group ends when the search or the params change, whatever the selection policy, and one in a saved state is not restored then: `events.selectionNarrowed` with the reason `search-or-params`. **While the adapter runs a search of its own, or params are set, `selectAllMatching()`, `toggleGroupSelection()` and `setSelection` with either return an error**; `canSelectAllMatching(api)` tells beforehand, the banner context has `cannotSelectAllReason`, and Ctrl+A takes the loaded rows. Rows ticked one by one stay ticked, counted and exported.
- `refresh()` sends a search or filter that still waits along: one request instead of two.
- New `SearchCapabilities.ignoresCase`: the grid does not ask again for "ACME" after "acme".
- `canonicalQueryKey`: a filter ANDed or ORed with itself now has the key of that filter.
- React chrome is told about a search or filter that waits for its debounce.
- **Fix:** money and number columns filter by amount in memory (`evaluateFilter`): "9.00" is no longer more than "50.00".
- **Fix:** an invalid `Date` in a filter is a `validation` error instead of an exception, and column ids with `:` or `,` cannot make two sorts one query key.
