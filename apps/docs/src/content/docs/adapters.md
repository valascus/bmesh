---
title: Adapters
summary: The Adapter contract, the adapter kit, and the shipped REST/DevExtreme adapters.
group: features
order: 16
---

Adapters (the `Adapter` contract, `@bmesh/adapter-kit`, `@bmesh/adapter-rest`, and
`@bmesh/adapter-devextreme-datasource-loader`) are documented in Phases 16-17. This section is
filled in by those phases' docs DoD.

## Paging groups

A grouped grid loads every level in blocks: the groups in the window, then the children of the open
ones. An adapter answers those requests in one of two ways.

- **`getRows` only.** The grid sends the group's path as extra `eq` filters and the remaining levels
  as `groupBy` (empty for the rows of a group). Every adapter that supports filters works this way.
- **`getGroupChildren(req)`** (optional). It receives a `GroupChildrenRequest`: the grid's full
  `query`, the group's `path`, a `range` among its direct children, `signal` and `reason`. Return a
  `grouped` response with `groupCount` above the last level, and a `flat` one with `totalCount` for
  rows. Server and in-memory adapters implement it. A wrapper that only forwards `getRows` still
  works, through the filter form.

```ts
import type { GroupChildrenRequest } from "@bmesh/core";

const getGroupChildren = ({ query, path, range, signal }: GroupChildrenRequest<Row>) =>
  api.children({ groupBy: query.groupBy, path, skip: range.offset, take: range.limit, signal });
```

Return `rowCount` on every group (it sizes the scrollbar before the rows load) and `childCount` when
you know it. A group with `rowCount: 0` is not shown but keeps its server position. Children sent
inline as `GroupRow.children` are used without a request. `InMemoryAdapter` does that with
`groupChildren: "inline"`; by default it pages.

## Simulating server latency

`createLatencyAdapter(inner, { seed, baseMs, jitterMs })` from `@bmesh/adapter-kit` wraps any
`Adapter` and delays each `getRows`, `getGroupChildren` and `exportRows` call by a seeded `baseMs ± jitterMs`. An
`AbortSignal` that fires before or during the delay resolves with an `aborted` error and the wrapped
adapter is never called. The result is a `LatencyAdapter` (configured with `LatencyAdapterOptions`)
that also reports `calls`, `aborted` and `delays`. It exists for perf fixtures and reproducible
latency tests, not for production use.

```ts
import { createLatencyAdapter } from "@bmesh/adapter-kit";

const adapter = createLatencyAdapter(inner, { seed: 20261221, baseMs: 120, jitterMs: 40 });
```

## HTTP transport

`GridTransport` is the HTTP execution seam: headers, timeout, retry, error normalisation and
telemetry live there, and `send` never throws (it resolves to a `GridTransportResponse`, either
`{ ok: true, status, data }` or `{ ok: false, error }`). A `GridTransportRequest` carries `url`,
`method`, `body`, `headers`, the `signal` and `timeoutMs`; a timeout is a `timeout` error, never
`aborted`. Retries happen only in the transport.

`createFetchTransport(options)` builds one from a caller-supplied `execute`. Its
`CreateFetchTransportOptions` are `execute`, `defaultTimeoutMs`, `retry`, `normalizeError` and
`onFailure`. A custom `normalizeError` receives a `FetchTransportNormalizeContext`
(`callerAborted`, `timedOut`). `mapServerHttpError(status, body)` is the default mapping from an
Server HTTP status (and ABP error body) to a `GridError`: 401 `auth`, 403 `forbidden`, 404
`not-found`, 422 `validation`, 5xx `network` (retryable), other 4xx `adapter`.

