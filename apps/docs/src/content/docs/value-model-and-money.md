---
title: Value model and money
summary: Exact money helpers (BigInt minor units, currency scales, display formatting, splits), the per-column value model for sort, filter, search, export and copy, and how the in-memory adapter honours them.
group: reference
order: 36
---

`@bmesh/core` ships two pure modules for the v2 query surface (master plan §7.10, §7.15, D-23, D-24):
exact money helpers and the column value model. The in-memory adapter uses both.

## Money: never a float

Money values travel as decimal strings (`DecimalString`, e.g. `"-1234.50"`) or as BigInt minor
units with a scale (`DecimalParts`). Nothing on the money path uses `Number` arithmetic (INV-10).

```ts
import {
  currencyScale,
  formatDecimal,
  formatMoney,
  parseDecimal,
  splitMoney,
  sumByDimension,
} from "@bmesh/core";

parseDecimal("-1234.50"); // { ok: true, value: { minor: -123450n, scale: 2 } }
parseDecimal("12.5", 2); // { ok: true, value: { minor: 1250n, scale: 2 } }
parseDecimal(0.1); // { ok: false, error: { kind: "validation", … } }: floats are rejected
formatDecimal(-5n, 2); // "-0.05"

currencyScale("GBP"); // 2
currencyScale("JPY"); // 0

formatMoney("-1234.5", { currency: "GBP" }); // "−1,234.50" (U+2212 minus)
formatMoney("1200", { currency: "JPY" }); // "1,200"
formatMoney(null, { currency: "GBP" }); // "–" (U+2013)
formatMoney("1234.5", { currency: "EUR", locale: "de-DE" }); // "1.234,50"

sumByDimension(rows, { value: (r) => r.amount, by: (r) => r.currency });
// [{ dimension: "GBP", value: "100.10", count: 3 }, { dimension: "USD", … }]

splitMoney("100.00", 3); // { ok: true, value: ["33.33", "33.33", "33.34"] }
```

- `parseDecimal(input, scale?)` accepts `-?digits(.digits)?` with at most `MAX_DECIMAL_SCALE` (10)
  fractional digits. JS numbers, exponent notation, separators and garbage return a `validation`
  error. With `scale`, more digits than the scale is an error: it never rounds silently.
- `formatMoney(value, { currency, locale?, scale?, scales? })` (`FormatMoneyOptions`) rounds extra
  digits half away from zero, uses `MONEY_MINUS` for negatives and `EMPTY_MONEY` for empty values.
  `currencyScale(code, overrides?)` asks `Intl` (GBP 2, JPY 0, TND 3); what is no code gets 2.
- `sumByDimension(rows, options)` (`SumByDimensionOptions`) returns `DimensionSum` entries sorted
  by dimension, null last (`compareDimensions`). `by` may return an array for several dimensions;
  then each entry also carries `dimensions`. It throws a `RangeError` on a non-decimal value.
- `splitMoney(amount, parts, options?)` (`SplitMoneyOptions`) divides in minor units and puts the
  remainder on the last line, so the lines always sum to the amount (R-PRO-51).
- `DecimalAccumulator` and `rescaleMinor(minor, from, to)` are the exact building blocks behind
  these helpers.

## Column value model

Columns may declare `sortValue`, `filterValue`, `searchText`, `exportValue`, `copyValue` and
`serverKey` (D-24). `resolveColumnValues(column)` returns a `ResolvedColumnValues` with the §7.15
defaults filled in; `createColumnValuesModel(columns)` resolves a column set once and looks columns
up by id or field (`ColumnValuesModel`).

| Role   | Declared      | Default                                                                                         |
| ------ | ------------- | ----------------------------------------------------------------------------------------------- |
| sort   | `sortValue`   | field value; money columns sort as exact decimals; a derived column without one is not sortable |
| filter | `filterValue` | field value; a derived column without one is not filterable                                     |
| search | `searchText`  | display string; `false` = not searchable                                                        |
| export | `exportValue` | raw value                                                                                       |
| copy   | `copyValue`   | export value                                                                                    |
| server | `serverKey`   | field, or the id of a computed column                                                           |

