# Adapter family, authoring kit, and the export/count contracts

> **Note, 2026-12-23.** The adapter family holds. Changed: an export can describe its selection as a filter
> ([ADR-0018](./0018-scoped-selection-policies-and-range-resolution.md)); totals over all matching rows exist
> ([ADR-0022](./0022-dimensioned-aggregates-and-the-totals-row.md)); the REST adapter sends a `POST` for a filter,
> grouping, sums or cursor pages, and has no limit on the length of a URL. See the
> [Adapters](../../apps/docs/src/content/docs/adapters.md) page.

Adapters are written against the bare `Adapter` contract in `@bmesh/core`, with an **optional `@bmesh/adapter-kit`** that supplies the repetitive plumbing (capability defaulting, `AbortSignal` wiring, HTTP-error→`GridError` mapping, group-tree→`GroupRow` reconstruction, aggregation re-keying, pagination helpers, `createCallbackAdapter`) and **re-exports the capability-gated contract suite from `@bmesh/adapter-kit/testing`**. The shipped concrete adapters — `@bmesh/adapter-rest` and `@bmesh/adapter-devextreme-datasource-loader` — are built _on_ the kit, which proves the third-party path. This ADR also settles two contract changes the adapters force: a viewport-independent **`ExportRequest`** and a split between **logical-row `totalCount` and top-level `groupCount`**.

This is the adapter-authoring analogue of the headless-core + optional-batteries principle: the grid is usable against the raw contract, with an optional kit that makes authoring ergonomic.

## Adapter roster

- `@bmesh/adapter-kit` — authoring base + `createCallbackAdapter({ getRows, exportRows?, subscribe?, capabilities, columns })`; suite re-exported only from `./testing` so Vitest + the Hono fixture server stay test-only.
- `@bmesh/adapter-rest` — generic REST on the kit; one `RequestPlan { method, url, headers?, body? }` strategy with a sensible default (GET for offset/sort, POST when a filter is present or the URL exceeds a cap) and an overridable `encodeFilter` / `mapResponse`.
- `@bmesh/adapter-devextreme-datasource-loader` — the `DevExtreme.AspNet.Data` `DataSourceLoader` `loadOptions`-over-HTTP protocol, on the kit. A wire-agnostic `Query ⇄ LoadOptions` translator sits behind a structural `DataSourceLoaderStore { load(loadOptions) }` seam (so there is no hard `devextreme` dependency and the contract test injects a fake store); HTTP serialization is the default implementation of that seam.
- `@bmesh/adapter-devextreme-odata` — **deferred to a later version**; enabled by keeping the `Query ⇄ LoadOptions` translator wire-agnostic. No stub is published now. (See the ADR-0007 amendment: configuring DevExtreme's own ODataStore is distinct from the deferred standalone hand-rolled OData client.)

## Capability-gated contract suite

The shared suite (`packages/core/src/testing/adapter-contract.ts`) runs each block only when the adapter declares the capability — filtering only when `filtering.enabled`, sorting only when `sorting.enabled`, multi-sort only when `sorting.multi`, grouping/aggregation only when declared, cursor only for a cursor adapter — and drops the unconditional `filtering.enabled` assertion. The InMemory _engine_ already gates these; the gap was the _suite_ asserting them unconditionally. A reusable Hono fixture server over `contractRows` backs both the contract test and the `apps/examples` demos.

## ExportRequest

`Adapter.exportRows` previously forced a paginated `Query`, so export scopes could not be honored. The seam becomes `exportRows?(request: ExportRequest<TRow>, ctx?: { signal? })`, where `ExportRequest<TRow>` reuses `filter`/`sort`/`groupBy`/`aggregations`, **omits `range`**, and adds `scope: 'all-filtered' | 'selection'`, an optional `selection` payload (`{kind:'explicit'; rowIds}` | `{kind:'all-matching'; excludedRowIds}`), `format`, and `includePinned?`. For an all-matching selection the payload carries only `excludedRowIds`; `exportData` asserts that the originating `selection.scope.filter` canonically equals `request.filter`, and adapters treat `request.filter` as authoritative. The `loaded` scope is a client-side `exportData` scope, intentionally absent from the adapter request. Formula-injection prefix-quoting is a downstream string-cell text-writer concern, not part of the value extractor (numbers/dates stay native for XLSX).

## Row vs group counts

`GetRowsResponse.totalCount` is the **logical leaf-row count** in both flat and grouped responses; a separate **`groupCount`** carries the top-level group count for grouped responses (gated like `totalCount`). For a child query (expanding a group) both counts are scoped to the parent group. The runtime keeps `snapshot.totalCount` as the logical leaf count (selection uses it) and tracks `groupCount` separately to drive grouped pagination and scroll extent. There is no third "expanded-node" count — expansion is client-side state.

## Considered Options

- **A single `@bmesh/adapter-callback`** instead of a kit — rejected; the maintainer wants a package others build their own adapters on, and REST/DataSourceLoader build on the same base, keeping it honest.
- **One `@bmesh/adapter-devextreme` with a strategy flag** — rejected; OData is deferred to a later version, so a flag would publish a throwing stub. Separate packages keep each published surface honest.
- **Force every adapter through the full grouping/aggregation contract** — rejected; a flat REST adapter can't honor it. Capability-gate the suite.
- **A new export query DSL** — rejected; reuse `Query` minus `range`, one type, no drift.
- **A third rendered/expanded-node count** — rejected; derivable client-side, and it would push render concerns into the adapter contract.

## Consequences

- Phases 16/17 share a Task-0 (kit + capability-gated suite + fixture server) and then add an adapter each.
- The export contract (Phase 15) and grouped pagination/counts (Phases 8/17) are honest about heterogeneous adapters.
- Total/grand-total summaries (DevExtreme top-level `LoadResultObject.summary`) are deferred to a later version; the first version ships per-group summaries via `GroupRow.aggregations` (each `GroupItem.summary`), and the future home is a neutral top-level `aggregations?` on `GetRowsResponse`.

## Note, 2026-12-28: the kit covers the contract

- **The options of the kit are derived from `Adapter`.** `createCallbackAdapter` and `createVersionPinnedAdapter` take each of its optional members, and a list that TypeScript holds complete makes a new one an error until it is passed on. Only what is given is on the adapter, and all of it is used; `local` and `over`, the grid's own marks, are never taken. A wrapper that changes what `getRows` reads has to change the other reads too: the kit cannot know that it does. The REST and DataSourceLoader adapters pass the same on from their config.
- **Only `getRows` and `getGroupChildren` are pinned** to a data version. Another member that reads the source takes `getPinState().version`. While the read is stale, the selection methods and `getChildren` are refused; `exportRows` still runs, as it did, because an export is a new read.
- **The suite takes the author's rows** and expected ids beside its three, and a check that does not apply is skipped, not passed. This now holds for the filter of an unknown kind too: an adapter that declares no filtering is never sent one.
- **The HTTP adapters do not use `createFetchTransport`.** It joins two signals for every request (`AbortSignal.any`, which the adapters need only with a timeout or two signals), and its errors have other messages. It would add bytes and give the adapters nothing: retries are off without a `retry`, and they keep none.
