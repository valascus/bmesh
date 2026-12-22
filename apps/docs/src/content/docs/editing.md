---
title: Editing
summary: Edit a cell in place and save it, plus paste parsing, cell normalisers, validators and the draft store.
group: features
order: 20
---

`@bmesh/editing` is an opt-in package: a grid that does not import it does not grow. Its core has no
DOM and depends on `@bmesh/core` only; `@bmesh/editing/react` draws the editors. Creating items (the
Draft Band) and editing whole rows are not shipped yet.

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
also sees the adapter's live patches (`PatchTap`). `connect` returns the same object for the same
adapter and keeps every method of it.

### Start and end

|                   |                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start             | F2, Enter, a double click, `api` calls (`session.beginEdit(rowId, { columnId })`). Typing and Delete only with `editTriggers: ["type", "delete"]`. |
| Enter             | Validates and saves. The focus goes back to the cell.                                                                                              |
| Tab, Shift+Tab    | The same, then opens the next or previous editable cell, also in the next loaded row.                                                              |
| Escape            | Closes without saving. A dialog around the grid stays open.                                                                                        |
| A click elsewhere | Validates and saves.                                                                                                                               |

One editor is open at a time. The gate is the one of the [edit seams](../edit-seams/): column
`editable`, not locked (pass `isRowLocked` as in the interaction options), a data row, and
`isEditable` of the session. F2 or a double click on a locked cell emits `editRejected`.

### Editors and values

A column is edited by its type: `text`, `money`, `number`, `date` or `select` (`CellEditorKind`).
`editors` takes a `CellEditorSpec` per column: `kind`, `options` (`CellEditorOption`), `currency` of the
row, `maxLength` and `required`. Money and numbers reach `onCellEdit` as exact decimal strings and
dates as `yyyy-mm-dd`: no float arithmetic and no time zone. An empty cell is `null`. Text is trimmed.
A value that a kind cannot hold without loss, such as a date with a time, is not editable.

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

`setValue` renders nothing: keep the text in the editor. Call `preventDefault()` on Enter, Tab or
Escape to keep that key. A popup outside the cell needs the attribute `data-bmesh-editor`.

### Validation

The value is parsed first, then `validateCell(value, row, columnId)` runs; it may return a promise.
After Enter or Tab an invalid value keeps the editor open, with the message under it. After a click
elsewhere the editor closes, the cell keeps the typed text and is marked. F2 opens it again with that
text; Escape on the cell drops it (`session.discard`).

### Saving, and answers that come late

A value that did not change is not saved ("12.5" and "12.50" are the same amount). Otherwise the cell
shows the new value as pending, and a screen reader hears "Saving", then "Saved" or "Could not save"
with the reason. A failed save keeps the value; Enter in its editor sends it again.

The server's row is applied where the row is, without a request (see below for grouped views). An
answer can be older than what the grid already shows. For each field, the newer value stays:

1. Each save has a `token` that grows. The newest save of a cell decides, in whatever order the
   answers come; `token` is also in the request, so a server can drop a save that arrives late.
2. A live patch that arrived after the save was sent is newer than its answer. So are rows that were
   requested after it and answered before it.
3. An answer never undoes the edit of another cell of the row.
4. A refresh that was read before the save does not bring the old value back.

Without a row version the grid cannot tell which of two people wrote last while a save is on its way;
rule 2 then prefers what arrived later. The next refresh shows the server's value.

A save is never cancelled by scrolling, sorting, unmounting or `api.destroy()`. Only
`session.destroy()` aborts its `signal`.

### What happens to an open or unsaved edit

|                                                                             | Open editor                                         | Pending or failed save                                             |
| --------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| Scroll, sort, refresh                                                       | Stays, with its text.                               | Stays on its cell.                                                 |
| The row leaves the view (a filter, a closed group), or its column is hidden | Ends like a click elsewhere.                        | Stays; it shows when the cell does.                                |
| A live patch changes the cell                                               | Keeps your text and says "Changed by someone else". | The answer is merged as above.                                     |
| A live patch locks the row                                                  | Closes: "This item can no longer be edited".        | Stays.                                                             |
| A live patch deletes the row                                                | Closes: "This item was removed".                    | A failed one is dropped; the answer of a pending one is announced. |
| `setAdapter`                                                                | Closes, not saved: "Your change was not saved".     | Dropped; a late answer is ignored.                                 |
| `destroy`, unmount                                                          | Closes, not saved.                                  | The request goes on.                                               |

`session.isDirty(rowId)` and `session.getEditing()` tell what is not saved, for a warning before the
user leaves the page.

### Where the row goes

`afterEdit: "hold"` (default) leaves the row where it is, even when its new value sorts elsewhere,
until the next sort, filter, search or refresh. A live `row-move` of an edited row waits as well. With
`"move"` the row goes to its new place: by the server's own patch, or by one refresh when the adapter
has no live patches, and never while an editor is open.

In a grouped view the saved row leads to one request for the groups, like every live patch there,
because counts and totals can change.

### Without React

`createEditSession({ api, channel, mode: "cell", onCellEdit })` is the same session
(`EditSession`, `CreateEditSessionOptions`); `useCellEditing` takes `UseCellEditingOptions` and
`CellEditing` takes `CellEditingProps`. Call `attach()`, draw `getView()` and listen to `onEvent()`.

- `getView()` is a `CellEditView`: the open `editor` (`OpenCellEditor`) and `marks`, one `CellMark` per
  pending or failed cell.
- `setDraft(value)` on each keystroke notifies nobody; `commit(source)` takes a `CommitSource`,
  `commitAndMove(1 | -1)` is Tab, `cancel()` is Escape.
- An `EditSessionEvent` is a text to announce, or a cell that gets the focus back.
- `onCellEdit` is an `OnCellEdit`; it gets a `CellCommitRequest`.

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

A clipboard header row is data; the app can strip it. Quoted TSV fields are not interpreted.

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
`discard`, `subscribe`, `subscribeRow`, `setField`, `restoreRow`, `isEmpty`, `validateRow`,
`validateAll`, `getErrors` and `applyPaste`. `duplicate` and `insert` return `""` when refused.

`applyPaste(result, { startDraftId })` writes a `PasteGridResult` from the given draft, overwriting the
following drafts and creating new ones. It never exceeds `maxDrafts`: the overflow is dropped and
`truncated` is true on the returned `PasteApplyResult` (`applied`, `createdIds`, `updatedIds`,
`truncated`). The whole paste is a single state commit. Per-cell paste errors stay on the draft
(`getErrors`) until that field is edited.
