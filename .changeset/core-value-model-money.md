---
"@bmesh/core": minor
---

Exact money helpers and the column value model (phase v2-07, D-20, D-23, D-24, INV-10).

- New `parseDecimal`, `formatDecimal`, `formatMoney`, `currencyScale`, `sumByDimension`, `splitMoney` and friends: BigInt minor units, never `Number` arithmetic on the money path; GBP/EUR/USD 2 dp, JPY 0 dp, U+2212 minus, `–` for empty.
- New column value model (`resolveColumnValues`, `createColumnValuesModel`, `searchableColumnIds`, `remoteColumnCapability`, `sortRowsByKeys`): `sortValue`, `filterValue`, `searchText`, `exportValue`, `copyValue` and `serverKey` with the §7.15 defaults.
- `AggregationClause.by` is evaluated in memory (`aggregateByDimension`); `AggregationResult` values may now be per-dimension lists.
- **Behaviour change, `InMemoryAdapter`:** null, undefined and `""` now sort last in both directions (they used to sort first descending), ties break by row id, and `SortClause.nulls: "first"` is honoured. Pass `nullSortPolicy: "nulls-last-asc"` for the old behaviour. Sort, filter, search and CSV export now honour the column value model instead of field values only; `valueGetter` stays display-only. The adapter handles `Query.search`, returns top-level `aggregates` over the full match, and declares `sorting.nulls: "last"`, `search: { fields: "any" }` and `aggregations.byDimension: true`.
