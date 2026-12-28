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

A grid over a server, whole. It needs `@bmesh/react` as well:

```sh
npm install @bmesh/adapter-kit @bmesh/core @bmesh/react react react-dom
```

```tsx
import { createCallbackAdapter } from "@bmesh/adapter-kit";
import { ok, type SortClause } from "@bmesh/core";
import { BMesh, defineColumns } from "@bmesh/react";
import "@bmesh/react/styles.css";

type Payment = { id: string; payee: string; amount: string };
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

// Stands in for your server. In its place, `fetch` a page: send the range and the sort, pass the signal.
const stored = Array.from({ length: 500 }, (_, i) => ({
  id: `p${i}`,
  payee: `Payee ${i}`,
  amount: `${(i * 37) % 900}.50`,
}));
const fetchPayments = async (offset: number, limit: number, sort?: SortClause<Payment>) => {
  const key = (sort?.field ?? "id") as keyof Payment;
  const compare = (a: Payment, b: Payment) => a[key].localeCompare(b[key], "en", { numeric: true });
  const all = sort ? [...stored].sort(compare) : stored;
  if (sort?.direction === "desc") all.reverse();
  return { rows: all.slice(offset, offset + limit), total: all.length };
};

// Made once, outside of the component: a new adapter is a new source.
const adapter = createCallbackAdapter<Payment>({
  columns,
  capabilities: { totalCount: "exact", sorting: { enabled: true, multi: false } },
  getRows: async ({ range, sort }) => {
    const offset = range.kind === "offset" ? range.offset : 0;
    const { rows, total } = await fetchPayments(offset, range.limit, sort?.[0]);
    return ok({ kind: "flat", rows, totalCount: total });
  },
});

export const Payments = () => (
  <BMesh adapter={adapter} getRowId={getRowId} aria-label="Payments" style={{ height: 400 }} />
);
```

Besides `columns`, `capabilities` and `getRows` it takes every other member of `Adapter`, such as `exportRows`,
`subscribe`, `getRowIds` and `sourceId`.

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
