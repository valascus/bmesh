---
title: Getting started
summary: Install hbfs-grid, render a grid against the in-memory adapter, and add batteries.
group: start
order: 1
---

`hbfs-grid` is a framework-agnostic data grid. The required, neutral packages are
`@hbfs-grid/core` (pure logic) and `@hbfs-grid/react` (a structural-CSS-only React shell).
Everything visual is optional batteries you opt into.

## Install

```sh
bun add @hbfs-grid/core @hbfs-grid/react
# optional batteries
bun add @hbfs-grid/themes @hbfs-grid/base-ui
```

## Render a grid

```tsx
import { InMemoryAdapter, type ColumnDef } from "@hbfs-grid/core";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "@hbfs-grid/react/styles.css";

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
  return <HBFSGrid api={api} />;
};
```

That grid is fully functional and headless. Add `@hbfs-grid/themes` CSS imports and the
`@hbfs-grid/base-ui` controls when you want a styled, batteries-included experience —
see [Headless vs batteries-included](./headless-vs-batteries).
