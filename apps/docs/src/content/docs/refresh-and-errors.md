---
title: Refresh and errors
summary: refresh() stale-while-revalidate or reset, block-scoped errors with inline retry, abort vs timeout.
group: reference
order: 32
---

The grid fetches rows in blocks (see [Block cache](../block-cache/)). Refresh and errors work per
block, so a refresh never empties the screen and a failed block never takes the whole grid down
(D-27, D-28, INV-14, INV-15; ADR-0016).

## A feature that is off

Most features are options of `useGridApi` and `createGrid`, and a grid without one bundles none of its
code. Its methods and events are there all the same, and one rule holds for all of them. Nothing throws.

- A method that changes something returns an `err` result of kind `validation`, and changes nothing. The
  message names the option: ``Pass `live: deferredLive()` to useGridApi or createGrid.``
- A method that reads returns `undefined` or nothing: no ids, no slots, an empty selection. It never
  returns a value that an app could save over a real one, so `getViewState()` is `undefined`.
- An event never fires.

`selectRows`, `deselectRows`, `clearSelection`, `markStale`, `getViewState`, `getDefaultViewState`,
`subscribeViewState`, `getChildRowsState` and a `highlight` with `ttlMs` also say it once on the console,
because their result is seldom read. `highlight` is the one command that does its main part: the rows
get the class.

A wrong set-up is another matter: `createGrid` still throws a `GridConfigError` for columns that do not fit
the adapter.

## `refresh(opts?)`

```ts
import type { RefreshOptions } from "@bmesh/core";

api.refresh(); // { mode: "revalidate", selection: "keep" }
api.refresh({ mode: "reset" });
api.refresh({ selection: "clear" });

const opts: RefreshOptions = { mode: "revalidate", selection: "keep" };
api.refresh(opts);
```

