# @bmesh/editing

**Tier: Optional integration.** Headless editing building blocks for bmesh: a bounded, locale-aware paste parser, per-cell normalisers, commit-time validators and an in-memory draft store for create-items. It depends on `@bmesh/core` only. The React editing surface lands later in phase P12.

## Install

```sh
npm install @bmesh/editing @bmesh/core
```

## Minimal example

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
