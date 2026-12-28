---
title: Editing
summary: Edit a cell in place and save it. A value on screen is what the server has, or it is marked.
group: features
order: 20
---

`@bmesh/editing` is an opt-in package: a grid that does not import it does not grow by more than the option. Its
core has no DOM and depends on `@bmesh/core` only; `@bmesh/editing/react` draws the editors. This page is about cells.
[New items](../create-items/) in rows above the list and [the lines of a form](../form-rows/) have pages of their own.

## Edit a cell

Mark the columns as `editable`, give what `useCellEditing` returns to the grid as `editing`, and render `<CellEditing>`
in it. This is a whole component, here over rows of the app:

```tsx
import { useState } from "react";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import { BMesh, defineColumns, useGridApi, useLocalRows } from "@bmesh/react";
import "@bmesh/editing/styles.css";

interface Payment {
  id: string;
  payee: string | null;
  amount: string | null;
  due: string | null;
}

const columns = defineColumns<Payment>([
  { field: "id", type: "string", header: "Reference" },
  { field: "payee", type: "string", header: "Payee", editable: true },
  { field: "amount", type: "currency", currency: "GBP", header: "Amount", editable: true },
  { field: "due", type: "string", header: "Due", editable: true },
]);
const getRowId = (payment: Payment) => payment.id;
const editors = { payee: { maxLength: 120, required: true }, due: { kind: "date" } } as const;

export const Payments = ({
  first,
  save,
}: {
  first: Payment[];
  save(id: string, change: Partial<Payment>): Promise<Payment>;
}) => {
  const [rows, setRows] = useState(first);
  const adapter = useLocalRows({ rows, columns, getRowId });
  const editing = useCellEditing<Payment>({
    onCellEdit: async ({ rowId, field, value }) => {
      if (field === undefined) return; // a column without a field
      const saved = await save(rowId, { [field]: value });
      setRows((all) => all.map((row) => (row.id === rowId ? saved : row)));
      return saved; // the server's row; return nothing when the value was stored as sent
    },
    rowName: (payment) => payment.id,
    editors,
  });
  const api = useGridApi({ adapter, getRowId, columns, editing });
  return (
    <BMesh
      api={api}
      aria-label="Payments"
      style={{ height: 400 }}
      overlay={<CellEditing session={editing} />}
    />
  );
};
```

A page over a server has the same lines, with its own adapter and no `setRows`: the row that `onCellEdit` returns goes
into the grid. The `editing` example runs that against a slow server that sometimes refuses.

- **`onCellEdit`** gets `rowId`, `columnId`, the exact `value`, `previous`, the `row`, a `token`, a `signal`, and `field`:
  the field of the column, `undefined` for a column that has none (one with a `valueGetter`).
