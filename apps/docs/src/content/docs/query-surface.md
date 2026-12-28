---
title: Search, filter slots and computed columns
summary: Quick search with a debounce in core, named filter slots, query parameters and columns the server computes. One change of the query is one request.
group: features
order: 8
---

Search, filter slots, parameters and computed columns are off by default. To turn them on, pass
`querySurface()` to the grid:

```tsx
import { createGrid, querySurface } from "@bmesh/core";

const grid = createGrid({ adapter, getRowId, querySurface: querySurface() });
// In React, the same option:
const api = useGridApi({ adapter, getRowId, querySurface: querySurface() });
```

Without the option the setters return an error and the code is not in your bundle. The option is read
once, when the grid is created. `querySurface()` returns a `QuerySurfaceModel` and takes
`QuerySurfaceOptions`: `searchDebounceMs`, and `filterSlots`, `params` and `computedColumns` for what
the first request already has. The methods below are the `QuerySurfaceApi` part of the grid api.

**When the grid asks.** Changes made in one turn are one request. A change that leaves the query as it
is asks for nothing: setting an equal value again keeps the objects that the getters return and tells
no one, so an effect may set a slot with every render. An immediate change takes a search that still
waits along in its request, and so does `refresh()`: one request, with the new search.

## The scroll position

Another query starts at its top: after a change of the sort, the filters, the search, the groups or the
params, by the user, the api or a view, the grid scrolls to 0 when it asks for the first rows. Until they
are there, the rows of the query before stay where they are on screen. To leave the scroll position
alone, pass `scrollOnQueryChange: "keep"` (default `"top"`) to `createGrid` or `useGridApi`.

Either way the place is kept by a refresh, by `applyPending()`, by the first query of a grid, by other
aggregations or computed columns of the same rows, and by a change that is undone in the same task.

## Search

```tsx
<input type="search" onChange={(e) => api.setSearch(e.target.value)} />
```

- `setSearch(text)` waits until the text has not changed for 250 ms. An adapter that answers from
  memory (`Adapter.local`, as `InMemoryAdapter`) is searched at once. If your app debounces the input
  itself, use `searchDebounceMs: 0`.
- `flushQuery()` sends what waits now, for example on Enter.
- "ACME" after "acme" is the same search if the adapter declares `capabilities.search.ignoresCase`, as
  `InMemoryAdapter` and a server adapter do. Otherwise it is one more request.
- The text is trimmed, and empty text ends the search. `getSearch()` returns the search as last set,
  with the fields it looks in, as a `SearchSpec`.
- Text, custom and progress columns are searched, and any column with a `searchText`, visible or not.
  `searchText: false` leaves a column out. Hiding or showing a column never changes the search.
- An adapter with `capabilities.search` gets `Query.search`. For any other the grid adds `contains`
  filters on the fields that support them, and `setSearch` returns an error if there are none. Whether
  those match upper and lower case alike is up to the server.
- The search is not part of `getState()` or a view, and applying one keeps it.

## Filter slots

```ts
api.setFilterSlot("scope", entityFilter);
api.setFilterSlot("quick:open", {
  kind: "predicate",
  predicate: { field: "status", op: "eq", value: "open" },
});
api.setFilterSlot("quick:open", undefined); // clears it
```

Each part of the page sets its own slot (`scope`, `user`, `quick:<name>`) and need not know the others.
The grid ANDs them with each other, with `setFilter` and with the column filters; `getEffectiveFilter()`
returns the result, and `getFilterSlots()` the slots (`FilterSlots`). A filter builder that sends every
keystroke passes `{ debounce: true }`. A filter the adapter cannot evaluate is refused, by
`setFilterSlot` and by `validateFilter(filter)`; a field needs a column, which may be hidden. Slots are
not saved in `getState()` or in a view yet.

`setParams(params)` replaces the parameters that shape the query beside the filter (`QueryParams`, for
example `{ viewMode: 2 }`) with a copy, and `getParams()` returns them. An adapter that answers from the rows in memory,
such as `InMemoryAdapter`, cannot use them: `setParams` returns a `validation` error. `params` in the options are in the
first request already, as if `setParams` was called before it; for such an adapter `createGrid` throws.

**What the app restricts is never dropped.** `params`, and every slot but `user` and `quick:*`, say which rows there are.
When an adapter cannot have one of them, `setAdapter` returns a `validation` error and changes nothing, and `createGrid`
throws. The filter of `setFilter`, the slots `user` and `quick:*` and the search are the user's: a swap leaves out what
does not fit, and `events.warning` names it. So put a restriction in `scope`, not in `setFilter`, and check it on the
server as well.

## Computed columns

```ts
api.setComputedColumns([
  { id: "fee", header: "Fee", expression: "amount * 0.01", dataType: "currency" },
]);
```

The server evaluates the expression; the grid does not read it. The adapter must declare
`capabilities.computedColumns` and return the value on each row, under the column id. A
`ComputedColumnDef` becomes a column like any other: it can be sorted, filtered, grouped, searched and
exported, and an overlay with its id can format it. To group by one that is an amount or `custom`, give it
`groupable: true`.

- The call replaces all computed columns, also those of the adapter's own schema. A column that a
  sort, filter, group, aggregation or slot uses cannot be removed, nor one that has an overlay, and
  a filtered column cannot get a type that its filter does not fit: the call returns an error and
  changes nothing.
- The grid requests the computed columns that are visible or used by the query. Showing another one is
  one request. Hiding one is none; it leaves the query the next time rows are fetched for another
  reason.

To let `InMemoryAdapter` evaluate them, give it a `ColumnComputer`:

```ts
import { computeColumns, formatDecimal, InMemoryAdapter, parseDecimal } from "@bmesh/core";

const adapter = new InMemoryAdapter({
  rows,
  columns,
  getRowId,
  computedColumns: computeColumns((column, row) => {
    const amount = parseDecimal(row.amount); // money: a decimal string, never a float
    return amount.ok ? formatDecimal(amount.value.minor, amount.value.scale + 2) : null;
  }),
});
```

The function depends on the column and the row only. If it throws for a row, that cell is empty and the
first error is logged in development.

A `ColumnComputer` gets a `RowSource` (the rows and columns of the adapter) and returns one with the computed values in it.

## Selecting rows during a search

A select-all and a ticked group stand for every row that the filter matches, loaded or not. While the
adapter runs a search of its own, or while params are set, that would be more rows than the user sees. So
`selectAllMatching()`, `setSelection()` and `toggleGroupSelection()` return an error for them then, and
`canSelectAllMatching(api)` says so beforehand. The select-all banner does not offer it, and Ctrl+A takes the loaded rows.

- A select-all or a ticked group that is there when the search or the params change ends, whatever the
  selection policy says. The same goes for one in a saved state. `events.selectionNarrowed` reports it with the reason
  `search-or-params`.
- Rows ticked one by one, or with a Shift-range, stay ticked, also when the search or the params hide
  them. They are counted, and actions and exports get them.
- A search that the grid turned into filters (an adapter without a search) is part of the filter:
  selecting all works.
- Another expression for a computed column that the filter uses is another filter.

In React, `useGridSelector((s) => s.search)` and `(s) => s.filterSlots` follow the search and the slots.
