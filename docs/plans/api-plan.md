# Plan: a better grid package

> **State.** Written on 2026-12-25 after an audit by eight readers and five rounds of a council. Opus 5.6, Fable 5.2 and
> GPT-6.3 Astra signed this text word for word. Gemini Neon had a seat and could not vote: its key had expired.
> **The owner said on 2026-12-28: build all of it, take no feature away, and let a few milliseconds go only where that
> makes something else much better.** So O2 and O3 of section 5 go as the council proposed. O1 is not part of this plan.
> On 2026-12-28 the owner also raised the limits to the sizes after the plan (O3): the growth is the fixes, and the hunt for
> bytes is done.
> The state of each item is in section 7, the notes of the council for whoever builds it in section 8.

What to improve in bmesh, why, and what changes. The engine stays; the plan mends the places where apps,
servers and users touch it, then gives it an entrance.

## 1. The verdict

The engine is very good: named reasons for each read, one query contract, selection beyond the loaded page, exact money.
The API around it is not yet. Three faults, in this order:

1. **It can be wrong without saying so.** A group tick acts on other rows than it counts, a total shows another column's
   sum, a day filter finds nothing, a delete that needs a confirm runs without one, a filter that the adapter never
   declared is sent and may be ignored.
2. **Simple things cost the concepts of hard things.** An adapter class, `getRowId` twice, two column lists with one
   name, a channel to edit a cell, 100 lines to wire the ready-made controls.
3. **The surface is the wiring diagram.** 542 names in core, options and capability fields that do nothing, six ways in
   which a feature that is off behaves.

## 2. Rules for the work

- R1 Wrong rows, wrong sums and unconfirmed acts come before any new API (items 1 to 6 before item 7).
- R2 `remaining-work.md` holds: section 2 (one review, one round of fixes, more only for lost data or wrong rows),
  section 4 (sizes, 1 KB slack), section 8 (decisions) and section 10 (invariants). Every item adds its Changeset, its
  docs, and an ADR note where it changes a decision.
- R3 A server grid does not pay for local rows, nor a read-only grid for editing.
- R4 `fetch-scheduler.ts` and `create-grid.ts` are not split for their own sake.

## 3. The API we want

```tsx
// one list of data columns; `id` defaults to `field`, `value` in renderCell is typed by `field`
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee" },
  { field: "status", type: "string", editable: true },
  { field: "due", type: "date" },
  {
    field: "amount",
    type: "currency",
    currency: "EUR",
    renderCell: ({ value }) => <Amount text={value} />,
  },
]);
const getRowId = (row: Payment) => row.id;

// 1 local rows: a hook that gives an adapter. New `rows` go to `setData`; it is never a new source.
const adapter = useLocalRows({ rows, columns, getRowId });
<BMesh
  adapter={adapter}
  columns={columns}
  getRowId={getRowId}
  aria-label="Payments"
  style={{ height: 400 }}
/>;

// 2 a server: the same page, another adapter, made once outside of the component. It declares what it can do
const adapter = createCallbackAdapter<Payment>({
  columns,
  capabilities: { sorting: { enabled: true } },
  getRows,
});

// 3 everything together, on local rows; the save puts the new value into the app's own `rows`.
//   A server page needs an adapter that declares grouping, filtering and aggregations for this
const adapter = useLocalRows({ rows, columns, getRowId });
const editing = useCellEditing<Payment>({
  onCellEdit: async ({ rowId, field, value }) => {
    if (field !== "status") throw new Error("Only the status can be edited"); // `field` is undefined for a column without one
    await save(rowId, { [field]: value });
  },
});
const api = useGridApi({
  adapter,
  getRowId,
  editing,
  columns: [selectionColumn(), ...columns],
  initialState: { groupBy: [{ field: "status" }] },
  totals: totals({ columns: ["amount"] }),
});
return (
  <DataGrid
    api={api}
    aria-label="Payments"
    rowActions={rowActions}
    bulkActions={bulkActions}
    footer={<TotalsFooter />}
    overlay={<CellEditing session={editing} />}
    style={{ height: 480 }}
  />
);
```

