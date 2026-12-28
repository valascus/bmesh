# Editing: seams in the core, everything else in `@bmesh/editing`

Status: Accepted (2026-12-23). Amends ADR-0007 (editing was deferred there). Source: the master plan D-18, OD-6, §7.16, §8.11, §8.12; deviations DV-12-1 to DV-12-67 in the phase plan of P12.

The users change amounts, dates and names in the list itself, and create items in rows above it, by typing or by pasting from a sheet. The main pain with other grids is a list that refreshes without a cause, and a value that is gone or wrong after a slow or lost answer. So the rule for all of editing is: **what is on screen is what the server has, or it is marked; and nothing that was typed goes without an act of the user or a word.**

## Decision

- **A package of its own.** `@bmesh/editing` is headless and needs `@bmesh/core` only. `@bmesh/editing/react` draws it. A grid that does not import them does not grow, except for the seams.
- **The seams.** The core has the edit-state channel (one writer, one `canEdit` gate for every way to start an edit), the retention of rows with an open editor, `origin: "save"` on live patches, `snapshot.drafts`, and the opt-in `keepOnTop()`. What a seam costs in every grid is saved elsewhere in the same change.
- **The app talks to the server.** `onCellEdit` and `onCreate` are functions of the app. There is no `adapter.writeCells`: a financial edit is checked, sent and answered, and never shown as done before that.
- **Editing itself asks for no rows**, with two exceptions that both have a cause: a row about which the server's state is in doubt is read again, and a create refreshes once when its rows cannot be put on top. A create can also ask which of the new rows the filter hides, and count a select-all again.

## The seams

- **Rows come in through the adapter only.** A saved row enters the grid as a `row-update` or `cell-update` patch. For that the adapter is wrapped: `createEditChannel().connect(adapter)`. The path has the ordering rules already (ADR-0016), so there is no second way for a row into the grid.
- **The editor is not a child of the React cell.** One host element is moved into the cell that is edited. The text survives a scroll, a refresh and a sort, and a grid without editing pays nothing.
- **`snapshot.drafts`** has the number of draft rows, for `aria-rowindex`, and the columns that show for them. Hiding such a column is an error; the view state does not change. At least one column of the view itself has to stay visible.

## Cell mode

- **Only an act of the user sends a value**: Enter, Tab, a press elsewhere, picking an option. Whatever else ends an editor leaves the text as a marked draft of the cell.
- **The saves of a cell go out one after another**, and of those that wait only the newest. The network cannot swap them.
- **A confirmed answer always goes to the grid**, and from then on the grid's row is the only truth. A failed save keeps the value and says why. After `saveTimeout` a save counts as failed, and as perhaps stored.
- **What cannot be put in order is a doubt**: the cell is marked, and the row read again. An answer and a patch do not say what they are older than, so the rules for it are in one place (`row-ledger.ts`).
- **A saved row stays in its place** (`afterEdit: "hold"`, OD-6) until the grid has to load more rows, and then goes to its real place (the owner, 2026-12-23).

## Where a held row goes, and what is read

The loaded blocks are always the server's list, asked for in whole blocks. What is held is only how that list is shown. `held-rows.ts` stands between the list and the renderer, on the seam that child rows and the rows on top use, and the wrapped adapter (`EditChannel`) brings it. The first version (2026-12-23) shifted offsets and cut pages to fit the list on screen; a review showed that it lost rows without live patches.

