# @bmesh/react

**Tier: Required neutral core.** React shell for bmesh: structural CSS only, neutral slots, hooks, and events. Peer-deps React only — it never pulls in a design-system or vendor package (BaseUI, etc.).

## Install

```sh
npm install @bmesh/react @bmesh/core react react-dom
```

## Minimal example

```tsx
import { InMemoryAdapter, type ColumnDef } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/react/styles.css";

interface Row {
  id: string;
  account: string;
  amount: number;
}

// Outside of the component: one adapter, not a new one on each render.
const columns: ColumnDef<Row>[] = [
  { id: "account", field: "account", type: "string", header: "Account" },
  { id: "amount", field: "amount", type: "number", header: "Amount" },
];
const getRowId = (row: Row) => row.id;
const adapter = new InMemoryAdapter<Row>({
  rows: [{ id: "1", account: "Cash", amount: 42 }],
  columns,
  getRowId,
});

export const Accounts = () => {
  const api = useGridApi<Row>({ adapter, getRowId });
  return (
    // The grid takes its height from its container.
    <div style={{ display: "flex", flexDirection: "column", height: 400 }}>
      <BMesh api={api} aria-label="Accounts" />
    </div>
  );
};
```

An adapter that needs a prop or a value of the component is made once, in a `useState` initialiser:
`const [adapter] = useState(() => new InMemoryAdapter<Row>({ rows, columns, getRowId }))`. The grid
takes a new adapter object as a new source and reads it again.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [getting started](https://valascus.github.io/bmesh/getting-started/) guide.

## React Compiler Policy

`@bmesh/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
