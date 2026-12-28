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
