---
"@bmesh/core": minor
"@bmesh/react": minor
---

Search, filter slots, params and computed columns, opt-in: `createGrid({ querySurface: querySurface() })`, or the same option of `useGridApi`. Without it nothing changes and the code is not bundled.

New on the grid api (the setters are an error result without the option): `setSearch` (debounced 250 ms, at once for an adapter in memory), `getSearch`, `flushQuery`, `setFilterSlot`, `getFilterSlots`, `validateFilter`, `setParams`, `getParams` and `setComputedColumns`. Changes of one turn are one request; a change that leaves the query as it is asks for nothing. Exports carry the search, params and computed columns. `useGridSelector` reports `search` and `filterSlots`.

- New `computeColumns()` for `InMemoryAdapter({ computedColumns })`, and `Adapter.local` for adapters that answer from memory.
- A search or params change ends an all-matching selection, as a filter change does. **The scope of an all-matching selection still has the filter only:** add `getSearch()` for a bulk endpoint.
- `canonicalQueryKey`: a filter ANDed or ORed with itself now has the key of that filter.
- React chrome is told about a search or filter that waits for its debounce.
