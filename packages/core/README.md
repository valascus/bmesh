# @hbfs-grid/core

**Tier: Required neutral core.** Framework-agnostic, headless grid contracts and runtime. Peer-deps nothing — this is the pure-logic foundation every other `@hbfs-grid/*` package builds on.

## Install

```sh
npm install @hbfs-grid/core
```

## Minimal example

```ts
import { createGrid, InMemoryAdapter } from "@hbfs-grid/core";

interface Row {
  id: string;
  amount: number;
}

const columns = [{ id: "amount", field: "amount", type: "number" as const }];

const adapter = new InMemoryAdapter<Row>({
  rows: [{ id: "1", amount: 42 }],
  columns,
  getRowId: (row) => row.id,
});

const grid = createGrid<Row>({ adapter, getRowId: (row) => row.id });
grid.start();
```

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the [headless vs batteries-included](https://hbfs-grid-io.github.io/hbfs-grid/headless-vs-batteries/) guide.
