---
"@hbfs-grid/adapter-kit": minor
"@hbfs-grid/adapter-rest": minor
"@hbfs-grid/adapter-devextreme-datasource-loader": minor
---

Add the adapter family. `@hbfs-grid/adapter-kit` ships `createCallbackAdapter` plus pure plumbing helpers (`resolveCapabilities` capability defaulting, `composeSignals` AbortSignal composition, `mapHttpError` HTTP-error mapping, `buildGroupRows` group-tree reconstruction, `rekeyAggregations`, and offset/cursor pagination helpers) and re-exports the capability-gated contract suite + Hono fixture server from `@hbfs-grid/adapter-kit` / `@hbfs-grid/adapter-kit/testing` (T0.5). `@hbfs-grid/adapter-rest` is a generic REST adapter built on the kit with overridable `encodeFilter`/`planRequest`/`mapResponse`/`fetch`/`headers` seams, proven against the `POST /rest/rows` Hono fixture. `@hbfs-grid/adapter-devextreme-datasource-loader` translates a core `Query` to/from DevExtreme `LoadOptions` behind a structural `DataSourceLoaderStore` seam (default HTTP impl over `POST /load`, no hard `devextreme` dependency), mapping the `LoadResultObject` including its `groupCount` back to `GetRowsResponse` (T0.9). Both adapters validate against the bare `Adapter` contract via the kit's capability-gated suite.
