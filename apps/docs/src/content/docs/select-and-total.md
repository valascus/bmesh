---
title: Select, filter, group and total
summary: A checkbox column, filters, groups with subtotals and a totals row, with the ready-made controls.
group: start
order: 3
---

`<DataGrid>` of `@bmesh/base-ui` is the grid with its controls wired: a menu and a filter in each header, the bar
of the selected rows, the offer to select all, the menu of a row and the dialog that asks before an act.

```sh
npm install @bmesh/base-ui @base-ui/react @bmesh/themes
```

```tsx
import { DataGrid } from "@bmesh/base-ui";
import { totals } from "@bmesh/core";
import {
  defineColumns,
  selectionColumn,
  TotalsFooter,
  useGridApi,
  useLocalRows,
} from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";

type Payment = { id: string; payee: string; status: string; amount: string };
const rows: Payment[] = [
  { id: "p1", payee: "Northwind", status: "open", amount: "1250.00" },
  { id: "p2", payee: "Fabrikam", status: "paid", amount: "80.10" },
  { id: "p3", payee: "Contoso", status: "open", amount: "19.90" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "status", type: "string", header: "Status", width: 160 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 160 },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  const api = useGridApi({
    adapter,
    getRowId,
    columns: [selectionColumn(), ...columns],
    initialState: { groupBy: [{ field: "status" }] },
    totals: totals({ columns: ["amount"] }),
  });
  return (
    <div data-bmesh-theme="light">
      <DataGrid api={api} aria-label="Payments" footer={<TotalsFooter />} style={{ height: 400 }} />
    </div>
  );
};
```

- **Select:** `selectionColumn()` adds the checkboxes. A tick on a group selects its rows.
- **Filter:** the button in a header. It is there for the columns that the adapter can filter.
- **Group:** `initialState` starts grouped by status; the menu of a header groups and ungroups.
- **Total:** `totals()` sums over all rows that match the filter, loaded or not, and over the rows of each
  group. `<TotalsFooter />` shows the totals. Money is a decimal text and is summed exactly.

`useGridApi` gives the grid as an object, which your code can call: `api.setGroupBy([])`, `api.getSelection()`.
More in [DataGrid](../data-grid/), [Selection](../selection/) and [Totals](../totals/).

**Next:** [Edit a cell](../edit-a-cell/).
