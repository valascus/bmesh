# Query surface: search, filter slots, computed columns, and the values of a column

Status: Accepted (2026-12-23, phase P7). Amends ADR-0008 (computed columns) and ADR-0009 (sorting and filtering by field values). Source: the master plan D-16, D-17, D-23, D-24, D-29, §7.10, §7.11, §7.15, D-P7-a1 to a17. The output of values (copy and export) is built in phase P8, stream d.

The first grid had one filter. A quick filter of the page, the filter of a column, the limits of a user's role and a search all had to be put together by the app, and taken apart again when one of them changed. Whoever forgot one showed rows that should not be there. And a cell that was drawn by the app sorted, searched and exported by the raw field, not by the figure in it.

## Decision

### The query has named parts

- **Filter slots.** `setFilterSlot(name, filter)` writes one of `scope`, `view`, `user`, `search` or `quick:<name>`; the grid joins them with "and". A slot is replaced or cleared alone. `scope` is what the page allows at all: no view holds it, no "clear filters" removes it, and it never counts as a filter of the user.
- **Search** is a part of its own. An adapter that can search gets text and columns (`Query.search`). For any other the grid makes a filter of it, over the columns that can be searched, hidden ones too. Typing waits 250 ms for a remote adapter and not at all for one in memory; everything an app calls is sent at once and takes what waits along.
- **Params** go to the server as they are, for what no filter can say.
- Several changes in one frame are one request. The key of a query is made of its parts in a fixed order, so the same question asked in another way is the same question.

### Computed columns are columns

- The definitions can be replaced while the grid lives (`setComputedColumns`). The query carries those that are visible or used by a filter, a sort, a group or the scope of a selection: a server that is not told of a column it is asked to filter by finds nothing.
- Showing a computed column asks once. Hiding one never asks.

### A column has values for each use

- `sortValue`, `filterValue`, `searchText`, `copyValue` and `exportValue` say what a column is for each use; `serverKey` what the server calls it. `valueGetter` is for the screen alone. A derived column without a `serverKey` cannot be sorted or filtered on a remote adapter, and says so.
- Amounts compare as decimals, never as text or floats. **A value that does not compare with its column matches no `gt`, `gte`, `lt`, `lte` or `between`** (T-QS-22): "1,000" in an amount finds nothing rather than everything.
- Empty values come last in both directions. An adapter that cannot do that says so (`sorting.nulls`).

### It is an option

`querySurface()` turns on search, slots, params and computed columns. Without it their methods return an error that names the option, and a grid does not carry the code (council budgets r4).

## Rejected

- **One filter, put together by the app**: the start of the problem.
- **Search as a filter only**: a server with a real text search could not use it, and a selection could not tell the two apart.
- **Search in the app only**: each page would do its own waiting, its own columns and its own mistakes.
- **Computed columns fixed at creation**: saved views bring their own.

## Consequences

- While a search that the server does itself or params are in force, "select all" is refused: the scope of a selection cannot hold them yet, and a select-all would take rows the user does not see. Bringing them into the scope adds to the contract of an adapter and is for the council.
- `getEffectiveFilter()` commits a search that waits. A listener that calls it on every change ends the waiting.
- In memory, a column that is drawn by the app now sorts and filters by `sortValue` and `filterValue`, where it used the raw field before.

## Note, 2026-12-28

The slots `user` and `quick:*` and the search are the user's: what a new adapter cannot have of them is left out at the swap and named. `params` and every other slot are restrictions of the app: they are never dropped. A swap that cannot have one is refused, and in the options of the grid it throws. `setParams` is refused for an adapter that answers from memory. `setFilter` may ask a server for each operator that it declares, whatever the type of the column; slots go by the type too, as before. `ComputedColumnDef` has `groupable`.

## Amendment 2026-12-28: one reading of a value

`values/read-value.ts` reads a value by the type of its column. The filter, the sort, `min` and `max` of the in-memory adapter use it, and a cell reads a date with the same function.

- **An amount** is a JS number where that is exact (at most 15 digits), and else minor units with a scale. Two amounts are told apart by their closest numbers first and by all digits only when those are the same, so plain numbers cost nothing more.
- **A date** is one number: the day that the cell shows, and the ms that have passed in that day. A day filter compares the first part, a sort all of it. When the clock goes back, the second 01:30 comes after the first; text without a zone never depends on a clock.
- **The time zone** of a date column is `timeZone` of the column definition, default the system's. The adapter has to know it, so it is a schema fact (ADR-0008): an overlay whose `dateFormat.timeZone` says another one changes the cells and the files, not the filter, and development warns. A computed column says it in its request.
- **A filter with an hour and no zone** is about the clock of the cell, as one with a day is: 09:30 is 09:30 also on the day of a clock change.
- Text that its column cannot read equals only itself and is in no range.

Rejected: `filterValue` and `sortValue` on each date column (every app had to know of the fault first); refusing an overlay with another zone (an app may show one adapter in two); sending the zone of the overlay with each day filter (379 B gzip on a typical grid, where 120 B was the limit); all amounts as BigInt (much slower for plain numbers).
