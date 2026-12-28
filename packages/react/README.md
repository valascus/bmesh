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

interface Payment {
  id: string;
  payee: string;
  due: string;
  amount: string; // money as a decimal text: no float on the way
}

const rows: readonly Payment[] = [
  { id: "p1", payee: "Northwind", due: "2027-01-08", amount: "1250.00" },
  { id: "p2", payee: "Fabrikam", due: "2027-01-15", amount: "80.10" },
  { id: "p3", payee: "Contoso", due: "2027-02-01", amount: "19.90" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "due", type: "date", header: "Due", width: 140 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    <BMesh
      adapter={adapter}
      columns={columns}
      getRowId={getRowId}
      aria-label="Payments"
      style={{ height: 400 }}
    />
  );
};
```

The grid takes its height from `style` or from its container. New `rows` are shown as changes: the selection and
the scroll stay. For rows of a server, make an adapter outside of the component, for example with
`createCallbackAdapter` of `@bmesh/adapter-kit`: the grid takes a new adapter object as a new source and reads it
again.

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [getting started](https://valascus.github.io/bmesh/getting-started/) guide.

## React Compiler Policy

`@bmesh/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