`useGridApi` with `<BMesh api>` and the parts stay as the second level; `createGrid` stays.

## 4. The items, in the order of work

**1. Acts are safe (S).** `requiresConfirm` without `requestConfirm` does not run and logs an error, for row, menu and
bulk actions. The edit trigger "delete" opens the editor empty; Enter saves, Escape cancels (section 8 says what sends a
value). _Why:_ a forgotten prop can delete data. _Done:_ tests with a handler that is missing, says no, throws, says
yes, in the three places; the text in `actions-context-menu.md` is changed.

**2. Clean out (S).** Goes: `sortDebounceMs`, `gapPolicy`, `maxCachedRanges`; `refetch`; `GroupPathKey`;
`GridStateV1/V2` with their migration (the `version` field stays); the old selection forms; capability fields
`dottedPaths`, `liveUpdates`, `mutations`, `totalsDelivery`, `selectionSearchAndParams`, `projection`, and
`Query.projection`; `attachDraftSource` and core's second `DraftSource`; finance's `formatMoney` (core's is used).
`release.yml` waits for CI. _Why:_ they mislead, and every later item touches fewer names. _Done:_ a type test: none is
an export, an option, or a key of the capabilities or of `Query`, and no docs page names one; the release job needs a
green CI.

**3. Values are right (M).** Totals, group sums and selection sums resolve a clause by `field` only. Decimal texts are
compared exactly in sort, filter, min and max, mixed with numbers too. The default money format gives the text to
`Intl`, without `Number`. Dates have one reading in filter, sort and groups: a day filter means the day that the cell
shows; moments sort by the moment; a text without a zone is that day everywhere. The zone is `timeZone` on the date
column definition, default the system's, so the adapter can read it; `dateFormat.timeZone` of an overlay may not differ.
_Done:_ the lines of `probe.ts` and `probe2.ts` about numbers, totals and dates as tests; both date `it.fails` pass; two
zones and a clock change are covered.

**4. A group means its rows (L, after 3 and 5).** One canonical key per field for bucket, path, membership, the filter
that a selection sends and the filter that opens a group: the value that the filter compares (`filterValue`), decimals
and days in canonical form, 0 and -0 the same. This holds for keys made from local rows; a key that a server sent goes
back exactly as it came. `normaliseGroupKey(field, value, row)` gets the row. A change of a field that a transformed key
reads counts as a change of the group: its counts, groups and row paths are brought up to date. Equality cannot say
every group: the key is an object, `eq` is not an operator of the field, or the adapter declares that a group's path
does not filter to its rows. This is checked for each level of the path. Such a group cannot be ticked, by the checkbox,
the api or a restored selection (which says what it dropped), and it opens only when the adapter brings its rows itself
in the paging that is in use (inline, or `getGroupChildren`, which the grid does not call for cursor pages today); the
row says why. The contract suite checks INV-22 for each group of the AUTHOR'S rows and group fields (this check takes
them here, item 13 does the rest): the ids of the children that the adapter brings itself, and, where the whole path
supports equality, the ids that its path gives as a filter, are exactly those that the author expects. Where equality is
not supported it checks that none is sent and that an opening which needs one is refused. _Why:_ INV-6 is broken today:
count 1, act on 2; a group that says 1 opens with 2. _Done:_ for `1.0/1.00`, `A/a`, `1/"1"`, `0/-0` and equal `Date`s,
and after a patch to a second field that the key reads: count, selected ids, `materialiseSelection`, CSV and the opened
group (with cursor pages too) name the same rows, also with exceptions and after a refresh. For "only contains" the tick
is refused, the selection stays and no equality is sent; the group opens where the adapter brings its rows (the
in-memory adapter with offset pages, as today) and the opening is refused where it does not.

