---
title: Query contract
summary: Reference for the adapter contract types. What a grid can send to an adapter.
group: reference
order: 32
---

> The grid sends `search`, `params`, `computedColumns` and the filter slots with the `querySurface`
> option: see [Search, filter slots and computed columns](/bmesh/query-surface/). It does not send
> `projection` yet.

## Filters and search

`FalseFilterExpr` (`{ kind: "false" }`) matches no row; `IdInFilterExpr` (`{ kind: "id-in", ids }`)
matches rows by id. Both are `FilterExpr` nodes. `JsonValue` is the JSON-serialisable type of
`Query.params`. Quick search is a `SearchSpec` (`text`, resolved `fields`, `mode: "contains"`),
kept apart from `filter`; an adapter declares `SearchCapabilities` (`fields: "any"` or a list).
`FilterSlotName` names the slots AND-merged into the filter: `scope`, `view`, `user`, `search`,
`quick:<id>`. `QueryFacet` names the facets of the canonical query key.

```ts
import type { FalseFilterExpr, IdInFilterExpr, SearchSpec } from "@bmesh/core";

const none: FalseFilterExpr = { kind: "false" };
const picked: IdInFilterExpr = { kind: "id-in", ids: ["a1", "a2"] };
const search: SearchSpec = { text: "acme", fields: ["name", "ref"], mode: "contains" };
```

## Columns

`ColumnSource` marks a computed column (`{ kind: "computed", expression }`); the server evaluates
the expression, which core treats as opaque. A query lists such columns as a
`ComputedColumnRequest` (`id`, `expression`, `dataType`, and `timeZone` of a date). `ColumnValueModel` holds the per-role
value accessors: `sortValue`, `filterValue`, `searchText`, `exportValue`, `copyValue`, `serverKey`
and flags such as `filterUnit`, `groupable` and `truncate`.

```ts
const column = {
  id: "net",
  source: { kind: "computed", expression: "gross - fee" } satisfies ColumnSource,
  serverKey: "net",
};
```

## Aggregates and money

`DecimalString` is an exact decimal such as `"-1234.50"`; never use a float on the money path.
`DimensionedAggregate` is one value for one dimension combination (`dimension`, `dimensions`,
`value`, `count`). `AggregateValue` is a number, a `DecimalString`, `null`, or a list of
`DimensionedAggregate` when the aggregation uses `by`.

```ts
const totals: AggregateValue = [
  { dimension: "GBP", value: "1200.50" as DecimalString, count: 12 },
  { dimension: "EUR", value: "300.00" as DecimalString, count: 3 },
];
```

## Selection

`SelectionFilter` is the server filter describing exactly the selected rows (`{ kind: "false" }`
or an expression with `idsOnly` and `computedColumns`). `Precision` (`exact`, `approximate`,
`unknown`) qualifies a derived count. `SelectionSummary` is the bulk-bar summary: `count`,
`precision`, `hiddenCount`, `byDimension` and `source`. `RowIdResolverCapability` is the optional
adapter capability with `getRowIds`, `countSelection` and the summary call; without `getRowIds`,
shift-range is limited to resident rows.

```ts
const summary: SelectionSummary = {
  count: 42,
  precision: "exact",
  hiddenCount: undefined,
  byDimension: [],
  source: "loaded",
};
```

## Export

A server-side export resolves to an `AdapterExportResult` (`download` with `data`, or a queued
`job`). `Adapter.exportRows` may also return the bare file, as before. `api.exportData` resolves to the
richer `ExportDataResult`, adding `format` and `rowCount`; a job has no `content` yet.

```ts
const result: AdapterExportResult = { kind: "job", status: "queued", jobId: "exp-7" };
```

## Canonical query key

`canonicalQueryKey(query, { for, projection })` (options type `CanonicalQueryKeyOptions`;
`for` is a `CanonicalKeyScope`: `"rows"`, `"groups"` or `"totals"`) returns an `AdapterResult<string>`: a pure,
structural key of a `Query` without `range`. Two queries that differ only in an order-free part
give the same key, so a filter set to a canonically equal expression is a no-op (E-9). The
normalisation per facet:

- `filter`: `and` / `or` children are sorted and de-duplicated; `in` values and `id-in` ids are
  sorted; `false`, `id-in` and `not` nodes are covered.
- `sort`: keeps clause order and includes `nulls`; a missing `nulls` equals `"last"`.
- `groupBy`: keeps level order and includes `direction`; a missing `direction` equals `"asc"`.
- `aggregations`: sorted, `by` normalised to a list. `for: "rows"` (the default) leaves them out;
  `for: "groups"` and `for: "totals"` include them, so changing the aggregations never refetches
  row blocks.
- `search`: text is trimmed, empty text means no search, fields are sorted and unique.
- `params`: keys sorted, values canonicalised recursively.
- `computedColumns`: sorted by id, including expression, data type and time zone.
- `projection`: only with `projection: "visible"`. Keep the list sticky: showing a column adds its
  id and hiding a column never removes it, so hide/show never changes the key and never fetches.

`rowBlockKey(query, isGrouped)` picks the `"groups"` key when the grid is grouped and the
`"rows"` key otherwise.

```ts
import { canonicalQueryKey, rowBlockKey } from "@bmesh/core";

const a = canonicalQueryKey({ sort: [{ field: "date", direction: "asc", nulls: "last" }] });
const b = canonicalQueryKey({ sort: [{ field: "date", direction: "asc" }] });
// a and b hold the same key.
const key = rowBlockKey({ groupBy: [{ field: "status" }], aggregations: [] }, true);
```

## View state options

`ApplyViewStateOptions` is documented with [View state](/bmesh/view-state/).

## Immediate API filters, debounced editor input

API filter calls take effect at once (master plan §6.4(b)): `setFilter`, `setColumnFilter` and
`clearAllColumnFilters` commit on the call, so an `exportData`, `selectAllMatching` or
`getEffectiveFilter` in the same tick sees the new filter. Only input-driven changes are debounced.
A filter editor passes `FilterChangeOptions` with `{ debounce: true }`, which waits `filterDebounceMs`
before committing. An immediate change flushes any pending debounced change into the same
`query-changed` fetch.

```ts
api.setColumnFilter("status", { op: "in", value: ["open"] }); // commits now
api.setColumnFilter("reference", { op: "contains", value: q }, { debounce: true }); // typing
```
