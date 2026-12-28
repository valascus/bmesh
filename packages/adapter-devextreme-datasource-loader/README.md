# @bmesh/adapter-devextreme-datasource-loader

**Tier: Optional adapter.** DevExtreme DataSourceLoader (loadOptions-over-HTTP)
adapter for `@bmesh`, built on `@bmesh/adapter-kit`. It is a wire-agnostic
`Query ⇄ LoadOptions` translator behind a structural `DataSourceLoaderStore` seam:
it translates a core `Query` into a DevExtreme `LoadOptions` object, calls
`store.load(loadOptions)`, and maps the `LoadResultObject` (including its
`groupCount`) back into a `GetRowsResponse`.

There is **no hard `devextreme` dependency** — the `LoadOptions` / `LoadResultObject`
shapes are declared structurally and are compatible with the real package's types.

Depends on `@bmesh/core` + `@bmesh/adapter-kit` types only; never `@bmesh/react`.

> **Migration note (Phase 17).** This package was previously named
> `@bmesh/adapter-devextreme`. It was renamed to
> `@bmesh/adapter-devextreme-datasource-loader` to make the loadOptions-over-HTTP
> wire model explicit; the OData flavor (`@bmesh/adapter-devextreme-odata`) is
> deferred to a later version and ships no stub. Update your import specifier accordingly.

## Install

```sh
npm install @bmesh/adapter-devextreme-datasource-loader @bmesh/adapter-kit @bmesh/core
```

## Usage

```ts
import {
  createDataSourceLoaderAdapter,
  createHttpDataSourceLoaderStore,
} from "@bmesh/adapter-devextreme-datasource-loader";

const store = createHttpDataSourceLoaderStore({ url: "/api/load" });

const adapter = createDataSourceLoaderAdapter({
  store,
  columns,
  capabilities: {
    filtering: { enabled: true, operators: ["eq"] },
    sorting: { enabled: true, multi: true },
    grouping: { enabled: true },
    aggregations: { enabled: true, functions: ["sum"] },
    totalCount: "exact",
  },
});
```

## Translation

- **Query → LoadOptions** (`translateQuery`): range → `skip`/`take`, sort →
  `{selector, desc}` descriptors, filter → the array DSL (`translateFilter`),
  groupBy → collapsed `group` descriptors, aggregations → `totalSummary`, and
  `groupSummary` too when grouped (the answer's `summary` becomes `aggregates`). `requireTotalCount` is always set; `requireGroupCount`
  only when grouped.
- **Filter DSL** (`translateFilter`): produces binary `[selector, token, value]`,
  combinator arrays `[expr, "and"|"or", expr, ...]`, and unary negation
  `["!", expr]`. Operator coverage matches the loadOptions tokens
  (`= <> > >= < <= contains startswith endswith`, plus `isNull`/`isNotNull` →
  `= null` / `<> null`). With the stock dialect, operators outside this set (Between, In, NotIn) surface
  as a `validation` `GridError`, and the adapter takes them out of the declared
  `filtering.operators`. So do `id-in`, `false`, `nulls: "first"`, sums by a dimension
  and computed columns: nothing is left out in silence.
- **LoadResultObject → GetRowsResponse** (`mapResult`): flat data → flat response
  with the leaf `totalCount`; `GroupItem[]` → grouped response carrying both the
  leaf `totalCount` and the top-level `groupCount` (T0.9). Each `GroupItem.summary`
  positional array is re-keyed onto the requested aggregation `as` names (a length
  mismatch is an `adapter` error) and the tree is reconstructed via the kit's
  `buildGroupRows`.

The config also takes `filterDialect` (how your server says a filter) and the other members of `Adapter`, such as
`exportRows`, `subscribe` and `sourceId`. With `capabilities.pagination: "cursor"` the adapter gives cursors that hold
the offset. `pinnedTop` and `pinnedBottom` of an answer are kept with `capabilities.pinnedRows`.

## The store seam

`DataSourceLoaderStore.load(loadOptions, ctx?)` is the only network touch-point.
`createHttpDataSourceLoaderStore({ url, fetch?, headers?, timeoutMs? })` is the
default impl: it POSTs the `LoadOptions` as a JSON body to `url` (matching the
`POST /load` endpoint of the `@bmesh/core/testing` fixture and the server
`GridRequest`/`GridResponse` contract) and throws a `DataSourceLoaderHttpError` on
a non-OK status, which the adapter maps to the correct `GridError` kind via the
kit's `mapHttpError`. Any other DevExtreme-compatible back-end can be plugged in
by implementing the seam directly.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the
[adapters](https://valascus.github.io/bmesh/adapters/) guide.
