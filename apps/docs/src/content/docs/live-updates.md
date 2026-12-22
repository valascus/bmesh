---
title: Live updates
summary: Apply live changes at once, or let them wait behind a banner until the user asks for them.
group: features
order: 13
---

An adapter with `subscribe` can push changes. By default the grid applies them in the next frame and
the changed cells flash. `docs/guides/live-updates.md` describes that path.

In a list that people work in, rows that move on their own are a problem. The deferred mode keeps every
row where it is until the app says so.

## Let changes wait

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
`setAdapter()` read the rows again, so what waited is dropped. Nothing is lost and nothing is applied
twice.

## While changes wait

- Rows on screen keep their place and values, whatever the server sends.
- Scrolling to rows that are not loaded brings them as the server has them now. The list continues where
  it was, also with new rows waiting on top.
- If an answer shows that the list changed without a message, the rows stay and the list becomes stale
  (`reason: "marked"`).
- More than `maxPending` changes (5,000) become one invalidate.

## Switch the mode

`api.setLiveMode("apply")` shows what waits and then applies changes at once;
`api.setLiveMode("defer")` holds them again. In React, change the option:
`deferredLive({ mode: held ? "defer" : "apply" })`. While the option is given, it is the only writer.
Whether a grid has the option is decided when it is created.

## Highlight rows for a time

With the `live` option, `api.highlight(ids, "my-class", { ttlMs: 3000 })` takes the class off again.

## Types

`deferredLive(options)` takes a partial `LiveOptions` (`mode`, `changedHighlight`, `maxPending`) and
returns a `LiveModel`, the value of the `live` option. `GridSnapshot.live` is a `LiveState`.
`applyPending`, `markStale` and `setLiveMode` form `LiveApi`, part of `GridApi`. `HighlightOptions` is
the third argument of `highlight`.
