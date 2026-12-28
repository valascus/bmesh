---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/base-ui": minor
---

The grid asks an adapter only for what it declares. Every way into the query is checked against the columns, against `groupable` and against the capabilities, before anything is sent. Before, a sort or a filter that the adapter never declared was sent, and an adapter that ignored it showed the wrong rows as the answer.

**What to do:** an adapter that sorts, filters, groups or sums has to say so in `capabilities`. To group by an amount or a `custom` column, give it `groupable: true`; `ComputedColumnDef` has it too.

- **Setters** (`setSort`, `setFilter`, `setGroupBy`, `setAggregations`, `setFilterSlot`, `setSearch`, `setParams`) return a `validation` error that names the capability or the field. The grid stays as it is and nothing is requested. `setSort` with two sorts, where the adapter takes one, is refused too; it kept the first before.
- **States** (`initialState`, `applyState`, an entry of the URL) lose each clause that does not fit, and keep the rest. A filter of a column that is gone no longer refuses the whole state. `applyState(state, { onUnknownRef: "error" })` refuses it; `"drop"` is the default now.
- **`setAdapter`** takes an adapter that cannot have all of the query: what does not fit is left out of its one request. It was refused before, or failed. It is still refused when the adapter cannot have what the app restricts: `params`, or a slot other than `user` and `quick:*`. A restriction in `setFilter` may be dropped: move it to the slot `scope`.
- **A filter needs a column.** To filter a server by a field that no column shows, declare one with `hidden: true`.
- Each clause that is left out gives the warning `column-filter-dropped`, now with the `facet` it was in, or a line on the console while nobody listens to `events.warning`.
- **Params** are refused for an adapter that answers from memory, which ignored them.
- The header menu offers a group only for a column that is `groupable`, as the toolbar did, and no filter for a column without a field. `useToolbarModel().search.isAvailable` is new, and `BMeshToolbarSearch` is not there when the adapter cannot search.
- `isGroupable(column)` is new in `@bmesh/core`.