```ts
import { createFetchTransport, mapServerHttpError } from "@bmesh/adapter-kit";

const transport = createFetchTransport({
  defaultTimeoutMs: 15_000,
  retry: { maxRetries: 2, baseDelayMs: 200 },
  execute: async (req, signal) => {
    const res = await fetch(req.url, {
      method: req.method,
      headers: { "content-type": "application/json", ...req.headers },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal,
    });
    return { status: res.status, data: await res.json().catch(() => undefined) };
  },
});

const response = await transport.send({ url: "/api/rows", method: "POST", body: {}, signal });
if (!response.ok) console.error(response.error.kind);
mapServerHttpError(403, { error: { code: "Denied", message: "No access" } }); // kind "forbidden"
```

## Data-version pinning

Every request of one read is sent at the data version of the read's first response, so scrolling
and group expansion see one consistent version. `createVersionPinnedAdapter(config)` takes a
`VersionPinnedAdapterConfig` whose `getRows` is a `VersionedGetRows`: it receives the pinned
`version` (or `undefined`) and returns `{ response, version }`. When the source refuses the pinned
version, return an error whose cause is a `StaleVersionCause`; `isStaleVersionError(error)`
recognises it. The resulting `VersionPinnedAdapter` adds `getPinState()` (a `VersionPinState`:
`version`, `stale`), `subscribePin`, `reset()` and `bindGrid(grid)`, where the grid is any
`PinnableGrid` (a `GridApi` qualifies). A new filter, sort or group clears the pin.

```ts
import { createVersionPinnedAdapter, isStaleVersionError } from "@bmesh/adapter-kit";

const adapter = createVersionPinnedAdapter<Order, string>({
  columns,
  capabilities,
  getRows: async (query, { signal, version }) => fetchPage(query, { signal, etag: version }),
});
const unbind = adapter.bindGrid(api);
```

In React, `useVersionPinning(api, adapter)` binds the adapter and returns a `VersionPinning`
(`version`, `stale`, `reload()`). The adapter satisfies the structural `VersionPinSource`, so
`@bmesh/react` does not depend on the adapter kit. Show a "data moved on" banner when `stale`.

```tsx
const { stale, reload } = useVersionPinning(api, adapter);
return stale ? <button onClick={reload}>Data changed. Reload</button> : null;
```

## DevExtreme loadOptions filters

`@bmesh/adapter-devextreme-datasource-loader` lowers a core filter to the DevExtreme loadOptions
array DSL. `translateFilter(filter, dialect)` throws a `FilterTranslationError` for anything the
`LoadFilterDialect` cannot express. `defaultLoadFilterDialect` is the stock DevExtreme.AspNet.Data
dialect; a custom dialect lists the accepted `operators` and may add `lowerNode`, which receives a
`LoadFilterLoweringContext` (`fallback()` gives the default translation). `joinLoadFilters` joins
operands with a combinator, `compactLoadFilter(filter, { maxDepth })` (`CompactLoadFilterOptions`)
flattens redundant nesting and `loadFilterDepth(filter)` measures it.

```ts
import {
  compactLoadFilter,
  defaultLoadFilterDialect,
  joinLoadFilters,
  loadFilterDepth,
  translateFilter,
} from "@bmesh/adapter-devextreme-datasource-loader";

const raw = translateFilter(filter, { ...defaultLoadFilterDialect, unaryNot: false });
const compact = compactLoadFilter(raw, { maxDepth: 4 });
loadFilterDepth(compact); // 3
joinLoadFilters(
  [
    ["a", "=", 1],
    ["b", ">", 2],
  ],
  "and",
); // [["a","=",1],"and",["b",">",2]]
```

Dialect lowering is three-valued: a dialect node hook may return a wire filter, `true` (no restriction)
or `false` (matches nothing). The result type is `LoweredLoadFilter`. `combineLoweredFilters(op, parts)`
folds `and`/`or` over that lattice (any `false` in an `and` is `false`, any `true` in an `or` is `true`), and
`materializeLoweredFilter(lowered, dialect)` turns the top-level value into a wire filter: `true` becomes no
filter, and `false` becomes the dialect's `neverMatches` predicate, or a fail-closed `unsatisfiable` error when the
dialect has none. This keeps a `not` over an always-true clause from widening the result (INV-5).