`valueGetter` stays display-only: it never drives sort or filter.

```ts
import {
  compareSortKeys,
  createSearchPredicate,
  normalizeSortKey,
  remoteColumnCapability,
  resolveSortClauses,
  searchableColumnIds,
  sortRowsByKeys,
  type RemoteColumnCapability,
  type ResolvedSortClause,
  type SortKey,
} from "@bmesh/core";

const progress = {
  id: "progress",
  type: "custom",
  sortValue: (r) => r.done / r.total,
  filterValue: (r) => Math.round((r.done / r.total) * 100),
  searchText: (r) => `${r.done} of ${r.total}`,
  exportValue: (r) => `${r.done}/${r.total}`,
} satisfies ColumnDef<Row>;

remoteColumnCapability(progress); // { serverKey: undefined, sortable: false, filterable: false, searchable: false }
searchableColumnIds(columns); // text, custom and progress columns plus declared searchText, hidden ones included
```

- `searchableColumnIds(columns)` is the search field list (master plan §8.2, OD-13): visibility is
  irrelevant, so showing or hiding a column never changes the search.
- `remoteColumnCapability(column)` (`RemoteColumnCapability`) is the capability check for remote
  adapters: a derived column without `serverKey` gets no sort or filter affordance (INV-23).
- `normalizeSortKey(value)` maps null, undefined, `""` and NaN to `null` and a `Date` to epoch ms
  (`SortKey`). `compareSortKeys(a, b, direction, nulls?)` puts nulls last in both directions unless
  `nulls: "first"` (D-23).
- `sortRowsByKeys(rows, clauses, getRowId)` precomputes each `ResolvedSortClause` key once per row
  (RK-16) and breaks ties by row id. `resolveSortClauses(model, sort)` binds query clauses to a model.
- `createSearchPredicate(text, fields)` is the case-insensitive substring match after trim.

## Dimensioned aggregates

`AggregationClause.by` asks for one value per dimension combination (D-20).
`aggregateByDimension(rows, clause, columns)` evaluates one such clause. Money (decimal strings)
aggregates exactly, and numbers by their shortest text. A value that cannot be read makes that dimension
`unknown`, with `value: null`; without `unknown`, `null` means that there was no value.

## In-memory adapter behaviour

`InMemoryAdapter` honours all of the above:

- **Sort.** Null, undefined and `""` sort last in both directions; `SortClause.nulls: "first"` is
  honoured; ties break by row id. It declares `capabilities.sorting.nulls: "last"`. The
  `nullSortPolicy` option (`NullSortPolicy`) keeps the legacy `"nulls-last-asc"` (v1) behaviour,
  in which case the adapter declares `"db-default"`.
- **Value model.** Sort, filter, search and CSV export use the resolved roles. A derived column is
  sortable or filterable by its id when it declares `sortValue` or `filterValue`.
- **Dates with a time.** A `date` column compares its values as they are. That is right for days (`"2026-03-05"`). For
  text with a time, a filter on a day misses the rows of that day, and texts with different time zones sort as text.
  Say the values on the column: `filterValue: (row) => row.on.slice(0, 10)` and
  `sortValue: (row) => Date.parse(row.on)`.
- **Search.** `Query.search` (and `ExportRequest.search`) is a case-insensitive substring after
  trim over the query's `fields`. The adapter has no notion of visibility, so the grid's field list
  decides. It declares `capabilities.search: { fields: "any" }`.
- **Aggregates.** With `Query.aggregations`, the response carries top-level `aggregates` over the
  full match, and group rows carry subtotals; clauses with `by` return per-dimension lists. It
  declares `aggregations.byDimension: true` and `totalsDelivery: "inline"`.
