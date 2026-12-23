# Editing: seams in the core, everything else in `@bmesh/editing`

Status: Accepted (2026-12-23). Amends ADR-0007 (editing was deferred there). Source: master plan `the v2 plan` D-18, OD-6, §7.16, §8.11, §8.12; deviations DV-12-1 to DV-12-63 in the phase plan of P12.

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

While a row is held there are two lists: the one on screen and the one of the server. Without the held rows they are the same. `held-rows.ts` keeps the difference, and the wrapped adapter (`EditChannel`) uses it for each request for rows of the list. The core has no part in it, but for one thing: a `row-move` with `origin: "save"` is applied at once.

- **It goes right before the request** that a scroll makes. The grid then drops that request before it leaves, and asks for the new rows together with those that have shifted.
  Where nobody says where it went, it waits for the answer right beside what is on screen. So nothing on screen shifts early, and a place that is not known yet loads; no row is too few.
- **Which loaded blocks are read again.** With live patches the server said where the row went: the blocks from its old place to its new one, for each of them begins or ends one row further on. Without them nobody says it: all loaded blocks. Only those on screen are read at once, the others when they come on screen. Nothing is read for a row that cannot have moved, because the query names none of the fields that changed.
- **A row that is being edited or saved does not go.** Until that is over, a page is made of the server's list as the list on screen has it: the held row is left out of the answer and put where the user has it. With live patches the place of each page is known. Without them the page is asked for with one row more on each side, and a row that is loaded already tells where it is.
- **The focus** goes with the row, or else to the row that is in its place now (INV-12). The grid does not scroll to it.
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

- It costs 22.1 KB gzip on a typical grid for cells, 17.2 for new items and 34.9 for both. The cap of ADR-0028 (14 KB) is not met; the parts and a proposal are in `docs/benchmarks/2026-12-23-editing-size.md`.
- An app that edits cells has to wrap its adapter, and a server should remember the `key` of a draft and refuse a save with an old `token`.
- Without live patches, a change of a colleague shows with the next read, and the count and the totals have a created row only then.
- The server's own patch about a created row counts as a waiting change with `deferredLive()` (ADR-0024).
- While a held row is being edited or saved, `getRows` gets offsets that are no multiple of the block size.
- A read of a row must reach the server. An answer from a cache in between can settle a doubt with an old value.