- **It goes when a place on screen has no row**, or when the end of a list without a count is on screen, and the request for that place is what sends it. A prefetch never moves a row on screen: while a held row is in view none is sent. Rows on screen that are out of date for another reason are read again all the same with live patches: the held rows stay, drawn apart, and the list under them gets its steps first. So they do when the list is read because a row has another id now ("row id"): no more rows have to load. When all held rows are out of view, they go with the prefetch.
- **With live patches** the server's own steps for the held rows are kept in order and applied before the page that is needed, or before another row's insert, delete or move. A `row-delete` of a row whose saved values do not match the filter is its exit and not a deletion: the row stays held, and its editor open.
- **Without them** nobody says where a row went. All loaded blocks in the window are read again with the new ones and land together, all or none, so no frame shows half of it. Blocks outside the window are read when they come on screen; where an old block and a new one meet, a place that is not sure loads. The held places are forgotten when the rows have landed, not when they are asked for. One plan can send several pages: the read lasts until each of them has answered, and a page that failed waits for `retry()` and starts no other request (INV-1). They are also forgotten with the blocks of their query: a view that is read anew has every row in its place.
- **A row that is being edited or saved does not go.** That is asked when the rows land, and not only when they are asked for. It is drawn beside the neighbours that it had, and left out at its own place, until that is over and rows load again.
- **The view stays.** When a row leaves from above the window, the scroll offset takes in its height, as after a refresh (INV-24). That also holds when the published rows start below the top of the screen, as after a quick scroll upwards, and when the save moves a row that is not loaded. The view does not follow a held row that goes: the rows on screen vote, as in every flat list (ADR-0019), whoever moved them.
- **The focus** goes with the row, or else to the row that is in its place now (INV-12). The grid does not scroll to it, and a screen reader hears that the row went.
- **Nothing is read** for a row that cannot have moved, because the query names none of the fields that changed and has no computed column.
- **A row that gets another id** while it is held, edited or saved is in the list once. What is edited or saved keeps its old id and its place until that is done, and the new one is not drawn beside it; then it has the new id in the same place.
- **Not held:** in a grouped view, whose groups are read again after a save (DV-12-8), and while live changes wait, where the move waits with them (ADR-0024).

## Draft mode

- **The drafts belong to a store of the app, not to a grid.** Their text, errors and requests on their way are kept with the store. A remount loses nothing and sends nothing twice. Several grids may show one store: the one that asked shows the created rows.
- **All or nothing before sending, each for itself after.** One invalid draft sends nothing. What the server refuses stays, with its errors.
- **A request that nobody answers is given up** after `createTimeout`. Its drafts say that they may have been created. A late answer still counts, except for a draft that was changed or sent again since. When the answer names fewer different rows than there are drafts without an error, no draft leaves.
- **A key per draft.** It stays the same when the draft is sent again. Only the server can tell a second try from a second item.
- **A strip between the header and the list** (the owner, 2026-12-23), at most half of the grid high and with a scroller of its own. In the scroller of the list the offset of every virtual row would depend on the height of the drafts.
- **A paste loses nothing quietly.** What did not fit, what was left out and what is not valid is said, and an invalid cell keeps its text. Lines without a tab that are pasted into a field of several lines are a text, not rows.

## Rows on top

- **Created rows are rows of the list, before its first one**, until the next sort, filter, search, params, `groupBy` or refresh. They come through the seam of the child rows, so they are selected, edited, copied and drawn like all others. It is the only order, besides the drafts, that the grid imposes by itself (INV-17).
- **Each shows once.** Its own place in the list is left out, also when its block is read later. Live changes and deletes reach it wherever it stands.
- **A failed refresh does not let them go.** They leave when rows of a refresh have landed.
- **The server says whether one of them matches the query.** A select-all ticks those that do, and counts the same ones.
- In a grouped view there is no row on top: the groups are read again, once.

## Considered options

- **An optimistic write with a rollback.** Rejected: a rollback after a lost answer is a guess, and the user has gone on by then.
- **Editing in `@bmesh/react`, or `@bmesh/react/editing`.** Rejected: the renderer would depend on editing, and every grid would carry the wiring.
- **`adapter.writeCells`** (ADR-0007). Rejected: checks, conflicts and the words for a refusal belong to the app.
- **The drafts as rows of the list, or in its scroller.** Rejected: they are in no query, and the virtual rows would need a correction everywhere.
- **A band of its own for the created rows.** Rejected: it needs its own selection, focus, editing and copy, or lacks them.
- **A refresh when rows load after a save.** Rejected: it lets the rows on top go, counts again, and drops what is on its way, also where nothing has moved.
- **Finding the place of a saved row by sorting in the browser.** Rejected: only the server knows its order (collation, ties, rows that are not loaded).
- **Keeping live patches back while a cell is edited.** Rejected after three attempts: a change of a colleague was lost, or played too late.

