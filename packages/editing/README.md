# @bmesh/editing

**Tier: Optional integration.** Cell editing for bmesh: open a cell with the keyboard or a double click, validate, save to the server, and show pending and failed saves, with answers that may come late or out of order. Also a bounded, locale-aware paste parser, per-cell normalisers, commit-time validators and creating items in rows above the list, typed or pasted from a sheet and saved together. The main entry depends on `@bmesh/core` only; `@bmesh/editing/react` draws the editors and needs `@bmesh/react` and `@bmesh/editing/styles.css`. The lines of a form can be edited as rows, over a `DraftSource`: `@bmesh/editing/react-hook-form` has one for react-hook-form, an optional peer dependency, and an app writes its own for another form library.

## Install

```sh
npm install @bmesh/editing @bmesh/core
```

## Edit a cell

```tsx
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";

const editing = useCellEditing<Payment>({ onCellEdit: savePayment });
const api = useGridApi({ adapter, getRowId, editing });

<BMesh api={api} aria-label="Payments" overlay={<CellEditing session={editing} />} />;
```

`onCellEdit` gets the row id, the column, its `field` and the exact value, and returns the row as the server has it. For a
grid without `useGridApi`, connect the adapter with `createEditChannel` and make the session with `createEditSession`.

## Create items

```tsx
import { keepOnTop } from "@bmesh/core";
import { createDraftStore } from "@bmesh/editing";
import { DraftBand, useDraftSession } from "@bmesh/editing/react";

const [drafts] = useState(() => createDraftStore<Payment>({ empty: emptyPayment }));
const [options] = useState(() => ({ keepOnTop: keepOnTop() }));
const api = useGridApi({ adapter, getRowId, ...options });
const session = useDraftSession({ api, source: drafts, onCreate: createPayments });

<button onClick={() => session.addDraft()}>New item</button>
<button onClick={() => session.create()}>Create</button>
<BMesh api={api} aria-label="Payments" overlay={<DraftBand session={session} />} />;
```

## Edit the lines of a form

```tsx
import { connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";
import { linesOf } from "@bmesh/editing/react-hook-form";

const [source] = useState(() => linesOf(form, { name: "lines", key: "id", fields: ["amount"] }));
const [rows] = useState(() => connectRows({ source, columns }));
const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
const session = useRowEditing({ api, rows, newRow: emptyLine });

<BMesh api={api} aria-label="Lines" overlay={<RowEditing session={session} />} />;
```

For another form library, write a `DraftSource` and test it with `checkDraftSource` of `@bmesh/editing/testing`.

## Parse a paste

```ts
import { createDraftStore, parsePasteGrid } from "@bmesh/editing";

const store = createDraftStore<Record<string, unknown>>({ maxDrafts: 500 });
const first = store.add();

const parsed = parsePasteGrid("12/03/2026\t(1,234.50)\tpaid", {
  columns: [
    { id: "date", kind: "date" },
    { id: "amount", kind: "money" },
    { id: "status", kind: "select", options: ["Paid", "Open"] },
  ],
  startColumnId: "date",
  locale: "en-GB",
});
if (first.ok) store.applyPaste(parsed, { startDraftId: first.value });
```
