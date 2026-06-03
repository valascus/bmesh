---
title: Getting started
summary: Install bgrid, render a grid against the in-memory adapter, and add batteries.
group: start
order: 1
---

`bgrid` is a framework-agnostic data grid. The required, neutral packages are
`@bgrid/core` (pure logic) and `@bgrid/react` (a structural-CSS-only React shell).
Everything visual is optional batteries you opt into.

## Install

```sh
bun add @bgrid/core @bgrid/react
# optional batteries
bun add @bgrid/themes @bgrid/base-ui
```

## Render a grid

```tsx
import { InMemoryAdapter, type ColumnDef } from "@bgrid/core";
import { BGrid, useGridApi } from "@bgrid/react";
import "@bgrid/react/styles.css";

interface Row {
  id: string;
  account: string;
  amount: number;
}

const getRowId = (row: Row): string => row.id;

const columns: ColumnDef<Row>[] = [
  { id: "account", field: "account", type: "string", header: "Account", width: 240 },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "USD",
    header: "Amount",
    width: 140,
  },
];

const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });

export const Example = () => {
  const api = useGridApi<Row>({ adapter, getRowId });
  return <BGrid api={api} />;
};
```

That grid is fully functional and headless. Add `@bgrid/themes` CSS imports and the
`@bgrid/base-ui` controls when you want a styled, batteries-included experience —
see [Headless vs batteries-included](./headless-vs-batteries).
