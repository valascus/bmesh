# @bmesh/editing

**Tier: Optional integration.** Cell editing for bmesh: open a cell with the keyboard or a double click, validate, save to the server, and show pending and failed saves, with answers that may come late or out of order. Also a bounded, locale-aware paste parser, per-cell normalisers, commit-time validators and an in-memory draft store for create-items. The main entry depends on `@bmesh/core` only; `@bmesh/editing/react` draws the editors and needs `@bmesh/react` and `@bmesh/editing/styles.css`. Creating items and row editing land later in phase P12.

## Install

```sh
npm install @bmesh/editing @bmesh/core
```

## Edit a cell

```tsx
import { createEditChannel } from "@bmesh/editing";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import "@bmesh/editing/styles.css";

const [channel] = useState(() => createEditChannel<Payment>());
const adapter = useMemo(() => channel.connect(serverAdapter), [channel]);
const api = useGridApi({ adapter, getRowId });
const session = useCellEditing({ api, channel, onCellEdit: savePayment });

<BMesh api={api} aria-label="Payments" overlay={<CellEditing session={session} />} />;
```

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
