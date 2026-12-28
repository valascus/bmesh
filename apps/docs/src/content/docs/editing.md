---
title: Editing
summary: Edit a cell in place and save it, create items in rows above the list, edit the lines of a form as rows, and paste from a sheet.
group: features
order: 20
---

`@bmesh/editing` is an opt-in package: a grid that does not import it does not grow. Its core has no
DOM and depends on `@bmesh/core` only; `@bmesh/editing/react` draws the editors.

## Edit a cell

Mark the columns as `editable`, connect the adapter, create a session and render `<CellEditing>`
inside the grid. The `editing` example runs this against a slow server that sometimes refuses.

```tsx
import { createEditChannel } from "@bmesh/editing";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import "@bmesh/editing/styles.css";

const [channel] = useState(() => createEditChannel<Payment>());
const adapter = useMemo(() => channel.connect(serverAdapter), [channel]);
const api = useGridApi({ adapter, getRowId });
const session = useCellEditing<Payment>({
  api,
  channel,
  onCellEdit: async ({ rowId, columnId, value, previous, token }) => {
    const response = await patchPayment(rowId, { [columnId]: value }, { previous, token });
    return response.row; // the server's row; return nothing when the value was stored as sent
  },
  rowName: (row) => row.reference,
  editors: { due: { kind: "date" }, payee: { maxLength: 120, required: true } },
});

<BMesh api={api} aria-label="Payments" overlay={<CellEditing session={session} />} />;
```

The channel is needed because rows enter a grid through its adapter only. `createEditChannel()` returns
an `EditChannel`; give the grid `channel.connect(adapter)` instead of the adapter, also for a later
`api.setAdapter`. Without it no cell can be edited, since there is no way to show what was saved. It
also hears the adapter's live patches (`PatchTap`); it keeps none of them back. `connect` returns the same
object for the same adapter and keeps every method of it.

### Start and end

| Action            | What happens                                                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start             | F2, Enter, a double click, `api` calls (`session.beginEdit(rowId, { columnId })`). Typing and Delete only with `editTriggers: ["type", "delete"]`. Delete opens the editor empty: it saves like typed text, and Escape keeps the old value. |
| Enter             | Validates and saves. The focus goes back to the cell.                                                                                                                                                                                       |
| Tab, Shift+Tab    | The same, then opens the next or previous editable cell, also in the next loaded row.                                                                                                                                                       |
| Escape            | Closes without saving. A dialog around the grid stays open.                                                                                                                                                                                 |
| A click elsewhere | Validates and saves.                                                                                                                                                                                                                        |

**Only these acts of the user save a value.** When anything else ends the editor (the app moves the focus
or opens another editor, a live lock, an unmount), or when its cell is not on screen any more, the text
stays as a draft of that cell: marked, never sent, and there to go on with, save or discard.

One editor is open at a time. The gate is the one of the [edit seams](../edit-seams/): column
`editable`, not locked, a data row, and `isEditable` of the session. F2 or a double click on a locked cell emits `editRejected`.

