---
title: Getting started
summary: Install bmesh and see your first grid. Then one page for each task.
group: start
order: 1
---

`bmesh` is a data grid. `@bmesh/core` holds the logic and `@bmesh/react` draws it, with structural CSS only.
Themes, ready-made controls, a server adapter and editing are packages that you add when you want them.

These pages go in order, and each builds on the one before:

1. This page: rows in the browser.
2. [Rows from a server](../server-data/).
3. [Select, filter, group and total](../select-and-total/).
4. [Edit a cell](../edit-a-cell/).
5. [Everything together](../everything-together/).

## Install

In a React 19 app with TypeScript. For a new one: `npm create vite@latest my-grid -- --template react-ts`,
then `cd my-grid` and `npm install`; `npm run dev` shows it.

```sh
npm install @bmesh/core @bmesh/react react react-dom
```

## A first grid

Save this as `src/Payments.tsx`:

```tsx
import { BMesh, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";

interface Payment {
  id: string;
  payee: string;
  due: string;
  amount: string; // money as a decimal text: no float on the way
}

const rows: readonly Payment[] = [
  { id: "p1", payee: "Northwind", due: "2027-01-08", amount: "1250.00" },
  { id: "p2", payee: "Fabrikam", due: "2027-01-15", amount: "80.10" },
  { id: "p3", payee: "Contoso", due: "2027-02-01", amount: "19.90" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "due", type: "date", header: "Due", width: 140 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    <BMesh
      adapter={adapter}
      columns={columns}
      getRowId={getRowId}
      aria-label="Payments"
      style={{ height: 400 }}
    />
  );
};
```

And show it: replace what is in `src/main.tsx` with

```tsx
import { createRoot } from "react-dom/client";
import { Payments } from "./Payments";

createRoot(document.getElementById("root")!).render(<Payments />);
```

- **A height.** The grid takes its height from `style` (or `className`), or from its container.
- **A name.** `aria-label` is what a screen reader calls the grid.
- **One list of columns** serves the adapter, which sorts and filters by it, and the grid, which shows it
  ([One list of columns](../columns/#one-list-of-columns)).
- **An id for each row** (`getRowId`). It has to be unique, and has to stay the same for as long as the row
  exists: the selection, the open row, details and editing find their row by it. So do not use the index. See
  [Selection](../selection/).
- **Define `columns` and `getRowId` outside of the component.** `useLocalRows` follows new `rows` and reads
  the rest once.

Click a header to sort. The grid has no look yet: that is the next step.

## Give it a theme

```sh
npm install @bmesh/themes
```

Add two files to the imports of `src/Payments.tsx`:

```ts
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
```

and name the theme on an element above the grid. The simplest is the page itself: give the `<html>` tag of
`index.html` the attribute. That also reaches menus and dialogs, as they are drawn in `<body>`:

```html
<html lang="en" data-bmesh-theme="light">
```

Without `data-bmesh-theme` the theme paints nothing. The files are:

| File                                    | What it holds                                           |
| --------------------------------------- | ------------------------------------------------------- |
| `@bmesh/react/styles.css`               | The structure. A grid always needs it                   |
| `@bmesh/themes/tokens.css`              | A default for every colour and size, menus and popovers |
| `@bmesh/themes/light.css`, `dark.css`   | `data-bmesh-theme="light"` or `"dark"`                  |
| `@bmesh/themes/density-compact.css`     | `data-bmesh-density="compact"`                          |
| `@bmesh/themes/density-comfortable.css` | `data-bmesh-density="comfortable"`                      |
| `@bmesh/editing/styles.css`             | The editors of [an editable cell](../edit-a-cell/)      |

A theme of your own, the other files and every token are on the [theming page](../theming/). Whether you want
ready-made controls at all is [your choice](../headless-vs-batteries-note/).

**Next:** [Rows from a server](../server-data/).