## Not in it

- Editing whole rows and form tables (`DraftSource` over a form library): the next stream of P12.
- `adapter.writeCells`, undo and redo, the fill handle.
- The finance app itself (the owner, 2026-12-22).

## Consequences

- On a typical grid cells cost 25.1 KB gzip, new items 17.0 and both 37.7. Council r10 (Z3) set provisional ceilings of 23,330 B for cells and 18,140 B for new items (`PF-BUNDLE-EDITING`). **Cells are 2,386 B over theirs** (25,716 B), since held rows were built anew and corrected; a hunt for dead and double code took 2,140 B minified out. The parts are in `docs/benchmarks/2026-12-23-editing-size.md`.
- An app that edits cells has to wrap its adapter, and a server should remember the `key` of a draft and refuse a save with an old `token`.
- Without live patches, a change of a colleague shows with the next read, and the count and the totals have a created row only then.
- The server's own patch about a created row counts as a waiting change with `deferredLive()` (ADR-0024).
- `getRows` gets whole blocks only, also while rows are held. A Shift range or a copy across a held row may ask for a few rows more than the range.
- A read of a row must reach the server. An answer from a cache in between can settle a doubt with an old value.

## Amendment (2026-12-28): Delete opens the editor empty

With the trigger `delete`, the Delete key opens the editor with nothing in it and sends nothing by itself. The empty value is sent like typed text, by Enter, Tab or a press elsewhere; Escape keeps the old value. Before, the key saved the empty value at once, against the rule that only those acts and a picked option send a value.

## Amendment (2026-12-28): the grid connects its own editing

`useCellEditing({ onCellEdit })` needs neither an api nor a channel, and `useGridApi({ editing })` takes what it returns. The channel stays as it is, for shells of an app and for grids of `createGrid`.

- **`@bmesh/react` knows the option by its shape** (`GridEditing`): `connectGrid(adapter, make)` makes the grid over a connected adapter, and `bindGrid(api)` says that it is on the page. It imports nothing of editing, so the rejection of "editing in `@bmesh/react`" holds. A grid without the option pays about 45 B gzip.
- **A session and a channel belong to one api**, and are made with it: React makes grids that it drops, and a new `gridKey` or `<Activity>` makes a new api. The object that the app holds stays the same and hands its calls on to the session of the grid that is on the page.
- **A new api over the same source is treated like a new adapter.** What the last session had not saved is listed in the new grid, and the answer of a save on its way counts there: stored or not sure, the row is marked and read again, because the new grid may have read it before; refused, it is told. The tokens of all sessions of a page grow together, or a server that drops old ones would drop the first save of the new grid.
- **Over another source nothing goes along** (review of 2026-12-28: the amount of one customer stood over the invoice of the next). The same source is the same adapter object of the app, or an equal `Adapter.sourceId`; only there is the same id the same row. What was typed is gone then, and said once in development; the app asks before, with `getEditing`. An adapter that is replaced in place is another source only when both have a `sourceId` and they differ, with a channel of the app too: apps swap one for the same data, for a new token, and count on their edits.
- **A grid keeps the options that it had last.** A save that waited, or whose check ended late, goes to the `onCellEdit` of its own render and never to that of the next customer. This holds for an `api` of the app too.
- **What is listed as not saved counts** for `getEditing` and `isDirty`, also after a change of the adapter. Before, a warning built on them was silent about it.
- **`api.setAdapter` connects its adapter** on such a grid, so there is no way to a grid that shows an editor and cannot take the answer. It is the one method of an api that this package replaces, before anybody has it.
- **Two grids with one `editing` are never mixed.** Each has its own session, and a method that could mean either does nothing; development says so. When one of them goes, a page in a transition for example, a grid on the same source that is still there takes over. That one had read its rows before, so it looks after the doubts of the first one too.
- **New items and the rows of a form keep `api`.** They have no channel: their values are in a store outside of the grid, and what they need of a grid is only that it is there. An option would save no line.
