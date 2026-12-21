---
title: v2 query contract
summary: Reference for the v2 adapter contract types. Contract only; behaviour lands in P7.
group: reference
order: 32
---

> **Contract only; behaviour lands in P7.** These types are exported so adapters and apps can be
> written against them now. The grid does not yet send most of these fields.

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
`ComputedColumnRequest` (`id`, `expression`, `dataType`). `ColumnValueModel` holds the per-role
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
`job`). `api.exportData` resolves to the richer `ExportDataResult`, adding `format` and `rowCount`.

```ts
const result: AdapterExportResult = { kind: "job", status: "queued", jobId: "exp-7" };
```

## View state options

`ApplyViewStateOptions` is documented with [View state](/bmesh/view-state/).
