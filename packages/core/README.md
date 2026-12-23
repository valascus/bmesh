# @bmesh/core

**Tier: Required neutral core.** Framework-agnostic, headless grid contracts and runtime. Peer-deps nothing — this is the pure-logic foundation every other `@bmesh/*` package builds on.

## Install

```sh
npm install @bmesh/core
```

## Minimal example

```ts
import { createGrid, InMemoryAdapter, type ColumnDef } from "@bmesh/core";

interface Row {
  id: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];
const getRowId = (row: Row) => row.id;
const adapter = new InMemoryAdapter<Row>({ rows: [{ id: "1", amount: 42 }], columns, getRowId });

// The grid starts at once. Pass `enabled: false` to call `grid.start()` yourself.
const grid = createGrid<Row>({ adapter, getRowId });

const unsubscribe = grid.subscribe(() => {
  console.log(grid.getLoadedRows());
});

// When you are done with the grid:
// unsubscribe();
// grid.destroy();
```

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [headless vs batteries-included](https://valascus.github.io/bmesh/headless-vs-batteries/) guide.