| Mode                   | What happens                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revalidate` (default) | Rows stay on screen. Every cached block is marked stale; the window's blocks are refetched first (reason `refresh`, `mode: "revalidate"`). Off-window blocks are refetched only when scrolled back into view (`stale-revalidate`). Expansion, focus and open row are kept, and the rows on screen keep their place. |
| `reset`                | The current key's cache is cleared and the grid scrolls to the top (reason `refresh`, `mode: "reset"`).                                                                                                                                                                                                             |

`selection: "clear"` also clears the selection (finance's "hard refresh"); the default keeps it.
Responses of requests issued before a refresh are dropped (`stale-dropped`), never displayed.

A `revalidate` that arrives while another is still in flight does not abort it: the running one
lands, then one more runs for everything that was asked meanwhile. Calling `refresh()` faster than
the server answers therefore still updates the grid. The window's revalidated blocks are shown
together, once all of them have answered. `invalidate()` and the invalidations of an adapter wait in
the same way, on flat and grouped views, and keep the pinned rows until the answer is here.

When rows move on the server between two page loads, a block can bring a row that another loaded
block still holds. The row is shown where it landed last, and the other block is fetched again.

Grouped views keep their rows too: the group list and the open groups in the window are refetched
first, other open groups when they are scrolled back into view. So do cursor views, flat or
grouped: old cursors would page through moved rows, so the pages up to the window are read again in
order, and the new rows replace the old ones as they arrive.

`stop()` ends the live subscription. When an adapter has `subscribe`, the next `start()` keeps the
rows on screen and reads the window again, because patches may have been missed.

## Live patches and answers on their way

A `cell-update` or `row-update` that arrives while a request is being answered is not lost: it is
applied to the loaded row now and to the answer when it lands. An insert, delete or move edits the
loaded rows at once and the blocks it moved are read again. An older answer never takes back a count
that a later request or patch has told.

Send patches in the order of the changes they announce. `index`, `fromIndex` and `toIndex` are
positions in the view the grid shows. If the adapter computed them for an earlier sort, filter or
grouping, call `onInvalidate` instead.

## Errors are scoped to blocks

A failed request puts only its blocks into `error`. Blocks are never retried automatically, so a
failing block cannot loop; it is retried by `api.retry()` or a `refresh()`.

- **Some blocks of the window failed, or the failed blocks still have rows** (a failed
  revalidation keeps its rows): the grid stays `success` (or `refreshing`) and
  `queryState.blockError` holds the error. `<BMesh>` shows an inline "Try again" row; a custom
  `renderError` slot receives it with `hasRows: true`.
- **Every block of the visible window failed and nothing is on screen** (no rows, no `lastGood`
  rows of the previous query): `queryState.kind` is `error`, the body error state.

`api.retry()` re-requests every errored block of the visible window, with reason `retry`, plus the
other blocks that failed in the same request (a failed read-ahead needs one retry, not one per block).

### Answers that are none

Each answer is checked when it arrives, before anything else is asked for because of it. What is wrong with it
is in the `message`, as an error like any other: it settles once, belongs to its blocks, and `api.retry()` asks again.

| The adapter                                                                   | `kind` of the error                        |
| ----------------------------------------------------------------------------- | ------------------------------------------ |
| returns nothing, or something else than `{ ok, value }` or `{ ok, error }`    | `adapter`                                  |
| answers with no `kind`, or groups where rows were asked for                   | `validation`                               |
| answers without a list of `rows` or `groups`, or with groups of another field | `validation`                               |
| has a row whose id is no text or is empty, or one id twice in the same list   | `validation`                               |
| throws, or its promise rejects                                                | `unknown`, with what was thrown as `cause` |

For ids that are numbers, `getRowId` has to give the text: `String(row.id)`.

A row that is on two pages, because it moved between the two reads, is not an error. Nor is one id twice among the
[lines of a row](../group-tree/). The grid cannot tell whether a throw was the network: return
`err(gridError("network", …))`, or what `mapRequestError` of `@bmesh/adapter-kit` makes of it, when you know.

A server that returns fewer rows per request than the grid asks for should declare
`capabilities.maxPageSize`. Without it, the grid completes a block that was cut short with one more
request. A block that is still incomplete then becomes a `validation` error that names `maxPageSize`.

When a failed or loading block sits above loaded rows in the window, `snapshot.rows` holds a
`PlaceholderRenderRow` (`{ kind: "placeholder", rowId, level, state }`, `state` is `"loading"` or `"error"`) for each missing position, so the loaded
rows keep their place. A placeholder has no data: `getRow(rowId)` is `undefined`, and `<BMesh>`
draws it as a skeleton line that is hidden from assistive technology. Code that reads
`snapshot.rows` should check `row.kind`.

```ts
const qs = api.getSnapshot().queryState;
if (qs.kind === "error") showBodyError(qs.error, () => api.retry());
else if ((qs.kind === "success" || qs.kind === "refreshing") && qs.blockError) {
  showInlineRetry(qs.blockError, () => api.retry());
}
```

## What the query is doing

`api.getSnapshot().queryState` is a `GridQueryState` with a `kind`: `idle`, `loading`, `success`, `refreshing` or
`error`. While it is `success` or `refreshing`, a `blockError` says that some blocks of the rows on screen
failed. `refreshing` and `error` can carry `lastGood` (`LastGoodSnapshot`): the rows of the last answer that
worked.

## Abort is not an error; timeout is

A caller abort (the block scrolled out of window + overscan + keep-alive, a newer query
superseded it, `destroy()`) is never public error state: the block returns to `missing` (or
`stale` when it still has rows) and is fetched again when needed. A timeout is a
`GridError` with `kind: "timeout"` and `retryable: true`, scoped to its block like any other
failure.

`destroy()` aborts the grid's in-flight requests and calls `requestScheduler.cancelOwner` for the
grid, so a shared [request scheduler](../request-scheduler/) frees its slots for the other grids.
