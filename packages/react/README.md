# @bmesh/react

**Tier: Required neutral core.** React shell for bmesh: structural CSS only, neutral slots, hooks, and events. Peer-deps React only — it never pulls in a design-system or vendor package (BaseUI, etc.).

## Install

```sh
npm install @bmesh/react @bmesh/core react react-dom
```

## Minimal example

```tsx
import { BMesh, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";

interface Row {
  id: string;
  account: string;
  amount: number;
}

// Outside of the component: one list for the adapter and the grid.
const columns = defineColumns<Row>([
  { field: "account", type: "string", header: "Account" },
  { field: "amount", type: "number", header: "Amount" },
]);
const getRowId = (row: Row) => row.id;

export const Accounts = ({ rows }: { rows: readonly Row[] }) => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    // The grid takes its height from its container.
    <div style={{ display: "flex", flexDirection: "column", height: 400 }}>
      <BMesh adapter={adapter} columns={columns} getRowId={getRowId} aria-label="Accounts" />
    </div>
  );
};
```

New `rows` are shown as changes: the selection and the scroll stay. For rows of a server, make an adapter outside of the
component, for example with `createCallbackAdapter` of `@bmesh/adapter-kit`: the grid takes a new adapter object as a new
source and reads it again.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [getting started](https://valascus.github.io/bmesh/getting-started/) guide.

## React Compiler Policy

`@bmesh/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
