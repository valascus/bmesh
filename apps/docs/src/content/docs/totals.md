---
title: Totals
summary: Exact sums per currency over all rows that match, in a footer row that follows the columns. One request per question.
group: guides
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
front when there is more than one. JPY has no decimals, and `–` means that there was no amount to add. If
the adapter only estimates its count it says "about", and without a count it gives no number.
`<BMesh.Footer>` does the same for the number of rows.

`renderTotal` of `TotalsFooterProps` replaces the content of a cell. It gets the `columnId`, the `value`
and the default text as `lines`. `formatTotal(value, options)` makes these lines anywhere else; its
`FormatTotalOptions` are the `locale` and the `emptyLabel` for amounts without a currency. The texts are
the messages `totals.label`, `totals.labelApproximate`, `totals.labelUncounted` and `totals.failed`
(`TotalsMessageKey`), which `setMessages` can replace; `formatTotalsMessage` fills them in, for a
footer of your own.

## When it asks

One request per question, with the reason `aux: "totals"`:

| What happens                                                                    | Requests for totals  |
| ------------------------------------------------------------------------------- | -------------------- |
| Another filter, search or params, `refresh()`, an invalidate, a start           | 1                    |
| Sort, scroll, group, fold, select, hide, show, move or pin a column, or nothing | 0                    |
| A filter that is undone before its answer                                       | 0                    |
| Live changes of a summed or filtered field, inserts and deletes                 | 1 per 500 ms at most |
| Live changes of another field                                                   | 0                    |
| `applyPending()`                                                                | 1                    |

## They belong to the rows

- While the sums of a new query load, the old ones stay, dimmed (`--bmesh-stale-opacity`). An answer
  for an older query is dropped, and one that comes before its rows waits for them.
- If the request fails, the rows stay and the footer offers "Try again". That is `api.retry()`, which
  reads the rows again only if they failed too. With the keyboard: arrow down from the header, then Enter.
- With [deferred live updates](./live-updates.md) a change that waits is not in the totals. The server
  has it already, so an answer that may contain it is not shown: the footer shows the count until
  `applyPending()`.

## The state

`api.getSnapshot().totals`, or `useGridSelector((s) => s.totals)`, is a `TotalsState`:

- `status`: `ready`, `loading` (the `values` are the last ones), `error`, `unavailable` (the adapter
  cannot sum these columns, or changes wait) or `idle` (nothing is asked for);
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
