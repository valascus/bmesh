# @bgrid/core

**Tier: Required neutral core.** Framework-agnostic, headless grid contracts and runtime. Peer-deps nothing — this is the pure-logic foundation every other `@bgrid/*` package builds on.

## Install

```sh
npm install @bgrid/core
```

## Minimal example

```ts
import { createGrid, InMemoryAdapter } from "@bgrid/core";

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

See the [bgrid documentation](https://bgrid-io.github.io/bgrid/) and the [headless vs batteries-included](https://bgrid-io.github.io/bgrid/headless-vs-batteries/) guide.
