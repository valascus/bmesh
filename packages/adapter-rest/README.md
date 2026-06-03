# @hbfs-grid/adapter-rest

**Tier: Optional adapter.** Generic REST adapter for `@hbfs-grid`, built on
`@hbfs-grid/adapter-kit`. It translates a core `Query` into an HTTP request, calls
`fetch`, maps non-OK statuses to typed `GridError`s, and normalizes the JSON
response back into a `GetRowsResponse`.

Depends on `@hbfs-grid/core` + `@hbfs-grid/adapter-kit` types only; never `@hbfs-grid/react`.

## Install

```sh
npm install @hbfs-grid/adapter-rest @hbfs-grid/adapter-kit @hbfs-grid/core
```

## Usage

```ts
import { createRestAdapter } from "@hbfs-grid/adapter-rest";

const adapter = createRestAdapter({
  url: "/api/rows",
  columns,
  capabilities: {
    filtering: { enabled: true, operators: ["eq"] },
    sorting: { enabled: true, multi: true },
    totalCount: "exact",
  },
});
```

## Wire shape

By default the adapter `POST`s a serialized `Query` to `config.url` with the
structural `range` flattened to `{ skip, take }` for offset pagination (the
`range` object is forwarded verbatim for cursor mode). The server replies with
the envelope:

```jsonc
// flat
{ "rows": [...], "totalCount": 123 }
// grouped
{ "groups": [{ "field": "status", "key": "break", "rowCount": 2, "aggregations": { "sum": 50 } }],
  "totalCount": 123, "groupCount": 2 }
```

This matches the `POST /rest/rows` shape of the `@hbfs-grid/core/testing` /
`@hbfs-grid/adapter-kit/testing` Hono fixture, against which the adapter is verified
with the capability-gated contract suite (`src/contract.test.ts`). The grouped
response carries the T0.9 split: `totalCount` is the logical leaf-row count and
`groupCount` is the top-level group count.

## Overridable seams

Every seam is replaceable:

- `encodeFilter(filter)` — rewrite the filter tree (defaults to verbatim JSON).
- `planRequest(query, ctx)` — produce a custom `RequestPlan` (method/url/headers/body).
- `mapResponse(raw, query)` — normalize a non-standard response envelope.
- `fetch` — inject a custom fetch (also where retry/backoff belongs).
- `headers()` — resolve per-request headers (sync or async; e.g. auth tokens).
- `mode` — `"offset"` (default) or `"cursor"`.
- `timeoutMs` — per-request timeout composed with the caller's `AbortSignal`.

`flattenFilterParams(filter)` is an opt-in helper for backends that prefer
dotted query parameters (`filter.<field>.<op>=value`) over a JSON body; it covers
single predicates and shallow `and` groups. XLSX/PDF export and live `subscribe`
are left to userland via the kit's `exportRows`/`subscribe` seams.

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the
[adapters](https://hbfs-grid-io.github.io/hbfs-grid/adapters/) guide.