- **`editing`** (`GridCellEditing`) is the same object for the life of the component. It has the methods of an
  [`EditSession`](#without-react), such as `beginEdit` and `isDirty`, for the app's buttons and warnings. Before the
  grid is there `beginEdit` returns an error, and the others say that nothing is being edited. The options of
  `useCellEditing` (`CellEditingOptions`) may change on each render.
- **The grid** connects its adapter to it before the first read, and each later one: a new `adapter`, alone or with new
  `columns`, and `api.setAdapter`. The option asks for nothing. Like other parts of the grid it is read once per
  `gridKey`, so for a page that some users may only read, leave `<CellEditing>` out or use `isEditable`.
- **Another grid on the same data** under the same hook (a new `gridKey`, a dialog that opens again, a grid that
  `<Activity>` shows again) takes over: what was not saved in the last one is listed in its corner, and the answer of a save
  on its way counts there. The data are the same when the app gives the same adapter object, or another one with the same
  `sourceId`. If the component of `useCellEditing` goes too, that is all gone; a save that was sent goes on.
- **Other data are another matter**, see [below](#before-you-change-to-other-data): nothing goes over to them.
- **One `useCellEditing` for each grid.** Two grids that get the same one stay apart: each edits, saves and marks its own
  rows. While both are there, `beginEdit` and the other methods could mean either, so they do nothing; only `getEditing`
  and `isDirty` answer for both. Development says so.

### Before you change to other data

The row "r0" of one customer is not the row "r0" of the next. So a page that goes on to another customer gives its grid
**another adapter, and a new `gridKey` with it**. Then nothing of the first customer is shown over the second one: no mark, no
text, no value of an answer that comes late. A save that was sent, or that waits for the one before it, still goes to the
`onCellEdit` that the first grid had last. What was typed and not sent is gone, and development says how many cells that were.

So ask first. `getEditing()` has every cell that is not saved, also those that are listed in the corner:

```tsx
const change = (next: Customer) => {
  const open = editing
    .getEditing()
    .filter(({ rowId, phase }) => phase !== "saving" && editing.isDirty(rowId));
  if (open.length > 0 && !confirm(`${open.length} cells are not saved. Leave them?`)) return;
  setCustomer(next);
};
```

- Name the data with `sourceId` of the adapter when the app may make its adapter anew for the same customer, as in
  `createCallbackAdapter({ sourceId: customer.id, … })`. Without it another object is other data.
- **One adapter whose `params` choose the customer** is one source to the grid. That is right only when no two customers have
  a row with the same id. Else put the customer into the row id (`getRowId`), or make an adapter for each.
- **A new `adapter` without a new `gridKey`**, or `api.setAdapter`, asks the same question of the two adapters. When both have a
  `sourceId` and they differ, nothing goes over, as above; but here a save that waits for another one, or for its check, is not
  sent any more. When one of them has none, the grid takes the rows for the same ones, as after a new token for the same data:
  what was not saved is listed, and a save that is answered then marks its row until it has been read again. So for other data give
  each adapter a `sourceId`, or change the `gridKey` too. The same holds with a [channel](#the-channel) of your own.

## Start and end

| Action            | What happens                                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start             | F2, Enter, a double click, a call (`editing.beginEdit(rowId, { columnId })`). Typing and Delete only with `editTriggers: ["type", "delete"]`. Delete opens the editor empty: it saves like typed text, and Escape keeps the old value. |
| Enter             | Validates and saves. The focus goes back to the cell.                                                                                                                                                                                  |
| Tab, Shift+Tab    | The same, then opens the next or previous editable cell, also in the next loaded row.                                                                                                                                                  |
| Escape            | Closes without saving. A dialog around the grid stays open.                                                                                                                                                                            |
| A click elsewhere | Validates and saves.                                                                                                                                                                                                                   |

**Only these acts of the user save a value.** When anything else ends the editor (the app moves the focus
or opens another editor, a live lock, an unmount), or when its cell is not on screen any more, the text
stays as a draft of that cell: marked, never sent, and there to go on with, save or discard.

One editor is open at a time. The gate is the one of the [edit seams](../edit-seams/): column
`editable`, not locked, a data row, and `isEditable` of `useCellEditing`. F2 or a double click on a locked cell emits `editRejected`.

`useCellEditing` asks [`interaction.isRowLocked`](../interaction/#locked-rows) of the grid. Its own option
`isRowLocked` is for a lock that concerns the cells alone: with both, a row is locked when **one of them** says so.
`createEditSession` without the hook knows only its own option. When a live patch locks the row of an open editor,
the editor closes, the text stays as a draft of the cell, nothing is sent, and "This item can no longer be edited"
is announced.

## Editors and values

A column is edited by its type: `text`, `money`, `number`, `date` or `select` (`CellEditorKind`).
`editors` takes a `CellEditorSpec` per column: `kind`, `options` (`CellEditorOption`), `currency` of the
row, `maxLength`, `multiline` (Shift+Enter starts a line) and `required`. Money and numbers reach `onCellEdit` as exact decimal strings and
dates as `yyyy-mm-dd`: no float arithmetic and no time zone. An empty cell is `null`. Text is trimmed.
A value that a kind cannot hold without loss is not editable: a date with a time, or a text with a line
break without `multiline`. An option picked from the list with the pointer is saved at once; the arrow
keys pass over the options, and Enter saves.

For another editor, set `renderEditor` on the column overlay. It gets an `EditorRenderContext`
(`RenderEditor` is its type):

```tsx
const columns = [
  {
    id: "account",
    renderEditor: ({ value, setValue, ref, fieldProps }) => (
      <AccountPicker {...fieldProps} ref={ref} defaultValue={value} onChange={setValue} />
    ),
  },
];
```

`setValue` takes a value, not text of a locale: a decimal string (`"1234.5"`) or a number, `yyyy-mm-dd`,
the value of an option. It renders nothing: keep the text in the editor. All callbacks belong to this one
editor and do nothing once it is closed, so a lookup may answer late. Call `preventDefault()` on Enter, Tab or
Escape to keep that key. A popup outside the cell needs the attribute `data-bmesh-editor`.

## Validation

The value is parsed first, then `validateCell(value, row, columnId)` runs; it may return a promise.
After Enter or Tab an invalid value keeps the editor open, with the message under it. After a click
elsewhere the editor closes, the cell keeps the typed text and is marked. F2 opens it again with that
text; Escape on the cell drops it (`editing.discard`).

## Saving, and answers that come late

A value that did not change is not saved ("12.5" and "12.50" are the same amount). Otherwise the cell
shows the new value as pending, and a screen reader hears "Saving". It hears "Saved" only when the cell
shows the value that was saved, and "The server has …" when the server made something else of it. A
failed save keeps the value and says why; Enter in its editor sends it again.

- **One save of a cell at a time.** The next one waits for the answer or the failure of the last, and of
  several that wait only the newest is sent; Escape on the cell takes it back. After `saveTimeout` (30
  seconds; 0 or `Infinity` for never) a save without an answer counts as failed, and as perhaps stored: the
  next one goes. Until that request has answered nothing settles the cell, not even a refresh: after Escape
  it says "Checking what the server has", and a second Escape stops the waiting. `token` grows with every
  save, so a server can drop one that arrives late.
- **Once a save is confirmed the grid's row is the only truth.** The session hands the answer over and never
  shows its own value over the grid's again. It remembers what was said about the row, and when, for one
  question: was something else said since this was asked for? If so nobody can tell which is newer, and the
  cell is marked and the row read again. That goes for the answer of a save (also for the other fields in
  it), for a row that was read, and for a live patch after a save.
- **A cell without a mark shows what the server has**, as far as the server told. When that is not sure,
  the cell says "Checking what the server has" and the row is read again, once: a save failed without a
  clear answer and its value was discarded, a live patch or another answer contradicts it, or the row went
  and came back meanwhile. The read is `getRows` with an `id-in` filter, or your `readRow`; if neither works,
  one refresh. **It has to ask the server.** An answer from a cache (a query library, a proxy) can be older
  than the save, and would settle the doubt with the old value. One read of a row runs at a time, for at most
  `saveTimeout`. A field that changes faster than it can be read keeps its mark, and is read less and less
  often (up to every 30 seconds). Escape on the cell reads again at once.
- **What it costs.** A change of a field that was not saved costs nothing. The first live patch that says
  something else about a saved field costs one mark and one read, since it may be older than the save; when
  the read agrees with it the later ones are plain news.
- Reject with a `GridError` of kind `validation`, `forbidden`, `auth` or `not-found` when the server
  refused. After any other error the value may have been stored.
- `previous` is the value the user saw when the editor opened. If the server's value is another one by
  then, or changes while the editor is open, the editor says "Changed by someone else: now …".
- An answer never undoes another cell's edit or a later live patch of another field, and a refresh that
  was read before the save does not bring the old value back.

The grid cannot know of a change that nothing told it: without live patches, someone else's change
shows with the next refresh. A request that was given up and still reaches the server later is not
noticed either; let the server check `token` or `previous`.

A copy gives what is on screen, also for a value that is not saved; with the `copier` option it gives the
saved value and says how many cells have another one on screen (`unsavedCells`). An export has the grid's rows, so only
saved values; that of the grid (`blockExport()`) counts such cells in `unsavedCells` too, also those that are marked
because nobody knows whether they were saved. `api.getRow`, the counts, the totals, the rows for a bulk action
(`materialiseSelection`) and a file that the server makes have the saved values as well, and nothing says so there:
ask `editing.getEditing()` before an export or an action, and tell your users, or do not start it while the list is not empty.

A save is never cancelled by scrolling, sorting, unmounting or `api.destroy()`. Only
`editing.destroy()` aborts its `signal`.

## What happens to an open or unsaved edit

| What changes                                                                | Open editor                                                  | Draft, pending or failed save                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Scroll, sort, refresh, a live move of the row                               | Stays, with its text.                                        | Stays on its cell.                                                                         |
| The row leaves the view (a filter, a closed group), or its column is hidden | Stays, nothing is sent. Going on elsewhere makes it a draft. | Stays.                                                                                     |
| A live patch changes the cell                                               | Keeps your text and says so.                                 | See above.                                                                                 |
| A live patch locks the row                                                  | Becomes a draft: "This item can no longer be edited".        | Stays.                                                                                     |
| A live patch deletes the row                                                | Becomes a draft: "This item was removed".                    | Stays; it shows on the cell if the row comes back.                                         |
| Another `adapter`, or another grid on the same data                         | Kept in the list, never sent.                                | Kept in the list. A save on its way still reports its answer; one that waited is not sent. |
| Another grid on [other data](#before-you-change-to-other-data)              | Gone; ask the user before.                                   | Gone. A request on its way, and one that waits for it, still goes to the server.           |
| The grid goes: unmount, a hidden `<Activity>`                               | A draft, as long as `useCellEditing` is mounted.             | The request goes on, and the next grid is told of its answer.                              |

What is not saved and cannot be seen on its cell is listed in the corner of the grid, with a button to
discard it (`editing.getView().hidden`, a `HiddenEdit` each; `editing.dismiss(id)`). Only a request on its way has no
button (`canDiscard`).

`editing.isDirty(rowId)` and `editing.getEditing()` tell what is not saved, for a warning before the
user leaves the page.

## Where the row goes

`afterEdit: "hold"` (default) leaves the row where it is, with its new value, also when the value sorts
elsewhere or the row does not match the filter any more. In that case the cell gets a sign and says "Item no
longer matches the filter" (`phase: "outside"` of its `CellMark`). The total still counts the row; a
select-all does not: the selection asks the server about the changed row, leaves it unticked, and gives an
action exactly the rows that match.

**The row stays until the grid has to load more rows of the list, and then goes to its real place.** So nothing
moves while the user works on what is loaded, and when they scroll further no row is missing and none
shows twice. A sort, a filter, a search or a refresh puts it in its place too.

- Rows that are only loaded ahead never move a row that is on screen. They are not asked for while a saved row
  is in view that has to go.
- Several saved rows go together. One that is being edited or saved stays until that is over, and goes when
  rows load after that.
- With live patches a saved row that left the filter stays too, with an editor that is open in it. A row that
  still matches the filter and is deleted is gone at once.
- The focus goes with the row. When its real place is not loaded, the row that is in its old place now gets the
  focus (the event `focus-moved` of a session without `CellEditing`), and a screen reader hears "{row} went to its
  place in the list". What is not saved in the row goes along, or is listed when the row is not on screen.
- What is on screen stays where it is. When a row leaves from above it, the scroll position changes by the
  height of that row.
- A colleague's insert, delete or move does not end it.
- In a list without a count the end of the scroller counts as a need for more rows: a saved row among the last ones
  goes, and the list goes on.
- **A row that gets another id** (a temporary one that the server replaces) while it is edited or saved keeps its
  place and its old id until that is over, and the focus stays with it. A save that goes out meanwhile has the old id in
  `rowId`, as the editor was opened with it, and the new one in `row`: a server that does not know the old id has to go
  by `row`.
- Without live patches nobody says where a saved row went. When its real place is in rows that were read before, it
  is missing there until those rows are read again, which happens when they come on screen.

What the server gets for it, always in whole blocks:

| The saved row                                | With live patches                                                   | Without                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The query does not name a field that changed | Nothing.                                                            | Nothing.                                                                                                              |
| It went somewhere else                       | The loaded blocks that its move changed, each when it is on screen. | All loaded blocks, each when it is on screen: nobody says where the row went. Those on screen come with the new rows. |
| It is being edited or saved while rows load  | The rows that are needed.                                           | The same as above. The list is read again when the answer of a save comes after the rows.                             |

**Give the adapter a timeout.** The pages that are read together land together, so one that is never answered holds
back the others, and a refresh of the user waits for it too. `createRestAdapter` and `createDataSourceLoaderAdapter` take `timeoutMs`; an
adapter of your own has to end its requests itself. A page that failed waits for `retry()`.

Limits:

- With cursor pages a row that is being edited goes to its place too when rows load, with its editor.
- With `deferredLive()` and live patches the row goes with the apply.
- A Shift range or a copy across a row that is being edited can leave that row out, after the rows around it were
  read again.

Every other live insert, delete and move happens at once, also under an open editor, which goes along with
its row.

With `"move"` the row goes to its new place: by the server's own patch, or by one refresh when the adapter
has no live patches, and never while an editor is open.

**In a grouped view `hold` ends with the answer.** For a field that the grouping, the sort, the filter and the
sums do not use, a save asks for nothing and nothing moves. For any other the grid reads the groups again, because
it cannot tell which counts and totals change: one request for the list of groups and one for each open group on
screen. With it the row goes to its place; the next editor stays open and goes along. With a search, `params` or
computed columns every field counts as used. A server that also sends the writer's own change as a live patch costs
nothing more: the session does not pass on an echo that says nothing new. When the groups could not be read after a
save, the echo reads them again.

The totals are those of the moment after the answer. A server that works them out later has to say
so, with a `group-update` patch or an invalidate: the echo of the saved row does not make the grid ask twice.

## While live changes wait

With [`deferredLive()`](../live-updates/) the changes of others wait until the user applies them. What the
user saves does not:

- The saved value shows at once. An older change of that cell that waited is over; one that comes later
  waits, and goes over the saved value with the apply. When the order is not known, the cell says "Checking
  what the server has" and its row is read.
- That row can then be newer than the list around it: a value that nothing had told yet shows at once, and
  what waits goes on waiting.
- When the answer of a save was lost, the user discards it, and a colleague has written over it meanwhile,
  the cell shows the value of the list again and the colleague's value waits.
- Entering the value that waits is a save like any other: the user has not seen it in the list yet.
- An open editor starts from the value in the list. When a newer one waits, it says "Changed by someone else:
  now …". A delete, a move or a lock of its row takes effect when the user applies: the editor goes along
  with a move, and becomes an unsent draft when its row goes or is locked.
- With `hold` the saved row stays until the apply, which puts it where the server has it. In a grouped view
  it stays in its group until then.
- Nothing that editing does applies what waits. When a doubt cannot be cleared, because the row is gone from
  the server, the list is marked as out of date.

## For a shell of your own

`useGridApi({ editing })` does two things that a page without it has to do itself: it makes the grid over a connected
adapter, and an edit session for it.

### The channel

Rows enter a grid through its adapter only. `createEditChannel()` returns an `EditChannel`; give the grid
`channel.connect(adapter)` instead of the adapter, also for a later `api.setAdapter`, and the session the channel. Without
it no cell can be edited, since there is no way to show what was saved. It also hears the adapter's live patches
(`PatchTap`); it keeps none of them back. `connect` returns the same object for the same adapter and keeps every
method of it. A channel is for one grid.

With React, `useCellEditing` takes an `api` and a `channel` too (`UseCellEditingOptions`) and returns the session of that grid:

```tsx
import { createEditChannel } from "@bmesh/editing";

const [channel] = useState(() => createEditChannel<Payment>());
const connected = useMemo(() => channel.connect(adapter), [channel, adapter]);
const api = useGridApi({ adapter: connected, getRowId });
const session = useCellEditing<Payment>({ api, channel, onCellEdit });
```

This is the way for a grid of `createGrid`, and for an app that has its `api` before its editing. Another `api` makes a
new session there, and nothing goes along from the last one. That one keeps the options that it had last for what it still sends.

An editing package of your own can be the option `editing` as well. `@bmesh/react` knows it by its shape only
(`GridEditing`): `connectGrid(adapter, make)` makes the grid with `make`, over an adapter that it may wrap, and
`bindGrid(api)` says that the grid is on the page and returns what to call when it goes. The [edit seams](../edit-seams/)
are the rest.

### Without React

`createEditSession({ api, channel, mode: "cell", onCellEdit })` is the same session
(`EditSession`, `CreateEditSessionOptions`); `useCellEditing` takes `UseCellEditingOptions` and
`CellEditing` takes `CellEditingProps`. Call `attach()`, draw `getView()` and listen to `onEvent()`.

- `getView()` is a `CellEditView`: the open `editor` (`OpenCellEditor`), `marks`, one `CellMark` per cell
  whose value is not the grid's (its `phase` is a `CellPhase`, `outside`, or `saved` until the grid has drawn
  the answer), and `hidden`.
- Call `commit("blur")` when the user leaves the editor, and `park()` when something else ends it.
- `setText(text)` on each keystroke, or `setDraft(value)` for an exact value, notifies nobody; `commit(source)` takes a `CommitSource`,
  `commitAndMove(1 | -1)` is Tab, `cancel()` is Escape.
- An `EditSessionEvent` is a text to announce, or a cell that gets the focus back.
- `onCellEdit` is an `OnCellEdit`; it gets a `CellCommitRequest`.

## Moved from this page

- <a id="create-items"></a>[Create items](../create-items/)
- <a id="which-columns"></a>[Which columns](../create-items/#which-columns)
- <a id="keys"></a>[Keys](../create-items/#keys)
- <a id="create"></a>[Create](../create-items/#create)
- <a id="paste"></a>[Paste](../create-items/#paste)
- <a id="without-react-1"></a>[New items without React](../create-items/#without-react)
- <a id="rows-on-top"></a>[Rows on top](../create-items/#rows-on-top)
- <a id="edit-the-lines-of-a-form"></a>[Edit the lines of a form](../form-rows/)
- <a id="what-the-user-can-do"></a>[What the user can do](../form-rows/#what-the-user-can-do)
- <a id="the-session"></a>[The session](../form-rows/#the-session)
- <a id="a-reset-and-what-escape-goes-back-to"></a>[A reset, and what Escape goes back to](../form-rows/#a-reset-and-what-escape-goes-back-to)
- <a id="the-checks"></a>[The checks](../form-rows/#the-checks)
- <a id="the-rules-for-a-source"></a>[The rules for a source](../form-rows/#the-rules-for-a-source)
- <a id="an-editor-for-the-whole-row"></a>[An editor for the whole row](../form-rows/#an-editor-for-the-whole-row)
- <a id="the-headless-parts"></a>[The headless parts](../create-items/#the-headless-parts)
- <a id="parse-a-paste"></a>[Parse a paste](../create-items/#parse-a-paste)
- <a id="normalisers"></a>[Normalisers](../create-items/#normalisers)
- <a id="validators"></a>[Validators](../create-items/#validators)
- <a id="draft-store"></a>[Draft store](../create-items/#draft-store)
