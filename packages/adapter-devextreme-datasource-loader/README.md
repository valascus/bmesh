# @hbfs-grid/adapter-devextreme-datasource-loader

**Tier: Optional adapter.** DevExtreme DataSourceLoader (loadOptions-over-HTTP)
adapter for `@hbfs-grid`, built on `@hbfs-grid/adapter-kit`. It is a wire-agnostic
`Query ⇄ LoadOptions` translator behind a structural `DataSourceLoaderStore` seam:
it translates a core `Query` into a DevExtreme `LoadOptions` object, calls
`store.load(loadOptions)`, and maps the `LoadResultObject` (including its
`groupCount`) back into a `GetRowsResponse`.

There is **no hard `devextreme` dependency** — the `LoadOptions` / `LoadResultObject`
shapes are declared structurally and are compatible with the real package's types.

Depends on `@hbfs-grid/core` + `@hbfs-grid/adapter-kit` types only; never `@hbfs-grid/react`.

> **Migration note (Phase 17).** This package was previously named
> `@hbfs-grid/adapter-devextreme`. It was renamed to
> `@hbfs-grid/adapter-devextreme-datasource-loader` to make the loadOptions-over-HTTP
> wire model explicit; the OData flavor (`@hbfs-grid/adapter-devextreme-odata`) is
> deferred to v2 and ships no stub. Update your import specifier accordingly.

## Install

```sh
npm install @hbfs-grid/adapter-devextreme-datasource-loader @hbfs-grid/adapter-kit @hbfs-grid/core
```

## Usage

```ts
import {
  createDataSourceLoaderAdapter,
  createHttpDataSourceLoaderStore,
} from "@hbfs-grid/adapter-devextreme-datasource-loader";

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
  groupBy → collapsed `group` descriptors, aggregations → `groupSummary` (grouped)
  or `totalSummary` (flat). `requireTotalCount` is always set; `requireGroupCount`
  only when grouped.
- **Filter DSL** (`translateFilter`): produces binary `[selector, token, value]`,
  combinator arrays `[expr, "and"|"or", expr, ...]`, and unary negation
  `["!", expr]`. Operator coverage matches the loadOptions tokens
  (`= <> > >= < <= contains startswith endswith`, plus `isNull`/`isNotNull` →
  `= null` / `<> null`). Operators outside this set (Between, In, NotIn) surface
  as a `validation` `GridError`, so advertise only what your server honors.
- **LoadResultObject → GetRowsResponse** (`mapResult`): flat data → flat response
  with the leaf `totalCount`; `GroupItem[]` → grouped response carrying both the
  leaf `totalCount` and the top-level `groupCount` (T0.9). Each `GroupItem.summary`
  positional array is re-keyed onto the requested aggregation `as` names (a length
  mismatch is an `adapter` error) and the tree is reconstructed via the kit's
  `buildGroupRows`.

## The store seam

`DataSourceLoaderStore.load(loadOptions, ctx?)` is the only network touch-point.
`createHttpDataSourceLoaderStore({ url, fetch?, headers?, timeoutMs? })` is the
default impl: it POSTs the `LoadOptions` as a JSON body to `url` (matching the
`POST /load` endpoint of the `@hbfs-grid/core/testing` fixture and the server
`GridRequest`/`GridResponse` contract) and throws a `DataSourceLoaderHttpError` on
a non-OK status, which the adapter maps to the correct `GridError` kind via the
kit's `mapHttpError`. Any other DevExtreme-compatible back-end can be plugged in
by implementing the seam directly.

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the
[adapters](https://hbfs-grid-io.github.io/hbfs-grid/adapters/) guide.
