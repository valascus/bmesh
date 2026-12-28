---
title: Diagnostics
summary: FetchReason, fetch and lifecycle events, counters and dev warnings.
group: internals
order: 30
---

Every adapter request the grid makes carries a `FetchReason`, so "why did this refetch?" always has
an answer (INV-1). `api.diagnostics` (a `DiagnosticsApi`) is always on and costs at most 0.1 ms per
request.

## FetchReason

`FetchReason` is an exhaustive union discriminated by `kind`. `FetchReasonKind` is that
discriminant and `FETCH_REASON_KINDS` lists every kind in declaration order. Some payload types are
placeholders until later phases: `PathKey` (a group id today), `FetchPriority` (the scheduler
levels) and `QueryFacet` (the query facets, for `query-changed`).

| kind                                                                                  | meaning                                         |
| ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `initial`                                                                             | first load                                      |
| `query-changed`                                                                       | filter, sort, groupBy or similar changed        |
| `window`                                                                              | scrolling up, down or jumping                   |
| `group-expand`, `group-window`, `row-children`                                        | grouped and nested loads                        |
| `refresh`, `invalidate`, `stale-revalidate`, `apply-pending`, `retry`, `adapter-swap` | explicit or recovery refetches                  |
| `aux`                                                                                 | totals, matches, export and other side requests |

An `invalidate` has a `source`, and often a `detail` that says why:

| `detail`        | when                                                                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `newer-list`    | With `deferredLive()`, the answers do not fit the list on screen any more, and a place on screen has no row: the user scrolled past the loaded rows, or an apply took a row away at the end of the screen. The rows on screen are read again as one newer list, once until the user does something, and it stays marked until it is applied |
| `torn`          | With `deferredLive()`, the pages of one refresh were from before and after a change: they are read again, at most four times                                                                                                                                                                                                                |
| `row id`        | A live value gave a loaded row another id                                                                                                                                                                                                                                                                                                   |
| a field, a kind | The live change that made it necessary, such as `status (filter)` or `row-insert`; or the text that the app or the adapter gave to `invalidate`                                                                                                                                                                                             |

## Events

`FetchDiagnostic` describes one request phase (`queued`, `start`, `end`) with its `FetchOutcome`
(`ok`, `aborted`, `stale-dropped`, `error`, `cancelled`). `LifecycleDiagnostic` reports `created`,
`started`, `stopped`, `destroyed` and `adapter-swapped` (with `from` and `to`, the `sourceId` of both adapters).

```ts
const off = api.diagnostics.subscribe((event) => {
  if ("reason" in event && event.phase === "start") {
    console.log(event.reason.kind, event.queryKey, event.block);
  }
});
off();
```

## Counters

`DiagnosticsCounters` are rolling counters for tests and the perf harness: `byReason`,
`rowAndGroupRequests`, `auxRequests`, `refetchAfterEviction`, `staleDropped`, `aborted` and
`groupReadsSkipped`: live values for which a grouped view asked nothing, because it does not use their field. Only
row and group requests are gated by PF-FETCH-0; aux requests are counted separately.

```ts
const { rowAndGroupRequests, byReason } = api.diagnostics.getCounters();
expect(rowAndGroupRequests).toBe(1);
expect(byReason.initial).toBe(1);
```

## Dev warnings

In development builds `subscribeWarnings` delivers a `DevWarning`: `duplicate-fetch`,
`option-ignored`, `adapter-churn`, `no-op-query-change`, `getRowId-changed` and
`missing-accessible-name`. In production it is a no-op.

Three faults also go to the console, once for each grid, in development only:

- `adapter-churn`: the grid got several adapters within a second, so the adapter is made during render. Each one
  is read again and drops the selection. Make it once, outside of the component or with `useState`.
- `columns-churn`: `useGridApi` got other columns again and again, with nothing new but their functions. A page
  that renders with the grid and writes its columns inline goes round; see
  [Columns written inline](../columns/#columns-written-inline).
- `no-size`: a grid of `@bmesh/react` has had no height or width for a second, so no row shows. Give it a
  height, as with `<BMesh style={{ height: 400 }}>`, or a parent that has one. A hidden grid says nothing, and
  so does a document that lays nothing out, as in a DOM for tests.

Other checks of the React layer write to the console too; `portal-container-late` is one: the page renders twice
before its first rows (see [composition](../composition/)).

```ts
api.diagnostics.subscribeWarnings((w) => {
  if (w.kind === "duplicate-fetch") console.warn("duplicate fetch", w.queryKey, w.block);
});
```

## Controller and helpers

These are in [`@bmesh/core/internal`](../internal/), without a promise. `createDiagnostics()` builds a `DiagnosticsController`, the grid-internal object behind
`api.diagnostics`. The controller wraps each adapter call in a `TrackedRequest`, bumps the epoch on
a refresh and emits lifecycle events. Use it directly only in tests and custom hosts. The detectors
behind the warnings are exported as `createAdapterChurnDetector` and `createNoOpQueryChangeDetector`.

```ts
import { createDiagnostics } from "@bmesh/core/internal";

const diagnostics = createDiagnostics({ gridId: "orders" });
diagnostics.api.getCounters();
```