**5. The way in is checked (M).** `setSort`, `setFilter`, `applyState`, `initialState`, saved views, URL state and a new
adapter are checked against field, `groupable` and capability before anything is sent, as grouping is. A setter returns
`validation` and names the capability to declare; a restored state, and the state that meets a new adapter, drop the
clause and say so (INV-5). What is checked is the resolved query: column filters, slots and a search that becomes a
filter too. `params` that the in-memory adapter cannot use are refused. The controls follow the same rules. Nothing is
inferred. _Done:_ a table test of setter, restored state and new adapter by missing capability, unknown field and
`groupable: false`: a refused setter sends zero requests; a restore or a swap names each dropped clause and sends only
the valid query that is left, when a read is due.

**6. The way back is checked (M).** Each answer is checked where it lands: no result, a `kind` that is missing, unknown
or not the one that was asked for, no `rows` or `groups`, an id that is no text or is empty, or one id twice in ONE
answer or in local rows, is a `GridError` that says what was expected; a thrown fault is not called `network`. Each
answer is checked before a short page is completed with a further read. The grid is never `loading` for ever. Rows that
move between pages stay legal. This changes T-LV-47 on purpose. _Done:_ the malformed inputs as tests: a bad answer
settles once and recovers on retry; bad local rows are refused before anything changes, and the next good `rows` work.

**7. One list of columns, local rows, a partial start (M).** `defineColumns<Row>()`; the grid accepts a repeated schema
fact that is equal and refuses another one (ADR-0008 holds). Functions such as `filterValue` are not compared: the
adapter's count. An adapter and columns that change in one render are swapped in one step. An ignored `valueGetter` is
an error. `useLocalRows` in react: it reads `columns` and `getRowId` once; a schema fact that differs later is an error
in the console that says to remount with a `key`. `initialState` may be partial, without a version. _Done:_ type tests;
100 parent renders with the same array give no patch and no read, a new array of equal rows gives no read; new rows keep
the selection; a swap to a schema without one column, and to one with another type, shows the new rows; the bundle of a
server grid holds no `InMemoryAdapter`.

**8. React basics (M).** `locale`, `messages`, pinned rows and row formats follow their props without a read; options
that are live today stay so, a change of one that is read once warns, and a type test makes a new option choose.
`useGridEvent(api, name, handler)`; `onRowClick` and `onSelectionChange` on `<BMesh>`, no more. `className` and `style`.
`renderHeaderLabel` replaces the label while sort, resize and move stay. `"use client"` in the builds. In development
the console names an adapter that is new on every render and a grid without a size. `useColumnFilter` and
`useSelectionBanner` stop reading the whole snapshot (section 8). _Done:_ zero reads for a change of locale, messages,
pinned rows and row formats; StrictMode leaves no listener; an unrelated focus move costs these hooks no commit.

**9. One rule for a feature that is off (S).** A command returns an error result; a reader returns `undefined` or empty,
never a value that an app could save by mistake (`getViewState` gives `undefined`); nothing throws, no method or event
is absent; the text names the option and, in React, `useGridApi`. _Done:_ one table test over all options.

**10. Editing without the channel (M).** `useCellEditing` needs neither api nor channel; `useGridApi({ editing })`
connects the adapter before the grid is made and at each swap, and makes the session when it binds, again for a new api.
`@bmesh/react` knows `editing` by its shape only. The request has `field` beside `columnId`, undefined for a column
without one. _Done:_ the ordering and held-row tests pass through the new entry with only their harness changed; a swap
during a save, a new `gridKey`, StrictMode and a grid hidden and shown by `<Activity>` are covered.

**11. `<DataGrid>` in `@bmesh/base-ui` (M).** Takes `api`, `rowActions` and `bulkActions`. Toolbar with chips and bulk
bar, header menu, filter popover, select-all banner, context menu, ONE confirm dialog, live region; each can be `false`
or replaced. _Done:_ `batteries.tsx` in at most 30 lines without the test scaffolding; browser tests on it: confirm with
yes and no from row, menu and bulk, a group tick, header menu, filter popover, banner, context menu.

