---
title: Everything together
summary: One page that selects, groups, totals, edits and deletes with a confirmation.
group: start
order: 5
---

The steps before, in one component: change a status (double click it) and the row moves to its group; tick rows,
or a whole group, and delete them.

```sh
npm install @bmesh/core @bmesh/react @bmesh/base-ui @base-ui/react @bmesh/editing @bmesh/themes react react-dom
```

```tsx
import { useState } from "react";
import { DataGrid } from "@bmesh/base-ui";
import { materialiseSelection, totals, type BulkAction, type RowAction } from "@bmesh/core";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import {
  defineColumns,
  selectionColumn,
  TotalsFooter,
  useGridApi,
  useLocalRows,
} from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/editing/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";

type Payment = { id: string; payee: string; status: string; amount: string };
const first: Payment[] = [
  { id: "p1", payee: "Northwind", status: "open", amount: "1250.10" },
  { id: "p2", payee: "Fabrikam", status: "paid", amount: "80.20" },
  { id: "p3", payee: "Contoso", status: "open", amount: "19.05" },
  { id: "p4", payee: "Tailspin", status: "paid", amount: "0.07" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "status", type: "string", header: "Status", width: 160, editable: true },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 160 },
]);
const getRowId = (payment: Payment) => payment.id;
const statuses = ["open", "paid"].map((value) => ({ value, label: value }));
const danger = { label: "Delete", tone: "danger", requiresConfirm: true } as const;

export const Payments = () => {
  const [rows, setRows] = useState(first);
  const adapter = useLocalRows({ rows, columns, getRowId });
  const editing = useCellEditing<Payment>({
    onCellEdit: async ({ rowId, field, value }) => {
      if (field !== "status") throw new Error("Only the status can be edited");
      // Save it on your server here, and throw if that fails.
      setRows((all) => all.map((r) => (r.id === rowId ? { ...r, status: String(value) } : r)));
    },
    editors: { status: { kind: "select", options: statuses, required: true } },
  });
  const remove = (ids: string[]) => setRows((all) => all.filter((r) => !ids.includes(r.id)));
  const rowActions: RowAction<Payment>[] = [
    { ...danger, id: "delete", scope: "row", onClick: (row) => remove([row.id]) },
  ];
  const bulkActions: BulkAction<Payment>[] = [
    {
      ...danger,
      id: "delete",
      scope: "bulk",
      onClick: async (_, { gridApi }) => {
        // "Select all" and a ticked group name rows that may not be loaded: ask for the exact ones.
        const chosen = await materialiseSelection(gridApi, { limit: 1000 });
        if (chosen.status === "ready") remove(chosen.rows.map(getRowId));
      },
    },
  ];
  const api = useGridApi({
    adapter,
    getRowId,
    editing,
    columns: [selectionColumn(), ...columns],
    initialState: { groupBy: [{ field: "status" }] },
    interaction: { rowClick: "none" }, // the checkboxes select: a click to edit must not
    totals: totals({ columns: ["amount"] }),
  });
  return (
    <div data-bmesh-theme="light">
      <button onClick={() => void api.refresh({ mode: "reset" })}>Refresh</button>
      <DataGrid
        api={api}
        aria-label="Payments"
        rowActions={rowActions}
        bulkActions={bulkActions}
        footer={<TotalsFooter />}
        overlay={<CellEditing session={editing} />}
        style={{ height: 480 }}
      />
    </div>
  );
};
```

- **An act with `requiresConfirm` runs only after a yes.** `<DataGrid>` has the dialog; a grid that you wire by
  hand passes `requestConfirm`.
- **A bulk action gets the selection, not the rows.** A ticked group, or "select all", stands for rows that
  may not be loaded: `materialiseSelection` gets exactly those.
- **Only the checkboxes select** (`rowClick: "none"`). By default a click on a row selects it too, which on a
  page with editing would hand the row just edited to the next bulk action.
- **The same actions serve the menu of a row** (right click, or Shift+F10), through `rowActions`.
- **`api.refresh`** reads the rows again. The saved status stays, because the save put it into `rows`.

A page over a server needs an adapter that declares grouping, filtering and aggregations for this, and its
`onCellEdit` and actions call the server: [Adapters](../adapters/).

**Next:** [Columns](../columns/), [Actions and context menu](../actions-context-menu/),
[Editing](../editing/), [Theming](../theming/).
