---
title: Getting started
summary: Install bmesh, render a grid against the in-memory adapter, and add batteries.
group: start
order: 1
---

`bmesh` is a framework-agnostic data grid. The required, neutral packages are
`@bmesh/core` (pure logic) and `@bmesh/react` (a structural-CSS-only React shell).
Everything visual is optional batteries you opt into.

## Install

```sh
bun add @bmesh/core @bmesh/react
# optional batteries
bun add @bmesh/themes @bmesh/base-ui
```

## Render a grid

```tsx
import { BMesh, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";

interface Row {
  id: string;
  account: string;
  amount: number;
}

const getRowId = (row: Row): string => row.id;

const columns = defineColumns<Row>([
  { field: "account", type: "string", header: "Account", width: 240 },
  { field: "amount", type: "currency", currency: "USD", header: "Amount", width: 140 },
]);

export const Example = ({ rows }: { rows: readonly Row[] }) => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    // The grid takes its height from its container.
    <div style={{ display: "flex", flexDirection: "column", height: 400 }}>
      <BMesh adapter={adapter} columns={columns} getRowId={getRowId} aria-label="Accounts" />
    </div>
  );
};
```

One list of columns serves the adapter, which sorts and filters by it, and the grid, which shows it
([One list of columns](../columns/#one-list-of-columns)). `useLocalRows` is for rows that the browser holds; for a server,
make [another adapter](../adapters/) outside of the component. To call the grid from your own code, make its api with
`useGridApi({ adapter, columns, getRowId })` and pass `<BMesh api={api} />`.

`getRowId` gives the id of a row. **An id has to be unique, and has to stay the same for as long as the row
exists**: the selection, the open row, details and editing find their row by it. So do not use the index, or a
number that is given anew when a row goes. A row that gets another id by a live change is shown with it, but it is a
new row: its tick is gone, and under a select-all it is selected like any other. See
[Selection](../selection/).

That grid is fully functional and headless. Add `@bmesh/themes` CSS imports and the
`@bmesh/base-ui` controls when you want a styled, batteries-included experience —
see [Headless vs batteries-included](../headless-vs-batteries/) and [Theming](../theming/).