**12. Samples that run (M).** Four pages (local rows; server; select, filter, group, total; edit) and the combined page
of section 3, compiled and mounted by a test, shown in the docs and the README from the same files. Internals move to a
group "Internals". _Done:_ CI mounts each, and on the combined page a saved edit stays after a refresh and sits in its
right group, the totals are right, and a confirmed act reaches exactly the selected ids; no undeclared name, a height
and an accessible name in each.

**13. The kit covers the contract (M).** `createCallbackAdapter` takes every optional method, `pageSize`, `maxPageSize`
and export jobs. The contract suite takes the author's rows and columns; a check that is skipped reports as skipped.
Recipes for TanStack Query and GraphQL. _Done:_ the suite runs over two schemas.

**14. The surface (M).** Engine parts and the `_` members move to `@bmesh/core/internal`, without a promise;
`createRequestScheduler` stays public. A committed list of the exported names is checked in CI, so each new name is seen
in a review; 250 for the root of core is an aim, not a gate. _Done:_ the list is in CI; no key of `GridApi` starts with
`_`.

**15. Themes: rules once (M).** The rules read tokens and stand once, in `@layer bmesh`; light and dark set variables
only. _Done:_ pictures unchanged; a test compares declared, documented and used tokens.

**Side by side:** 1 with 2; then 3, 5 and 6; then 4 (it needs 3 and 5); then 7, 8 and 9 (all touch `use-grid-api.ts`, so
in turn); then 10, 11 and 13; then 12; then 14; 15 anywhere. **For half of it, drop from the end:** 15, 14, 13, then the
wide part of 8 (events, live props). Items 1 to 6 are never dropped, 12 stays with 7, 10 and 11, and the INV-22 check
stays in 4.

## 5. For the owner to decide

- **O1 The next feature after this plan:** two-level headers, or paste into existing cells (it needs a batch save and
  changes what sends a value, section 8). The council proposes two-level headers, because they change the column model.
  **Built on 2026-12-28** after a yes of the owner: [ADR-0029](../adr/0029-column-groups-two-level-headers.md). The column
  model did not have to change.
- **O2 Item 6** makes one id twice an error in place of a row that never loads.
- **O3 Sizes.** 313 B are left for the typical grid and 361 B for core only, slack included, and that room is for faults
  (`remaining-work.md` 4). Items 7 to 9 add to every grid. The council proposes: they may use what item 2 frees; more
  needs a yes. Each item reports its sizes. Items 3 to 6 are faults that users can see and may use the room.

## 6. Not now, never

- **Not now:** pager, undo, fill handle, general tree, other frameworks, controlled state, more `on*` props, namespaces
  on `GridApi`, folding `@bmesh/multi-grid` into core, two-level headers (O1).
- **Frozen, documented as it is:** `deferredLive()` and the held rows. No new modes, no hunt for seeds.
- **Never:** pivot, canvas, formulas; identity from the place in the array; totals from loaded rows.

## 7. State

| Item                                               | State                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Acts are safe                                    | done (2026-12-28)                                                                                                                                |
| 2 Clean out                                        | done (2026-12-28); finance's `formatMoney` stays: it writes the currency symbol, core's does not                                                 |
| 3 Values are right                                 | done (2026-12-28), with deviation 1                                                                                                              |
| 4 A group means its rows                           | done (2026-12-28); `getGroupChildren` serves cursor pages too                                                                                    |
| 5 The way in is checked                            | done (2026-12-28); the app's `scope` slot and `params` are never dropped, a swap that they do not fit is refused                                 |
| 6 The way back is checked                          | done (2026-12-28); one id twice among the lines of a row stays legal (T-TR-21)                                                                   |
| 7 One list of columns, local rows, a partial start | done (2026-12-28), with deviation 3                                                                                                              |
| 8 React basics                                     | done (2026-12-28); with it the warnings of development show under a Vite dev server                                                              |
| 9 One rule for a feature that is off               | done (2026-12-28)                                                                                                                                |
| 10 Editing without the channel                     | done (2026-12-28); edits, marks and answers never go over to another source                                                                      |
| 11 `<DataGrid>`                                    | done (2026-12-28); its parts are `false` or a function, and the faults that the review found in the parts are mended for pages wired by hand too |
| 12 Samples that run                                | done (2026-12-28); the combined sample is 83 lines, not about 70                                                                                 |
| 13 The kit covers the contract                     | done (2026-12-28)                                                                                                                                |
| 14 The surface                                     | done (2026-12-28); the root of core has 457 names, 79 moved; the rest are shown to apps or stand in a public type                                |
| 15 Themes: rules once                              | done (2026-12-28), with deviation 2                                                                                                              |

