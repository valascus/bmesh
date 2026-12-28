---
title: Create items
summary: Create items in rows above the list, typed or pasted from a sheet, and save them together. With the paste parser and the draft store behind it.
group: features
order: 20
---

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

## Which columns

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

## Keys

| Key                                  | What happens                                                           |
| ------------------------------------ | ---------------------------------------------------------------------- |
| Tab, Shift+Tab                       | The next or previous field, on to the next item, and then the grid.    |
| Enter                                | The same column of the next item. In a list it keeps its own meaning.  |
| Ctrl+Enter, Cmd+Enter                | Creates the items.                                                     |
| Escape                               | Puts the field back to what it was; pressed again it goes to the grid. |
| Alt+Shift+Enter, Alt+Shift+Backspace | Duplicates, or removes, the item. Two buttons in its row do the same.  |

## Create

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

## Paste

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

## Without React

`session.getView()` is a `DraftView` (the items, and each `DraftColumn`), `getRow(id)` a `DraftRow` and
`getCell(id, columnId)` a `DraftCell`. `subscribe`, `subscribeRow` and `subscribeCell` tell of each: typed text
tells its own cell and nothing else. `setText` takes typed text and `setValue` an exact value. A
`DraftSessionEvent` from `onEvent` is a text to announce, a field that gets the focus, or `created` with the rows, the
`draftIds` that left, and `isLate`. Call `attach()` while the drafts are on screen.

## Rows on top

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

## With cells on the same grid

Both work side by side. Cells come as `editing` of the grid, new items take the `api`, and the overlay has both:

```tsx
const editing = useCellEditing<Payment>({ onCellEdit });
const api = useGridApi({ adapter, getRowId, editing, ...options });
const session = useDraftSession<Payment>({ api, source: drafts, onCreate });
const overlay = (
  <>
    <CellEditing session={editing} />
    <DraftBand session={session} />
  </>
);
```

New items need no option of the grid but `keepOnTop`: their store is outside of it, and nothing of them goes through the
adapter. So `useDraftSession` is called after `useGridApi`, with its `api`.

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
