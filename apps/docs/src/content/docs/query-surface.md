---
title: Search, filter slots and computed columns
summary: Quick search with a debounce in core, named filter slots, query parameters and columns the server computes. One change of the query is one request.
group: guides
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
is asks for nothing. An immediate change takes a search that still waits along in its request.

## Search

```tsx
<input type="search" onChange={(e) => api.setSearch(e.target.value)} />
```

- `setSearch(text)` waits until the text has not changed for 250 ms. An adapter that answers from
  memory (`Adapter.local`, as `InMemoryAdapter`) is searched at once. If your app debounces the input
  itself, use `searchDebounceMs: 0`.
- `flushQuery()` sends what waits now, for example on Enter.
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
example `{ viewMode: 2 }`), and `getParams()` returns them. `InMemoryAdapter` ignores them.

## Computed columns

```ts
api.setComputedColumns([
  { id: "fee", header: "Fee", expression: "amount * 0.01", dataType: "currency" },
]);
```

The server evaluates the expression; the grid does not read it. The adapter must declare
`capabilities.computedColumns` and return the value on each row, under the column id. A
`ComputedColumnDef` becomes a column like any other: it can be sorted, filtered, grouped, searched and
exported, and an overlay with its id can format it.

- The call replaces all computed columns, also those of the adapter's own schema. A column that a
  sort, filter, group or slot uses cannot be removed, nor one that has an overlay: the call returns an
  error and changes nothing.
- The grid requests the computed columns that are visible or used by the query. Showing another one is
  one request. Hiding one is none; it leaves the query with the next change.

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

It gets a `RowSource` (the rows and columns of the adapter) and returns one with the computed values in it.

## Selecting all rows during a search

A search, params or filter change ends an all-matching selection. The scope of a new one holds the
filter only: under a search that the adapter runs itself (`Query.search`), add `getSearch()` to what you
send to a bulk endpoint, or it acts on more rows than the user sees.

In React, `useGridSelector((s) => s.search)` and `(s) => s.filterSlots` follow the search and the slots.
