# @bmesh/base-ui

**Tier: Optional UI default.** BaseUI-backed default controls for bmesh: column menus, header controls, filter chips, context menus, confirm dialogs, toolbars, and the export menu. `@bmesh/react` itself stays BaseUI-free; this package fills its neutral slots with accessible BaseUI implementations.

## Install

```sh
npm install @bmesh/base-ui @bmesh/react @bmesh/core @base-ui/react react react-dom
```

`@base-ui/react` (`^1.4.1`), `react` (`^19.0.0`), and `react-dom` (`^19.0.0`) are peer dependencies.

## DataGrid

`<DataGrid>` is `<BMesh api>` with the parts of this package wired together: toolbar with filter chips and bulk
bar, header menus, filter popovers, select-all banner, context menu, one confirm dialog and the announcements.
Each part can be `false` or a function of its context that draws another in its place.

Select, filter, group and total. It needs `@bmesh/themes` too:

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

With editing (`@bmesh/editing`), and row and bulk actions that ask first:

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

`rowActions` of the context menu default to those of the actions column. See the
[DataGrid guide](https://valascus.github.io/bmesh/data-grid/).

## One part by hand

Mount a BaseUI-backed slot through `@bmesh/react`'s neutral render props:

```tsx
import { BMesh, useGridApi } from "@bmesh/react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";

const api = useGridApi<Row>({ adapter, getRowId });

<BMesh
  api={api}
  renderColumnHeaderControls={(context) => <BMeshColumnHeaderControls context={context} />}
/>;
```

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [headless vs batteries-included](https://valascus.github.io/bmesh/headless-vs-batteries/) guide.
