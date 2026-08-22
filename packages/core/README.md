# @bmesh/core

**Tier: Required neutral core.** Framework-agnostic, headless grid contracts and runtime. Peer-deps nothing — this is the pure-logic foundation every other `@bmesh/*` package builds on.

## Install

```sh
npm install @bmesh/core
```

## Minimal example

```ts
import { createGrid, InMemoryAdapter } from "@bmesh/core";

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

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [headless vs batteries-included](https://valascus.github.io/bmesh/headless-vs-batteries/) guide.
