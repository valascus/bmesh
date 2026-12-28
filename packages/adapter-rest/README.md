# @bmesh/adapter-rest

**Tier: Optional adapter.** Generic REST adapter for `@bmesh`, built on
`@bmesh/adapter-kit`. It translates a core `Query` into an HTTP request, calls
`fetch`, maps non-OK statuses to typed `GridError`s, and normalizes the JSON
response back into a `GetRowsResponse`.

Depends on `@bmesh/core` + `@bmesh/adapter-kit` types only; never `@bmesh/react`.

## Install

```sh
npm install @bmesh/adapter-rest @bmesh/adapter-kit @bmesh/core
```

## Usage

```ts
import { createRestAdapter } from "@bmesh/adapter-rest";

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

By default a page without filter, search, params, grouping and sums is a `GET` with `skip`, `take` and `sort` in the
URL. Anything else is a `POST` of a serialized `Query` to `config.url` with the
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

This matches the `POST /rest/rows` shape of the `@bmesh/core/testing` /
`@bmesh/adapter-kit/testing` Hono fixture, against which the adapter is verified
with the capability-gated contract suite (`src/contract.test.ts`). The grouped
response carries the T0.9 split: `totalCount` is the logical leaf-row count and
`groupCount` is the top-level group count. An answer may also have `nextCursor`,
`prevCursor`, `aggregates`, and `pinnedTop` and `pinnedBottom` (with `capabilities.pinnedRows`).

## Overridable seams

Every seam is replaceable:

- `encodeFilter(filter)` — rewrite the filter tree (defaults to verbatim JSON).
- `encodeSearch(search)` — what the body says for a search (defaults to verbatim JSON). A search is sent only with
  `capabilities.search`, e.g. `{ fields: "any" }`; without it the grid sends the search as a filter.
- `encodeParams(params)` — what the body says for the `params` of a query. Without it, and without a
  `planRequest`, a query with params is refused with a `validation` error before the request.
- `planRequest(query, ctx)` — produce a custom `RequestPlan` (method/url/headers/body).
- `mapResponse(raw, query)` — normalize a non-standard response envelope.
- `fetch` — inject a custom fetch (also where retry/backoff belongs).
- `headers()` — resolve per-request headers (sync or async; e.g. auth tokens).
- `mode` — `"offset"` (default) or `"cursor"`.
- `timeoutMs` — per-request timeout composed with the caller's `AbortSignal`. It ends as a `timeout` error with
  `retryable: true`.

`flattenFilterParams(filter)` is an opt-in helper for backends that prefer
dotted query parameters (`filter.<field>.<op>=value`) over a JSON body; it covers
single predicates and `and` groups of them, and throws an `UnsupportedQueryError`
for every other filter instead of leaving a part of it out. The config takes the other members of `Adapter` too,
such as `exportRows` for XLSX or PDF, `subscribe` for live changes and `sourceId`.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[adapters](https://valascus.github.io/bmesh/adapters/) guide.
