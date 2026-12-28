# Dimensioned aggregates and the totals row

Status: Accepted (2026-12-23). Amends ADR-0013 ("total summaries deferred to a later version"). Source: the master plan D-20, §7.10, §8.6.

A finance page shows what all matching rows add up to, per currency. The row that shows it depends on column widths, pinning and the sideways scroll, so an app cannot draw it well. The sums must come from the server: only a part of the rows is loaded.

## Decision

- `AggregationClause.by` asks for one value per dimension, and `GetRowsResponse.aggregates` has the values over the full match. Money is a decimal string from the adapter to the screen; the helpers add with BigInt. The grid never adds up loaded rows.
- `totals({ columns, by })` is an option of the grid and `<TotalsFooter>` an import of its own. A grid without them has one line of wiring and a method that refuses. The option stands in front of the methods that the selection and the query already have for the same news (a refresh, a patch, a stop), so no module has a hook for it.
- The state is `snapshot.totals`. Its values always name the query they belong to.

## One request of its own, for every adapter

The plan has two ways: `inline` with the first page of rows, and `aux`. The grid uses `aux` for both. Rows and totals have different keys: a sort needs new rows and no new totals, another set of sums the reverse. A page that also brings totals would make them wait for each other, and a refresh of one page would bring sums of another moment. `totalsDelivery` stays in the capabilities and is not read.

## Never totals of another list

One rule (`judge` in `totals/totals.ts`). Totals are `ready` only when they and all rows on screen were asked for after the last thing that may have changed the data, and nothing waits that one of them has and the other does not.

- "May have changed": a push that can change the total (an empty one, an insert, a delete, or a value of a field that is summed, in `by` or in the query); a save; a refresh or an invalidate; a start; a query that was left and came back.
- Looking at the field is right for the query on screen only. The totals of a query that was left are dropped when rows of another one are asked for, because the pushes are about that one from then on.
- A push can be late. With deferred changes one that starts to wait within a second after a read may be in its answer, and nobody can know: no totals until the apply. After a quiet second, totals and rows are both from before it.
- While changes keep coming the totals stay `loading`, and the pause between requests grows from 500 ms to 5 s.
- A push that the list takes in place counts as read, once the frame that applies it has passed.
- In every other case the totals are `loading` and asked for again, at most once per 500 ms and query.
- With deferred live changes the grid can take waiting rows out of a page (ADR-0024), but not out of a sum. When another answer would not help, the totals are `unavailable` until the apply. We chose no number over a number that is almost right.
- Without pushes, only the exact counts can be compared. A change that keeps the count is not noticed until a refresh.

## Amounts

An amount that cannot be read makes the total of its dimension `unknown`: no number, in words. Leaving it out gives a wrong sum, and null already means that there was no amount. The decimals of a currency come from `Intl`. A sum with more decimals keeps them.

## Consequences

- Rejected: totals drawn by the app (it would copy the layout), sums over loaded rows (wrong for a server), and approximate money next to waiting changes.
- On a busy feed with deferred changes, a change can arrive between the rows and their totals. The footer then shows the count until the user applies.
- An adapter that answers `getRows` with rows and totals from two calls makes both for a totals request. It can look at the reason and skip the rows.

## Amendment 2026-12-28: a clause names a field

`AggregationClause.field` is a field of the rows. The aggregates looked for a column with that id first, so with a column `amount` on the field `price` next to one on the field `amount`, a total showed the sum of the other. A column without a field still goes by its id. `by` may also use the id of a column, but only where no column has a field of that name.

## Note, 2026-12-28

The capability `totalsDelivery` is removed: nothing read it.

## Note, 2026-12-28: the symbol of the column

A total of the one currency of its column is written as the cells write it, with the symbol of the locale, and its code is left out. The digits reach `Intl` as decimal text (INV-10). Nothing changes where lines differ in currency, so that a code or a symbol is said once. A column with `formatValue` is left as it was: that function needs a row. `formatTotal` knows no column and writes no symbol, and the `lines` of `renderTotal` are its lines: an app may have put a symbol of its own on them. Of the `numberFormat` of the column, what would round a digit away or hide a minus is left out. An app's own aggregation on a summed column is written the same way in the group rows, except a count.
