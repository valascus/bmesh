---
title: Live updates
summary: Apply live changes at once, or let them wait behind a banner until the user asks for them.
group: features
order: 13
---

An adapter with `subscribe` can push changes. By default the grid applies them in the next frame and
the changed cells flash. `docs/guides/live-updates.md` describes that path.

## What a change costs

In a flat list a new value costs no request. Inserts, deletes and moves have the pages they shift read again.

What is on screen keeps its place when rows come, go or move above it: the scroll position changes with them. At the
very top of the list a new row shows instead. A row that moves away by itself is not followed.

A grouped view asks the server only when it has to, because counts, sums and groups are the server's:

| Change                                                         | Requests                                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A value of a field that the view does not use                  | None. The new value shows.                                                               |
| A value of a field in the filter, groups, sort, sums or totals | The groups are read at once, then at most once a second, and once after the last change. |
| Any value, with a search, `params` or computed columns         | The same: the grid cannot see which fields those read.                                   |
| An insert, a delete, a move                                    | The same.                                                                                |
| The user's own save of a field that the view uses              | Read at once.                                                                            |
| `refresh()`, `onInvalidate()`                                  | Read at once.                                                                            |
| `group-update`                                                 | None. The group row shows it.                                                            |

So a grouped view with a search, `params` or computed columns reads once a second for as long as values change,
whichever values they are. Without them, a stream of prices in a view grouped by account costs nothing.

New values on screen never wait for a read. `diagnostics` says why each read was made: `reason.detail` is for instance
`amount (aggregations)`, and `getCounters().groupReadsSkipped` counts the values that cost nothing.

## Let them wait

In a list that people work in, rows that move on their own are a problem. The deferred mode keeps every
row where it is until the app says so.

### Turn it on

```tsx
import { deferredLive } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";

const api = useGridApi({ adapter, getRowId, live: deferredLive() });

<BMesh
  api={api}
  renderBanner={({ live, applyPending }) =>
    live.stale ? (
      <span role="status">
        Updates are available for this list. <button onClick={applyPending}>Refresh</button>
      </span>
    ) : null
  }
/>;
```

The banner row sits under the header and does not scroll. `createGrid({ live: deferredLive() })` works
the same without React. A grid without the option does not bundle this code.

`api.getSnapshot().live` has the state:

| Field          | Meaning                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------- |
| `mode`         | `"defer"` or `"apply"`                                                                        |
| `stale`        | The list is out of date.                                                                      |
| `pendingCount` | Changes that wait. Several changes of one cell count once. An invalidate counts as 1.         |
| `staleSince`   | When it became stale, in epoch ms.                                                            |
| `reason`       | `"patches"`: they will be applied. `"invalidate"` or `"marked"`: the rows will be read again. |

## Show them

```ts
const result = await api.applyPending();
if (result.ok) toast(`Updated. ${result.value.changedRowIds.length} items changed.`);
```

- The first visible row keeps its place. Selection, focus, expansion, sort and filters stay.
- Patches are applied without a request; inserts, deletes and moves are confirmed by one. After an
  invalidate or `markStale()` the rows on screen are read again and stay visible meanwhile.
- `changedRowIds` are loaded rows with other values, new rows, and rows that moved. They get the class
  `bmesh-row-changed` for 8 seconds. Change it with
  `deferredLive({ changedHighlight: { className, ttlMs } })`, or turn it off with `false`.
- If the read fails, `stale` stays true and the inline "Try again" (`api.retry()`) repeats it.
- An error of kind `aborted` means that a reset, a query change or a stop came in between. Show nothing.

## Say that the list is out of date

When a push message tells that something changed, but not what:

```ts
connection.on("operationFinished", () => api.markStale("operation"));
```

After an operation of the user's own, call `api.refresh({ selection: "clear" })` instead.

## What ends the waiting

`refresh()`, `invalidate()`, a new sort, filter, search or grouping, `stop()` with `start()`, and
`setAdapter()` read the rows again, so what waited is dropped once the answer is there. If a refresh
fails, the list stays stale and the changes still wait. Rows that were deleted leave the selection.

## While changes wait

- Rows on screen keep their place and values, and the list its size, whatever the server sends.
- Scrolling continues the list as it was, also with new rows waiting on top. Values without a waiting
  change are the ones the server has now.
- If an answer shows that the list changed without a message, the rows stay and the list becomes stale
  (`reason: "marked"`).
- After an invalidate, such an answer, or a structural change in a grouped view, the grid cannot tell
  where rows belong. Loaded rows stay. Scrolling past them reads the rows on screen again as a newer
  list, and the list stays stale until you apply.
