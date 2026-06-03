# @hbfs-grid/adapter-kit

**Tier: Optional adapter.** Authoring kit for writing `@hbfs-grid` adapters against
the bare `Adapter` contract in `@hbfs-grid/core`. It owns the repetitive plumbing
every adapter author otherwise re-writes — capability defaulting, `AbortSignal`
composition, HTTP-error mapping, group-tree reconstruction, aggregation re-keying,
and offset/cursor pagination math — exposed as pure helpers plus a
`createCallbackAdapter` factory.

Depends on `@hbfs-grid/core` types only; never `@hbfs-grid/react`. The main entry imports
no Vitest and no Hono — the capability-gated contract suite and the reusable Hono
fixture server are re-exported from `@hbfs-grid/adapter-kit/testing` only.

## Install

```sh
npm install @hbfs-grid/adapter-kit @hbfs-grid/core
```

## `createCallbackAdapter`

```ts
import { createCallbackAdapter } from "@hbfs-grid/adapter-kit";

const adapter = createCallbackAdapter({
  columns,
  capabilities: { filtering: { enabled: true, operators: ["eq"] }, totalCount: "exact" },
  getRows: async (query, ctx) => {
    /* call your backend, return ok({ kind: "flat", rows, totalCount }) */
  },
  // optional: exportRows(request, ctx), subscribe(observer)
});
```

Capabilities default to a conservative read-only, offset-paginated, no-count
adapter and are deep-merged from your input, so you declare only what your
backend honors. A pre-aborted signal short-circuits `getRows`/`exportRows`
before your callback runs (the universal abort baseline every adapter owes).

## Pure helpers

Each is independently usable when you compose your own adapter instead of using
the factory:

- `resolveCapabilities(input?)` — conservative capability defaulting.
- `composeSignals(signals, timeoutMs?)` — merge caller signals plus an optional
  per-request timeout via `AbortSignal.any` / `AbortSignal.timeout`.
- `mapHttpError(response, body?)` — HTTP status → typed `GridError`
  (4xx → `validation`, 5xx and 408/429 → `network`, otherwise `unknown`).
- `buildGroupRows(nodes, aggregationKeys)` — reconstruct a server group tree into
  the core `GroupRow` projection, with ids matching `@hbfs-grid/core`'s encoder.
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
} from "@hbfs-grid/adapter-kit/testing";
```

`adapterContract(name, createAdapter, options?)` registers the capability-gated
contract suite (each block runs only when the adapter declares the capability).
`createContractServer()` returns a `{ app, adapter }` Hono fixture over
`contractRows` exposing `POST /rest/rows` (the REST envelope) and `POST /load`
(the DevExtreme `loadOptions` shape); drive it via `server.app.request(...)`.
These re-exports come from `@hbfs-grid/core/testing` (T0.5).

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the
[adapters](https://hbfs-grid-io.github.io/hbfs-grid/adapters/) guide.
