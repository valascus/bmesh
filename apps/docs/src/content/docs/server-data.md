---
title: Rows from a server
summary: A grid over createCallbackAdapter, which reads a page at a time and sorts on the server.
group: start
order: 2
---

A grid reads its rows through an adapter. For rows that a server holds, `createCallbackAdapter` makes one from a
function: the grid calls `getRows` with what it needs, and you return it.

```sh
npm install @bmesh/adapter-kit
```

```tsx
import { createCallbackAdapter } from "@bmesh/adapter-kit";
import { ok, type SortClause } from "@bmesh/core";
import { BMesh, defineColumns } from "@bmesh/react";
import "@bmesh/react/styles.css";

type Payment = { id: string; payee: string; amount: string };
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

// Stands in for your server. In its place, `fetch` a page: send the range and the sort, pass the signal.
const stored = Array.from({ length: 500 }, (_, i) => ({
  id: `p${i}`,
  payee: `Payee ${i}`,
  amount: `${(i * 37) % 900}.50`,
}));
const fetchPayments = async (offset: number, limit: number, sort?: SortClause<Payment>) => {
  const key = (sort?.field ?? "id") as keyof Payment;
  const compare = (a: Payment, b: Payment) => a[key].localeCompare(b[key], "en", { numeric: true });
  const all = sort ? [...stored].sort(compare) : stored;
  if (sort?.direction === "desc") all.reverse();
  return { rows: all.slice(offset, offset + limit), total: all.length };
};

// Made once, outside of the component: a new adapter is a new source.
const adapter = createCallbackAdapter<Payment>({
  columns,
  capabilities: { totalCount: "exact", sorting: { enabled: true, multi: false } },
  getRows: async ({ range, sort }) => {
    const offset = range.kind === "offset" ? range.offset : 0;
    const { rows, total } = await fetchPayments(offset, range.limit, sort?.[0]);
    return ok({ kind: "flat", rows, totalCount: total });
  },
});

export const Payments = () => (
  <BMesh adapter={adapter} getRowId={getRowId} aria-label="Payments" style={{ height: 400 }} />
);
```

- **Make the adapter outside of the component** (or in `useState`). A new adapter object is a new source, and
  the grid reads it again.
- **`range`** says which rows: `offset` and `limit`. The grid asks for more as the user scrolls.
  **`totalCount`** says how many there are, so the scroll bar is right from the start.
- **`capabilities` say what the server can do.** Here: sorting by one column, and an exact count. The grid
  offers no control for what is not there, and sends no query that needs it. Add filtering, grouping and
  sums when the server has them: [Adapters](../adapters/).
- **`signal`** (in the second argument of `getRows`) ends a request that nobody waits for. Pass it to `fetch`.
- **A request that fails** returns `err(gridError("network", "..."))` of `@bmesh/core`, or throws. The grid
  says so and offers to try again.

A JSON endpoint of a common shape needs no function at all: see `createRestAdapter` in [Adapters](../adapters/).

**Next:** [Select, filter, group and total](../select-and-total/).