- A cell that the user saves shows its new value at once, and its echo is not counted: see
  [editing](../editing/#while-live-changes-wait). An adapter does not send `origin` (a `PatchOrigin`) itself.
- More than `maxPending` changes (5,000) become one invalidate. The list still continues where it was.

- The pages of one refresh land together. If one fails, the rows on screen stay, blank rows show the
  error, and the list stays stale. `retry()` repeats it.

## What your adapter must send

Inserts, deletes and moves are successive steps. Each index refers to the list after all patches before
it. A row that only shifts because of another change is not a move. Pass the query that the indices are
about as well, `onPatches(patches, query)`: a grid that shows another one by now reads its rows again
for an insert, a delete, a move, or a new value of a field that its own query names, and takes other values
as they are. An empty list says that rows changed that the query does not show. If your adapter does not know the
places, call `onInvalidate()`. In development the grid warns with `contradicting-patches` when the
indices cannot be steps; `refresh()` puts the list right. `InMemoryAdapter.setData()` sends patches this
way.

In a grouped view the grid does not ask again for a value that its query does not name. If a group row shows
anything else that changed with it, such as "last changed at" or a sum of the server's own, send a `group-update`
for that group, or `onInvalidate()`. Send the true `previousRow` with a `row-update`: when the row is not loaded, the grid has nothing
else to compare with, and a wrong one hides that the row went to another group. `adapterContract(name, createAdapter, { changeRow })` checks it.

Patches are worth the work. `onInvalidate()` reads the groups, or the pages of a flat list, for every change, at once each
time. With patches a value that the view does not use costs nothing, and any other one read a second.
`InMemoryAdapter.setData()` sends patches in a grouped view as well, as long as no row came, went or moved; then, and always
with cursor pages, it invalidates.

With cursor pages, a cursor is a place between two rows, and the next page starts there: also when rows
before it came or went, and when the row before it was deleted or moved. If you cannot tell where the
place is now, answer with an error and call `onInvalidate()`. Never skip rows.

## What the grid cannot detect

A server that changes without a message can do this unseen:

- Without an exact `totalCount`, a row can be missing between two pages.
- With an exact `totalCount`, an insert and a delete between two pages of one refresh cancel out.
- A value that changed shows its old state until its row is read again.

Send `onInvalidate()` when anything changed, and the list is marked. A grid without the `live` option
does not compare the pages of a refresh at all.

## Selection while changes wait

The selection is about the list on screen. A row whose deletion waits stays selected until you apply, and
`getSelectionCount()` counts the list on screen, and says `approximate` when an action may get other rows. A Shift-range selects what is between its ends on
screen, also rows that are not loaded. `materialiseSelection()` gets the rows of the server: a ticked row
that is gone there leaves the selection.

## Switch the mode

`api.setLiveMode("apply")` shows what waits and then applies changes at once;
`api.setLiveMode("defer")` holds them again. In React, change the option:
`deferredLive({ mode: held ? "defer" : "apply" })`. While the option is given, it is the only writer.
Whether a grid has the option is decided when it is created.

## Highlight rows for a time

With the `live` option, `api.highlight(ids, "my-class", { ttlMs: 3000 })` takes the class off again.
Without it the rows get the class and keep it, and the result is an error that says so.

## Listen to one row

`api.subscribeRow(rowId, listener)` calls the listener after every change of a row and returns the function that ends
it. After a cell patch the listener gets the field that changed. Without an argument anything of the row may be
different: a row patch, a new answer of the server, an insert, a delete or a move, or new words after `setLocale`.

```ts
const off = api.subscribeRow("row-42", (field) => {
  if (field !== undefined && field !== "price") return;
  showPrice(api.getRow("row-42")?.price);
});
```

The text cells of the grid use the same: after a cell patch only the columns of that field are written again, and
those with a `formatValue` or a value that a `valueGetter` computes. Format rules and your own renderers run on every
change of their row.

## Types

`deferredLive(options)` takes a partial `LiveOptions` (`mode`, `changedHighlight`, `maxPending`) and
returns a `LiveModel`, the value of the `live` option. `GridSnapshot.live` is a `LiveState`.
`applyPending`, `markStale` and `setLiveMode` form `LiveApi`, part of `GridApi`. `HighlightOptions` is
the third argument of `highlight`.

One change is a `Patch`: `cell-update`, `row-update`, `row-insert`, `row-delete` or `row-move`. An adapter's
`subscribe` gets a `PatchObserver`: `onPatches(patches, query)` and `onInvalidate(reason)`. Each index in a
patch counts the list as it is after the patches before it. A source that does not know the places calls
`onInvalidate`. `api.events.liveBackpressure` (`LiveBackpressureEvent`: the counts) says that more changes came
than the grid keeps.
