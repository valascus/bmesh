---
title: Totals
summary: Exact sums per currency over all rows that match, in a footer row that follows the columns. One request per question.
group: features
order: 9
---

Totals are off by default. Say what to sum with `totals()`, and show it with `<TotalsFooter>`:

```tsx
import { totals } from "@bmesh/core";
import { BMesh, TotalsFooter, useGridApi } from "@bmesh/react";

const api = useGridApi({
  adapter,
  getRowId,
  totals: totals({ columns: ["amount"], by: "currency" }),
});

return <BMesh api={api} aria-label="Payments" footer={<TotalsFooter />} />;
```

With the parts, `<TotalsFooter />` goes where `<BMesh.Footer />` does, as the last child of `<BMesh.Grid>`.
A grid that uses neither does not bundle them.

## What is summed

- All rows that match the filter, the search and the params, loaded or not. Not the selection, and not child rows.
- `by: "currency"` gives one total per currency. Amounts of different currencies are never added. With
  a list, such as `by: ["side", "currency"]`, there is one per combination; put the currency last,
  because it decides the decimals.
- Money stays text from the server to the screen: send amounts as decimal strings (`"-1234.50"`).
- The same sums appear in the group rows of a grouped view. `groupSubtotals: false` leaves them out.

The footer says "Total, 1,204 items" and shows one line per currency, sorted by code, with the code in
front when there is more than one, and always in group rows. The decimals are those of the currency, or
more when the sum has more: no digit is rounded away. `–` means that there was no amount to add. If
the adapter only estimates its count it says "about", and without a count it gives no number.
`<BMesh.Footer>` does the same for the number of rows.

A column of one currency (`type: "currency"` with a `currency`) has its symbol in the footer and in the group
rows, as in its cells, and by the `numberFormat` of the column: "€1,269.90" and no "EUR". What of that format
would round a digit away or hide the minus of a total is left out (`notation`, significant digits,
`roundingIncrement`, `signDisplay: "never"`). The code stays where a line is of another currency, or only some
lines name the currency of the column, and where the column has a `formatValue`, which needs a row. The minus
of a total is U+2212.

An aggregation of your own (`api.setAggregations`) whose `as` is a summed column takes its place in the group
rows and is written the same way. A `count` stays a plain number.

`renderTotal` of `TotalsFooterProps` replaces the content of a cell. It gets the `columnId`, the `value`
and the default text as `lines`, without the symbol of the column, so that one of your own is there once.
`formatTotal(value, options)` makes these lines anywhere else. Its
`FormatTotalOptions` are the `locale`, the `emptyLabel` for amounts without a currency, the
`unknownLabel`, and `showCode` for totals that stand next to others. The texts are
the messages `totals.label`, `totals.labelApproximate`, `totals.labelUncounted` and `totals.failed`
(`TotalsMessageKey`), which `setMessages` can replace; `formatTotalsMessage` fills them in, for a
footer of your own.

## When it asks

One request with the reason `aux: "totals"` for each of these, and never more than one per 500 ms for the
same query:

| What happens                                                                                                                     | Requests for totals |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Another filter, search or params, `refresh()`, an invalidate, a start, `applyPending()`                                          | 1                   |
| A push that can change the total: a value of a field that is summed, in `by` or in the query, an insert, a delete, an empty push | 1                   |
| A push of values of other fields only                                                                                            | 0                   |
| A save of cell editing                                                                                                           | 1                   |
| Sort, scroll, group, fold, select, hide, show, move or pin a column, or nothing                                                  | 0                   |
| A filter that is undone in the same task                                                                                         | 0                   |

## They belong to the rows

Totals are `ready` only when they and all rows on screen were asked for after the last thing that may
have changed the data, and nothing waits that one of them has and the other does not.

- In every other case the last sums stay, in the muted color (`--bmesh-stale-color`), and are asked for
  again. An answer for an older query is dropped.
- If the request fails, the rows stay and the footer offers "Try again". That is `api.retry()`, which
  reads the rows again only if they failed too. With the keyboard: arrow down from the header, then Enter.
- With [deferred live updates](../live-updates/) a change that waits is not in the totals. The server
  has it already, so an answer that may contain it is not shown: the footer shows the count until
  `applyPending()`. The same goes for a save while other changes wait.

**Changes that keep coming.** The total stays dimmed while they do: it is out of date all the time. The pause
between two requests grows from 500 ms to 5 s, and goes back once a second passed without a change.

**Pushes that come late.** A push says nothing about when it happened, and the server may have used the
change in an answer before. Without deferred updates the grid asks again. With them it cannot know which
answers have a change that waits, when it comes within a second after the last read of rows or totals (an
apply, a sort, a filter, a save, a scroll). The footer then shows the count until the next apply or refresh.
A change that comes later than that waits as usual, and the totals of the list stay. A push that is more
than a second late can still be taken for one of those.

**The limit: an adapter without `subscribe`.** Nobody tells the grid that the data changed between two
answers. It compares the exact count of the rows with that of the totals, asks once more when they
differ, and shows the row count if they still do. A change that leaves the count alone is not noticed: after
a sort, or while scrolling, rows can be newer than the totals. `refresh()` reads both again.

## Amounts that cannot be read

Decimal strings, JS numbers (by their shortest text), exponents (`"1e3"`), a plus and U+2212 are read
exactly. An amount that is none of these, such as `"(5.00)"`, `"1,000.00"` or `NaN`, makes the total of its
currency **not known**. The footer says so in words, for screen readers too (`totals.unknown`,
`totals.unknownWhy`). It is never `–`, which means that there was no amount, and never a sum without it.
A server says it with `{ dimension: "GBP", value: null, unknown: true }`.

## The state

`api.getSnapshot().totals`, or `useGridSelector((s) => s.totals)`, is a `TotalsState`:

- `status`: `ready`, `loading` (the `values` may not be those of the rows), `error`, `unavailable` (the
  adapter cannot sum these columns, changes wait, or it counts other rows) or `idle` (nothing is asked for);
- `values` by column id, `count` with its `countPrecision`, the `queryKey` they belong to, and `error`.

`api.setTotals(spec)` (`TotalsApi`) sums other columns, or none with `undefined`. The rows are not read
again, unless the view is grouped: its group rows bring their own sums. When the `totals` option of
`useGridApi` is set, change the `TotalsSpec` there; an equal one is no change, so it may be written
inline. The option itself (`TotalsModel`) has to be there when the grid is made.

## The adapter

The request is `getRows` with `aggregations`, a page of one row, no sort and no groups. Answer with
`aggregates` over the full match, by `AggregationClause.as` (the column id), and with `totalCount`:

```ts
async getRows(query, ctx) {
  const isTotals = ctx?.reason?.kind === "aux" && ctx.reason.op === "totals";
  // …
  return ok({
    kind: "flat",
    rows,
    totalCount: 1204,
    aggregates: { amount: [{ dimension: "GBP", value: "1234.50" }] },
  });
}
```

Declare `capabilities.aggregations` with `enabled`, the function `sum`, and `byDimension: true` for sums
per currency. Without it the grid does not ask, and the footer shows the count. `InMemoryAdapter` has
all of this. A server adapter does not, unless its `totals` option is on.
