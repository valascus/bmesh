---
title: Editing
summary: Headless paste parsing, cell normalisers, validators and the draft store (React editing lands later in P12).
group: features
order: 20
---

`@bmesh/editing` is a **headless core**; React editing lands later in P12. This page covers the pure
parts that exist today: they depend on `@bmesh/core` only and have no DOM. The grid-facing pieces (the
edit session, the Draft Band, editors) are not shipped yet.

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
