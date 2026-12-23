# Dimensioned aggregates and the totals row

Status: Accepted (2026-12-23). Amends ADR-0013 ("total summaries deferred to v2"). Source: master plan `the v2 plan` D-20, §7.10, §8.6.

A finance page shows what all matching rows add up to, per currency. The row that shows it depends on column widths, pinning and the sideways scroll, so an app cannot draw it well. The sums must come from the server: only a part of the rows is loaded.

## Decision

- `AggregationClause.by` asks for one value per dimension, and `GetRowsResponse.aggregates` has the values over the full match. Money is a decimal string from the adapter to the screen; the helpers add with BigInt. The grid never adds up loaded rows.
- `totals({ columns, by })` is an option of the grid and `<TotalsFooter>` an import of its own. A grid without them has one line of wiring and a method that refuses. The option stands in front of the methods that the selection and the query already have for the same news (a refresh, a patch, a stop), so no module has a hook for it.
- The state is `snapshot.totals`. Its values always name the query they belong to.

## One request of its own, for every adapter

The plan has two ways: `inline` with the first page of rows, and `aux`. The grid uses `aux` for both. Rows and totals have different keys: a sort needs new rows and no new totals, another set of sums the reverse. A page that also brings totals would make them wait for each other, and a refresh of one page would bring sums of another moment. `totalsDelivery` stays in the capabilities and is not read.

## Never totals of another list

- An answer is shown when the rows of its query are. Until then the old values are marked `loading`.
- A change of the query aborts the request, and its late answer is dropped. A change that is undone in time shows the old values again.
- An answer from before a live change is shown as `loading`, and asked for again, at most twice a second.
- With deferred live changes the list on screen is older than the server. The grid can take waiting rows out of a page (ADR-0024), but not out of a sum. So a sum that may have one is not shown (`unavailable`) until the apply. We chose no number over a number that is almost right.

## Consequences

- Rejected: totals drawn by the app (it would copy the layout), sums over loaded rows (wrong for a server), and approximate money next to waiting changes.
- On a busy feed with deferred changes, a change can arrive between the rows and their totals. The footer then shows the count until the user applies.
- An adapter that answers `getRows` with rows and totals from two calls makes both for a totals request. It can look at the reason and skip the rows.
