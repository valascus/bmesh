# Editing: seams in the core, everything else in `@bmesh/editing`

Status: Accepted (2026-12-23). Amends ADR-0007 (editing was deferred there). Source: master plan `the v2 plan` D-18, OD-6, §7.16, §8.11, §8.12; deviations DV-12-1 to DV-12-57 in the phase plan of P12.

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
- **A saved row stays in its place** (`afterEdit: "hold"`, OD-6) until the grid has to load more rows, and then goes to its real place (the owner, 2026-12-23). The second half is still to be built (DV-12-23): today it goes there with the next query or refresh.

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
- **Keeping live patches back while a cell is edited.** Rejected after three attempts: a change of a colleague was lost, or played too late.

## Not in it

- Editing whole rows and form tables (`DraftSource` over a form library): the next stream of P12.
- `adapter.writeCells`, undo and redo, the fill handle.
- The finance app itself (the owner, 2026-12-22).

## Consequences

- An app that edits cells has to wrap its adapter, and a server should remember the `key` of a draft and refuse a save with an old `token`.
- Without live patches, a change of a colleague shows with the next read, and the count and the totals have a created row only then.
- The server's own patch about a created row counts as a waiting change with `deferredLive()` (ADR-0024).
- A read of a row must reach the server. An answer from a cache in between can settle a doubt with an old value.
