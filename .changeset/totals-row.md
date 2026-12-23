---
"@bmesh/core": minor
"@bmesh/react": minor
---

Totals, opt-in: `createGrid({ totals: totals({ columns: ["amount"], by: "currency" }) })`, or the same option of `useGridApi`, sums columns over all rows that match, exactly and per currency. `<TotalsFooter>` shows them in a row that follows the columns: `<BMesh footer={<TotalsFooter />} />`, or as the last child of `<BMesh.Grid>`. One request per query (`aux: "totals"`), none for sorting, paging, grouping or hiding a column. Without the option the code is not bundled.

- New: `totals`, `api.setTotals`, `snapshot.totals` (`TotalsState`), `formatTotal`, and `totals` in `useGridSelector`. Group rows show the same sums.
- `BMesh.Footer` no longer passes the number of loaded rows off as the count. It says "About N" for an estimate, and shows nothing while there is no count or no row. `renderFooter` gets the `precision`.
- `aria-rowcount` counts the footer row, and is -1 when the adapter only estimates its count. The footer has an `aria-rowindex`.
- The empty state knows the search and the filter slots: `activeSlots` names them, and `clearFilters()` clears them too, with one request. The `scope` slot is not a filter and stays. **The slot of the column filters is now called `view` instead of `column`.** Without a filter the text is "No rows yet." (`bmesh.state.noRows`); the text for a filter without results is the new `bmesh.state.noMatch`.
- Rows of the previous query are dimmed while the new ones load (`data-bmesh-stale` on the grid, `--bmesh-stale-opacity`).
- **Fix:** `FormatContext.now()` in `formatValue` is the time in epoch ms. It was the time since the page loaded. It follows the new `clock` option of `createGrid`, and the `clock` of `useGridApi`, as cell and row rules do.