Deviation 1: item 3 does not refuse an overlay whose `dateFormat.timeZone` differs from the definition; development warns,
and a day filter keeps the zone of the definition. Reason: no feature may be lost (one adapter shown in two zones, a zone
switched live), and sending the shown zone with each day filter costs 379 B gzip on a typical grid, over the 120 B set for it.

Deviation 2: item 15 keeps only the tokens in `@layer bmesh`, the rules stay outside. Reason: with the rules in the layer, an app's `* { padding: 0 }`, Tailwind 3's preflight or Tailwind 4 loaded after the themes took the padding and lines of the grid, and no app may lose its looks.

Deviation 3: item 7 does not refuse what an overlay said before and the grid ignored: another `values`, `currency`, `timeZone`,
`serverKey`, `groupable` or `editable`, and a `valueGetter` beside a `field` or in an overlay of a column of the adapter. The
definition of the adapter counts, as before, and development warns once per column and fact. Another `field`, `type` or
`filterOperators` stays refused, and the types of `defineColumns` stay strict. Reason: the owner allows no loss, and a page that
works with such a column would no longer open.

## 8. Notes of the council for whoever builds it

They do not change the text above. Lines are of commit c83b4f33.

- **1.** The guards are `run-row-action.ts:49` and `run-bulk-action.ts:47`; the context menu goes through the first. For
  "delete", drop the `commit("blur")` after the opening (`cell-session.ts:1488-1492`). A press elsewhere still saves the
  empty value, which section 8 of `remaining-work.md` allows.
- **2.** `refetch` has callers (`action-runner.ts:54`, `use-version-pinning.ts:40`): it is `refresh({ mode: "reset" })`, and that
  mode stays. `getDraftSource` goes with `attachDraftSource`. "No docs page names one" means the removed API, not the
  word: `query-contract.md:90,106` goes, "refetch" in prose stays.
- **4.** Nothing can list the fields that a function reads. Compare the key of the row before and after the patch, or let a
  transformed key count as "may read every field", as `names-field.ts` does with `ANY`; the first keeps the rule that a
  change which the view does not name reads nothing. `selection-store.ts:900` returns early for a field that is no group
  field and needs the same. `toggleGroup` checks the path only for an `undefined` key (`group-tree-controller.ts:739`);
  the new check belongs there and where default or restored expansion opens a group. A currency column is not groupable
  by default, so the test of `1.0/1.00` sets `groupable: true`. The check of the contract suite needs a grid on the author's
  adapter, because "none is sent" and "refused" are acts of the grid.
- **5.** `groupable` is read by the toolbar only (`use-toolbar-model.ts:128-133`); its check and its default are new in core, in
  one place. `params` are refused in the grid by `Adapter.local`, not inside `getRows`: the counting harness plays a server
  with the in-memory `getRows` and carries no `local`. `setAdapter` refuses a missing column today (`create-grid.ts:604-623`);
  this item turns that into dropped clauses with a name, and item 7 then hands over adapter and columns together.
- **6.** `completePage` runs inside `request` (`fetch-scheduler.ts:548-558`), before `flights.ts` compares the kind: hand the wanted
  kind down with the request. Inline children of the wrong kind stay as T-GT-40 has them: they are part of the answer of their
  parent. The test asserts that offset 1 is never asked for after a bad first answer.
- **10.** `useGridApi` makes a new api for a new `gridKey` and after `<Activity>`: bind the session to the api, not to the first
  render.
