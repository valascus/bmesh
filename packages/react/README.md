# @bmesh/react

**Tier: Required neutral core.** React shell for bmesh: structural CSS only, neutral slots, hooks, and events. Peer-deps React only — it never pulls in a design-system or vendor package (BaseUI, etc.).

## Install

```sh
npm install @bmesh/react @bmesh/core react react-dom
```

## Minimal example

```tsx
import { BMesh, useGridApi } from "@bmesh/react";
import { InMemoryAdapter } from "@bmesh/core";
import "@bmesh/react/styles.css";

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
  return <BMesh api={api} />;
};
```

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [getting started](https://valascus.github.io/bmesh/getting-started/) guide.

## React Compiler Policy

`@bmesh/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
