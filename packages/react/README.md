# @hbfs-grid/react

**Tier: Required neutral core.** React shell for hbfs-grid: structural CSS only, neutral slots, hooks, and events. Peer-deps React only — it never pulls in a design-system or vendor package (BaseUI, etc.).

## Install

```sh
npm install @hbfs-grid/react @hbfs-grid/core react react-dom
```

## Minimal example

```tsx
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { InMemoryAdapter } from "@hbfs-grid/core";
import "@hbfs-grid/react/styles.css";

interface Row {
  id: string;
  amount: number;
}

const columns = [{ id: "amount", field: "amount", type: "number" as const }];
const getRowId = (row: Row) => row.id;

export const Grid = () => {
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "1", amount: 42 }],
    columns,
    getRowId,
  });
  const api = useGridApi<Row>({ adapter, getRowId });
  return <HBFSGrid api={api} />;
};
```

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the [getting started](https://hbfs-grid-io.github.io/hbfs-grid/getting-started/) guide.

## React Compiler Policy

`@hbfs-grid/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
