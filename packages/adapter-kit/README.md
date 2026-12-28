# @bmesh/adapter-kit

**Tier: Optional adapter.** Authoring kit for writing `@bmesh` adapters against
the bare `Adapter` contract in `@bmesh/core`. It owns the repetitive plumbing
every adapter author otherwise re-writes — capability defaulting, `AbortSignal`
composition, HTTP-error mapping, group-tree reconstruction, aggregation re-keying,
and offset/cursor pagination math — exposed as pure helpers plus a
`createCallbackAdapter` factory.

Depends on `@bmesh/core` types only; never `@bmesh/react`. The main entry imports
no Vitest and no Hono — the capability-gated contract suite and the reusable Hono
fixture server are re-exported from `@bmesh/adapter-kit/testing` only.

## Install

```sh
npm install @bmesh/adapter-kit @bmesh/core
```

## `createCallbackAdapter`

```ts
import { createCallbackAdapter } from "@bmesh/adapter-kit";

const adapter = createCallbackAdapter({
  columns,
  capabilities: { filtering: { enabled: true, operators: ["eq"] }, totalCount: "exact" },
  getRows: async (query, ctx) => {
    /* call your backend, return ok({ kind: "flat", rows, totalCount }) */
  },
  // optional: every other member of `Adapter`, such as exportRows, subscribe, getRowIds, sourceId
});
```

Capabilities default to a conservative read-only, offset-paginated, no-count
adapter and are deep-merged from your input, so you declare only what your
backend honors. A member that you do not give is not on the adapter, and each one that you give is used: a wrapper
that filters in `getRows` wraps the other reads too, or leaves them out. `local` and `over` are never taken. A pre-aborted signal
short-circuits `getRows`, `getGroupChildren` and `exportRows` before your callback runs (the universal abort baseline every adapter owes).

## Pure helpers

Each is independently usable when you compose your own adapter instead of using
the factory:

- `resolveCapabilities(input?)` — conservative capability defaulting.
- `composeSignals(signals, timeoutMs?)` — merge caller signals plus an optional
  per-request timeout via `AbortSignal.any` / `AbortSignal.timeout`.
- `releaseSignal(signal)` — the request is over: stops the timer of that timeout.
- `mapHttpError(response, body?)` — HTTP status → typed `GridError`
  (401 `auth`, 403 `forbidden`, 404 `not-found`, 400 and 422 `validation`, 408, 429 and
  5xx `network`, other 4xx `adapter`, otherwise `unknown`), with the `status`.
- `mapRequestError(cause, { caller, signal })` — a request without an answer:
  `aborted`, `timeout` or `network`.
- `UnsupportedQueryError`, `assertDeclaredParts(query, capabilities)` and
  `assertJsonFilter(filter)` — refuse a part of a query that cannot be sent.
- `buildGroupRows(nodes, aggregationKeys)` — reconstruct a server group tree into
  the core `GroupRow` projection, with ids matching `@bmesh/core`'s encoder.
- `rekeyAggregations(raw, clauses)` — map raw aggregation values onto each
  clause's `as` name, validating each is a legal `AggregationValue`.
- `resolveOffsetWindow` / `resolveCursorWindow` + `encodeOffsetCursor` /
  `decodeOffsetCursor` — offset/cursor window math and an opaque cursor codec.

## Testing surface

```ts
import {
  adapterContract,
  contractRows,
  contractColumns,
  createContractServer,
  groupContract,
} from "@bmesh/adapter-kit/testing";
```

`adapterContract(name, createAdapter, options?)` registers the capability-gated
contract suite. It takes your own rows, columns and expected ids as `options.data`;
a check that does not apply is reported as skipped.
`createContractServer()` returns a `{ app, adapter }` Hono fixture over
`contractRows` exposing `POST /rest/rows` (the REST envelope) and `POST /load`
(the DevExtreme `loadOptions` shape); drive it via `server.app.request(...)`.
These re-exports come from `@bmesh/core/testing` (T0.5).

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[adapters](https://valascus.github.io/bmesh/adapters/) guide.