`useCellEditing` asks [`interaction.isRowLocked`](../interaction/#locked-rows) of the grid. Its own option
`isRowLocked` is for a lock that concerns the cells alone: with both, a row is locked when **one of them** says so.
`createEditSession` without the hook knows only its own option. When a live patch locks the row of an open editor,
the editor closes, the text stays as a draft of the cell, nothing is sent, and "This item can no longer be edited"
is announced.

### Editors and values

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

### Validation

The value is parsed first, then `validateCell(value, row, columnId)` runs; it may return a promise.
After Enter or Tab an invalid value keeps the editor open, with the message under it. After a click
elsewhere the editor closes, the cell keeps the typed text and is marked. F2 opens it again with that
text; Escape on the cell drops it (`session.discard`).

### Saving, and answers that come late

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
ask `session.getEditing()` before an export or an action, and tell your users, or do not start it while the list is not empty.

A save is never cancelled by scrolling, sorting, unmounting or `api.destroy()`. Only
`session.destroy()` aborts its `signal`.

### What happens to an open or unsaved edit

| What changes                                                                | Open editor                                                  | Draft, pending or failed save                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Scroll, sort, refresh, a live move of the row                               | Stays, with its text.                                        | Stays on its cell.                                                                         |
| The row leaves the view (a filter, a closed group), or its column is hidden | Stays, nothing is sent. Going on elsewhere makes it a draft. | Stays.                                                                                     |
| A live patch changes the cell                                               | Keeps your text and says so.                                 | See above.                                                                                 |
| A live patch locks the row                                                  | Becomes a draft: "This item can no longer be edited".        | Stays.                                                                                     |
| A live patch deletes the row                                                | Becomes a draft: "This item was removed".                    | Stays; it shows on the cell if the row comes back.                                         |
| `setAdapter`                                                                | Kept in the list, never sent.                                | Kept in the list. A save on its way still reports its answer; one that waited is not sent. |
| `destroy`, unmount                                                          | A draft, as long as the session lives.                       | The request goes on.                                                                       |

What is not saved and cannot be seen on its cell is listed in the corner of the grid, with a button to
discard it (`getView().hidden`, a `HiddenEdit` each; `session.dismiss(id)`). Only a request on its way has no
button (`canDiscard`).

`session.isDirty(rowId)` and `session.getEditing()` tell what is not saved, for a warning before the
user leaves the page.

### Where the row goes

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

### While live changes wait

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

## Create items

New items stand in rows between the header and the list, one field per column. The user types them or pastes
them from a sheet, and saves them together. The `create-items` example runs this against a server that can be
slow, refuse items, or never answer.

```tsx
import { keepOnTop } from "@bmesh/core";
import { createDraftStore } from "@bmesh/editing";
import { DraftBand, useDraftSession } from "@bmesh/editing/react";
import "@bmesh/editing/styles.css";

const [drafts] = useState(() =>
  createDraftStore<Payment>({ empty: () => ({ side: "bank", payee: null, amount: null }) }),
);
const [options] = useState(() => ({ keepOnTop: keepOnTop() }));
const api = useGridApi({ adapter, getRowId, ...options });
const session = useDraftSession<Payment>({
  api,
  source: drafts,
  onCreate: async ({ drafts, signal }) => {
    const answer = await postPayments(drafts, signal);
    return { created: answer.rows, errors: answer.errors };
  },
  editors: { due: { kind: "date" }, payee: { maxLength: 120 } },
  confirmDiscard: (ids) => askTheUser(`Discard ${ids.length} items?`),
});

<button onClick={() => session.addDraft()}>New item</button>
<button onClick={() => session.create()}>Create</button>
<BMesh api={api} aria-label="Payments" overlay={<DraftBand session={session} />} />;
```

**Make the store once, outside of the grid.** It has what the user typed. The text that is not a value yet, the
errors and a request on its way belong to it as well, so a grid that is made anew goes on where the last one
was, and nothing is sent twice. Two grids may show the same store: the created rows go to the one that asked. A `DraftSession` from `useDraftSession` (`UseDraftSessionOptions`) or
`createDraftSession` (`CreateDraftSessionOptions`) belongs to one grid.

### Which columns

The column definition says it: `creatable: { required: true }` for a value that an item needs, `creatable: false`
for one that the server makes, and `creatable: { fixedBy: "…" }` for one that the app has set (put its value into
`empty`). Without `creatable` a column can be filled in when it has a `field` and its type has an editor. Those
that cannot be filled in show the value that the draft began with, or what `renderReadOnly` of `DraftBandProps`
returns. The editors are those of the cells: `editors` takes the same `CellEditorSpec`, and `renderEditor` of the
column overlay works here too (`setField` writes a sibling field; `commit` and `cancel` do nothing). Whatever has
the focus in it, also a plain focusable element, gets its keys first; the grid takes none of them.

A required column that the view hides shows while there are items. The view does not change: no
`columnsChange`, nothing in `getViewState()`. Hiding it meanwhile returns a `validation` error; the column chooser and the column
menu say "(shown while you create items)".
`session.getView().forcedColumns` names them, for a sentence such as "Payee is shown while you create items".

### Keys

| Key                                  | What happens                                                           |
| ------------------------------------ | ---------------------------------------------------------------------- |
| Tab, Shift+Tab                       | The next or previous field, on to the next item, and then the grid.    |
| Enter                                | The same column of the next item. In a list it keeps its own meaning.  |
| Ctrl+Enter, Cmd+Enter                | Creates the items.                                                     |
| Escape                               | Puts the field back to what it was; pressed again it goes to the grid. |
| Alt+Shift+Enter, Alt+Shift+Backspace | Duplicates, or removes, the item. Two buttons in its row do the same.  |

### Create

`session.create()` checks every item that is not empty. An item that has only what `empty` or the seed of
`addDraft(seed)` gave it is empty. It returns a `CreateOutcome`:

- `empty`: there was nothing to create. `busy`: a create is running.
- `invalid`: `invalidCount` items have errors, nothing was sent, and the focus is on the first error. From then
  on the errors follow what is typed. An error of a column that is not on screen stands below its item.
- `created`: `createdIds`, and in `hiddenByQuery` how many of them the search and the filters hide (undefined when
  the adapter has no `matches`, or the grid no `keepOnTop`).
- `partial`: the same, and `failed` items are still there with their errors.
- `error`: every item is still there.

`onCreate` (`OnCreate`) gets a `CreateRequest` and returns a `CreateResult`: the rows as the server has them, and one
error for each item that was not created, with the `field` it is about when there is one. The rows come in the order
of the items, each once. **Name every item that
was refused.** When fewer rows come back than items are left, nobody can tell which were created: then all of them
stay and say so.

**When the answer is late, or never comes.** While a request is on its way its items cannot be changed; others
can be added. After `createTimeout` (30 seconds; 0 or `Infinity` for never) it is given up. Its items can be
changed again and say that they may have been created. The same goes for an error of any kind but `validation`,
`forbidden`, `auth` and `not-found`. When the answer comes after all, what it created leaves the drafts and shows
in the list; an item that was changed since stays, and says that it was created without the last changes. Each
item has a `key` that stays the same when it is sent again: **let the server remember it**, and an item is never
created twice.

Created rows show on top of the list, with the class of `CREATED_CLASS`, until the next sort, filter, search,
params, `groupBy` or refresh; see [below](#rows-on-top). In a grouped view, or without the `keepOnTop` option, the
grid is refreshed once instead. Nothing else asks for rows, so without live patches the count and the totals have
the new items after the next refresh. With `deferredLive()` the server's own patch about a created row counts as a
change that waits.

### Paste

The text of a sheet goes from the field that has the focus over the columns to the right and the items below, and
adds items for the rest, all in one step. A single value goes in where the caret is. So does a text of several
lines, when the field is `multiline` and the text has no tab and is not the copy of a grid: two lines of a note
stay one note. With tabs they are the rows of a sheet, there too. `session.paste(target, text)`
returns a `PasteOutcome`, and a screen reader hears it: how many rows, and what was left out.

- At most 500 rows, and never more items than the store may have (`truncated`).
- Columns that cannot be filled in are passed over (`skippedColumns`); cells past the last one are dropped
  (`droppedCells`).
- A cell that is no valid value keeps its text, with an error. A text that is too long is not cut.
- Amounts and dates are read in the locale of the grid. What a bmesh grid copied is read as it was written
  (`copied`).

### Without React

`session.getView()` is a `DraftView` (the items, and each `DraftColumn`), `getRow(id)` a `DraftRow` and
`getCell(id, columnId)` a `DraftCell`. `subscribe`, `subscribeRow` and `subscribeCell` tell of each: typed text
tells its own cell and nothing else. `setText` takes typed text and `setValue` an exact value. A
`DraftSessionEvent` from `onEvent` is a text to announce, a field that gets the focus, or `created` with the rows, the
`draftIds` that left, and `isLate`. Call `attach()` while the drafts are on screen.

### Rows on top

`keepOnTop()` of `@bmesh/core` is a grid option of its own (`KeepOnTopModel`); with it the methods of
`KeepOnTopApi` work. Without it `keepOnTop` and `releaseKeepOnTop` return an error and
`getKeepOnTopIds` is empty:

```ts
const grid = createGrid({ adapter, getRowId, keepOnTop: keepOnTop() });
grid.keepOnTop([createdRow, "id-of-a-loaded-row"]);
grid.getKeepOnTopIds();
grid.releaseKeepOnTop();
```

The rows stand above the list, the newest first, at most 500. They are ordinary rows: they can be selected,
edited and copied, and live changes and deletes reach them. Each shows once, because its own place in the list is
left out. While that place was not read yet, `aria-rowcount` is -1: nobody knows whether the server's count has
the row already. A refresh lets the rows go when its first rows land; one that fails keeps them. A select-all has
those that match the filter: the server is asked, as for pinned rows.

`snapshot.drafts` (`DraftsState`) has the number of items that are being created and the columns that show for
them.

## Edit the lines of a form

A form can show its lines in a grid and edit each as a whole. The form library has the values, the rules and the
errors; the grid shows them. Nothing goes to a server: each key goes to the form, and the app sends the form.
The `row-mode` example has this with react-hook-form, a rule across the lines, amounts that the form
calculates, and a paste.

```tsx
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { ColumnDef } from "@bmesh/core";
import { columnErrors, connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";
import { linesOf } from "@bmesh/editing/react-hook-form";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";

interface Line {
  key: string;
  text: string | null;
  amount: string | null;
}

const columns: readonly ColumnDef<Line>[] = [
  { id: "text", field: "text", type: "string", header: "Text", editable: true },
  { id: "amount", field: "amount", type: "number", header: "Amount", editable: true },
];
const editors = { text: { maxLength: 40 }, amount: { required: true } };
const errorsOf = columnErrors({ columns, editors });

export const Lines = ({ first, send }: { first: Line[]; send(lines: Line[]): void }) => {
  const form = useForm<{ lines: Line[] }>({
    defaultValues: { lines: first },
    resolver: (values) => {
      const wrong = values.lines.map((line) =>
        Object.fromEntries(
          Object.entries(errorsOf(line)).map(([field, message]) => [field, { type: "x", message }]),
        ),
      );
      const isValid = wrong.every((errors) => Object.keys(errors).length === 0);
      return isValid ? { values, errors: {} } : { values: {}, errors: { lines: wrong } };
    },
  });
  const [source] = useState(() =>
    linesOf(form, { name: "lines", key: "key", fields: ["text", "amount"] }),
  );
  const [rows] = useState(() => connectRows({ source, columns }));
  const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
  const session = useRowEditing({
    api,
    rows,
    editors,
    newRow: () => ({ key: crypto.randomUUID(), text: null, amount: null }),
  });
  const submit = async () => {
    if (await session.validateAll()) send(form.getValues("lines"));
  };
  return (
    <>
      <BMesh api={api} aria-label="Lines" overlay={<RowEditing session={session} />} />
      <button onClick={() => session.addRow()}>Add a line</button>
      <button onClick={submit}>Send</button>
    </>
  );
};
```

`linesOf` comes from an entry of its own, and only this entry needs react-hook-form (7.90 or later). It takes the
form and `LinesOptions`, and gives a `DraftSource` with all that row mode can use (`FormLines`):

- `name`: where the list is, as "lines" or "invoice.lines". A form with several lists has a source for each.
- `key`: the field that tells the lines apart. Each line has a text of its own in it, which stays the same when a server
  sends the line again. Two lines with the same key are reported with `console.error`.
- `fields`: what the rules of the form are about. `commitRow` checks these fields; `validateAll` checks the whole form.
- `limits`: the fewest and the most lines.
- `calculate(lines)`: what follows from all lines, as a running total. It runs after every change.
- `fillIn(field, value)`: what the form fills in when the user changes a field.

Make it once, in `useState`. There is nothing to end: it listens to the form only while a grid shows the lines, and reads
what changed when one comes back. Until then nothing is calculated. The types `LinesForm`, `FormLine` and `LineKey` are
for a function of your own around it. The lists,
plain objects and dates in a line are copied. Anything else, as a file, a `Map`, a function or an object of a class, stays
the same one; to change it, write another one into the form. A copy of a line
(`duplicateRow`) gets a new UUID as its key and keeps the rest; to change more, replace `duplicate` of the source, as the
`row-mode` example does.

An error of a whole line is shown as the message of its row, and goes when the line changes. A server's errors, which the
app sets with `form.setError`, go from the form too when their value changes, so it can be sent again without a resolver.
With `shouldUnregister: true` the list is empty after the mount, as with `useFieldArray`.

**Another form library.** Write a `DraftSource` for it: an object with `getRowIds`, `getRow`, `setField`, `validateRow`,
`getErrors`, `subscribe` and `restoreRow`; the rest is optional. Its [rules](#the-rules-for-a-source) are below, and
`checkDraftSource` tests them. Without a form library, give `createDraftStore()` to `connectRows` (`ConnectRowsOptions`,
`RowSource`).

A grid edits cells or rows, not both. It offers no sort, filter or group for the lines: their order is that of the
form. Amounts are kept as exact text and dates as `yyyy-mm-dd`; a `Date` object in the form is not a valid date
here.

### What the user can do

| Action                  | What happens                                                                 |
| ----------------------- | ---------------------------------------------------------------------------- |
| Enter, F2, double click | Opens the row, with the focus in that field. Several rows can be open.       |
| Enter                   | Checks the row and closes it. With an error it stays open, on the first one. |
| Escape                  | Puts the row back as it was. A row that was only just added goes.            |
| Tab, Shift+Tab          | The next or previous field, then that of the next open row, then out.        |
| Paste of a sheet        | Fills the cells to the right and below, and adds rows for the rest.          |

What a paste left out (rows over the maximum, cells that do not fit or cannot be changed) is said below the field, and
to a screen reader. A cell with a wrong value keeps it, and is marked when the row is checked.

A press outside leaves a row open. An open row that is scrolled away keeps what was typed; its fields are made
again when it comes back, except in the row with the focus.

### The session

`useRowEditing` (`UseRowEditingOptions`) makes a `RowSession`; `createRowSession` (`CreateRowSessionOptions`) is the
same without React. `editors` takes the `CellEditorSpec` of the cells, and `renderEditor` of a column works here too.
What `interaction.isRowLocked` of the grid, `isRowLocked` here or `editable` of the column refuses cannot be changed.

- `openRow(id, { columnId, focus })`: for rows that are open from the start, call it for each, with the focus for
  the first only.
- `commitRow(id)` returns a `CommitOutcome`: `committed`, `invalid`, `busy` (the same values are being checked),
  `superseded` (the row changed meanwhile), `failed` (the check threw) or `closed`. `cancelRow(id)` is Escape.
- `validateAll()` checks the form, opens the rows with errors and focuses the first. It is true only for a form that
  is still the one that was checked. `reopenInvalid()` does the opening alone, for errors that came another way: in
  `onInvalid` of `handleSubmit`, or after `form.setError` with what a server refused.
- `addRow(seed, index)`, `duplicateRow(id)` and `removeRow(id)` stay within `limits` of the source, and say so when
  they refuse. `canAdd()` and `canRemove()` are for the app's buttons.
- `paste({ rowId, columnId }, text)` is the paste; without a target it adds rows at the end. For a file:
  `session.paste({}, csvToPaste(csv), { copied: true })`. Leave `copied` out when the amounts of the file have a
  decimal comma: then they are read in the locale of the grid.

`getView()` is a `RowView`, `getRow(id)` a `RowState` and `getCell(id, columnId)` a `DraftCell`; `onEvent` tells of a
`RowSessionEvent`. A `RowTarget` is a row and a column.

### A reset, and what Escape goes back to

After `form.reset(fresh)` an open row stays open and shows the new values; what was typed in it is gone. Escape goes
back to the new values, and never to those from before the reset. The same goes for a whole line that the app writes. A
row that is not in the new lines closes. A single field that the app writes while the row is open, as one that it
looked up, goes back with the rest of the row.

### The checks

Each column checks its own value: a number, a date, `required`, `maxLength`. **Give these checks to the rules of the
form too**, with `columnErrors` (`ColumnErrorsOptions`) as above. Text that is no value, such as "12x", goes to the
form as it was typed, and a form that is sent by its own submit button would send it. That holds for a field too that
another one has locked meanwhile: the row says which one it is. "1.50" is no number for a German user, but it is one in
the notation of the form; it goes there as "?1.50", so that no rule takes it for 1.5.

A check may answer late. The user can type on; that ends the check, and Enter asks again. An old answer closes
nothing and moves no focus. A check that never answers leaves the row open.

An error of a field without a column, and one of `getRootError()`, are said for the row and for the form. To a
screen reader each field says its error, and the form's is an alert. When the form refuses and no error is in the lines,
the alert says that nothing was sent.

### The rules for a source

Row mode depends on them, and `checkDraftSource` (`DraftSourceTrial`) tests them in any test runner:

```ts
import { checkDraftSource } from "@bmesh/editing/testing";

const problems = await checkDraftSource({
  create: () => sourceOf(makeForm()), // three lines or more, all valid
  field: "amount",
  valid: "7",
  invalid: "12x",
  newRow: makeLine,
});
expect(problems).toEqual([]);
```

1. `getRow` gives another object after a change of the row, and the same one otherwise; `getRowIds` the same array
   until rows come, go or move.
2. `restoreRow` writes the row as given, then calculates what is calculated, in every row. What the form only fills
   in for a choice is not filled in again.
3. `getErrors` is about the values of now. **`trigger` of react-hook-form does not do this by itself when rules answer
   late:** it writes the errors of an old answer, and on the wrong line when one above was removed. `linesOf`
   therefore keeps the errors by the key of the line.
4. A check may throw: the row stays open and says so.
5. A form whose rows can be replaced from outside has `getBase`: what it got last for the row, which is what Escape goes
   back to. Without it Escape would write the old values over the new ones. `checkDraftSource` cannot test this.

`batch(run)` is optional: with it a paste is one change of the form, and not one for each cell.

### An editor for the whole row

```tsx
<RowEditing session={session} renderRowEditor={(context) => <LineEditor context={context} />} />
```

`RowEditingProps` takes it. The editor gets a `RowEditorContext`: the `row`, `setValue(columnId, value)`, `error(columnId)`,
`groupProps`, `fieldProps(columnId)` with the id and the aria attributes, `errorId(columnId)` for the element that says
the error, `commit` and `cancel`. Give `ref` to the element that takes the focus; it may come after the data is loaded.
The editor has the height of the row, and stays while the row is open.

In a `renderEditor` of a single column, `commit` and `cancel` do nothing: Enter and Escape in it do that for the row.

## The headless parts

```ts
import {
  createDraftStore,
  decimalPlaces,
  isGridPaste,
  maxLength,
  parsePasteGrid,
} from "@bmesh/editing";
```

## Parse a paste

`parsePasteGrid(text, context)` turns clipboard text into normalised cells. It never throws and is
bounded: `DEFAULT_MAX_PASTE_ROWS` (500) rows, `DEFAULT_MAX_CELL_CHARS` (200) characters per text cell
and `DEFAULT_MAX_PASTE_BYTES` (1 MiB) of text. Use `isGridPaste(text)` to decide whether a clipboard is a
grid (it contains a TAB or a newline) or a plain single value.

```ts
const result = parsePasteGrid(clipboardText, {
  columns: [
    { id: "date", kind: "date" },
    { id: "amount", kind: "money" },
    { id: "status", kind: "select", options: ["Open", "Matched"] },
    { id: "side", kind: "select", options: ["Left", "Right"], creatable: false },
  ],
  startColumnId: "date",
  locale: "en-GB",
});
```

`ParsePasteGridContext` takes the visible columns in display order, the column the user pasted into
(`startColumnId`), the `locale`, and optional `maxRows`, `maxCellChars`, `maxBytes` and `messages`.
Each `PasteColumn` has a `kind` (`PasteColumnKind`: `text`, `money`, `number`, `date`, `select`).

CR is removed, trailing blank lines are dropped, and TAB and newline values are spread from the start
column over the visible creatable columns. The `PasteGridResult` has:

- `rows`: normalised cells aligned with `columnIds`. A row can be shorter than `columnIds`; the cells it
  does not cover are left alone. `null` is an empty cell (it clears the field) or a cell that failed.
- `truncated`: more than `maxRows` rows were pasted and the excess was dropped.
- `skippedColumns`: non-creatable columns (`creatable: false`) the paste spanned; the cells map onto the
  next creatable column.
- `droppedCells`: cells past the last available column.
- `errors`: one `PasteError` per failing cell or for the whole paste. Its `code` is a
  `PasteErrorCode`: `unknown-option`, `invalid-number`, `invalid-date`, `too-long`, or for a whole
  paste `too-large` (text over 1 MiB is refused with no rows), `invalid-input`,
  `unknown-start-column` and `no-creatable-columns`. Messages come from the core catalog
  (`editing.paste.*`).

A clipboard header row is data; the app can strip it. The quote that the formula guard put before `=`, `+`, `-`
or `@` is taken off.

Pass `copied: isCopiedCells(event.clipboardData)` for what [`cellCopy()`](../export-print/) wrote: its amounts have
a point as decimal separator, whatever the `locale` says, and its quoted cells may have tabs and line ends. All
other text is read by the `locale`, so `1.234` is 1234 for a German user. There a quoted cell of several lines is
one cell only when that is certain, as in the text of Excel, or when the lines make a table no other way. In
doubt each line stays a row.

## Normalisers

Each pasted cell goes through `normaliseCell(column, text, context)`, which dispatches to the per-kind
normalisers. They return a `NormaliseResult`: `{ ok: true, value }` (`null` for empty) or
`{ ok: false, code }` with a `NormaliseFailure`. `NormaliseContext` carries the `locale` and the cell cap.

- `normaliseNumber(text, locale)`: an exact decimal string via `parseDecimal`, never a float, up to 10
  decimal places. `(1,234.50)`, a leading `-` and U+2212 are negative; currency symbols are ignored;
  grouping and decimal separators follow the locale, so `1.234,50` is `1234.50` in `de-DE` and invalid
  in `en-GB`. An empty cell is `null` (clearing a money cell sends `null`).
- `normaliseDate(text, locale)`: a timezone-free `yyyy-mm-dd` string built from the digits, no `Date`.
  Accepts ISO, `dd.mm.yyyy` (always day first), and `a/b/yyyy` or `a-b-yyyy` in the locale's order
  (`03/04/2026` is 3 April in `en-GB` and 4 March in `en-US`). Impossible dates fail.
- `normaliseOption(text, options)`: case-insensitive, returns the canonical label. An unknown option
  fails (`unknown-option`) instead of being dropped silently.
- `normaliseText(text, maxChars)`: trimmed and capped at 200 characters.

## Validators

Commit-time validators return a message or `undefined` (a `CellValidator`). Messages resolve through
the core catalog, so they follow the app's overrides (`EditingMessageOptions`: `messages`, `locale`).

```ts
decimalPlaces(2)("12.345"); // "Enter a number with up to two decimal places"
decimalPlaces(0)("12.5"); // "Enter a whole number" (JPY)
maxLength(120)("x".repeat(121)); // "Use 120 characters or fewer"
```

Pair `decimalPlaces` with `currencyScale` from `@bmesh/core` for the currency's decimals.

## Draft store

`createDraftStore(options)` is an in-memory `DraftSource` (the contract a grid draft band or a form
adapter implements) for create-items. `DraftStoreOptions` are `maxDrafts` (default
`DEFAULT_MAX_DRAFTS`, 500), `empty`, `validate` and `dependencies`. Drafts are independent of grid
queries and keep stable ids (`draft-1`, `draft-2`, never reused).

```ts
const store = createDraftStore<Row>({ maxDrafts: 500, empty: () => ({ amount: null }) });
const first = store.add(); // AdapterResult<string>; err (validation) at maxDrafts
store.subscribeRow(draftId, () => rerenderOneRow());
store.applyPaste(result, { startDraftId }); // one commit, one notification
```

A `DraftStore` offers `add`, `get`, `list` (a `Draft` is `{ id, row }`), `duplicate`, `remove`,
`removeAll`, `discard`, `subscribe`, `subscribeRow`, `setField`, `restoreRow`, `isEmpty`, `validateRow`,
`validateAll`, `getErrors` and `applyPaste`. `duplicate` and `insert` return `""` when refused.

`applyPaste(result, { startDraftId })` writes a `PasteGridResult` from the given draft, overwriting the
following drafts and creating new ones. It never exceeds `maxDrafts`: the overflow is dropped and
`truncated` is true on the returned `PasteApplyResult` (`applied`, `createdIds`, `updatedIds`,
`truncated`). The whole paste is a single state commit. Per-cell paste errors stay on the draft
(`getErrors`) until that field is edited.
