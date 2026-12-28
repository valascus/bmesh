import { BMesh, columnGroups, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";

type Payment = { id: string; paid: string; ref: string; amount: string; due: string; net: string };
const rows: Payment[] = [
  {
    id: "p1",
    paid: "2027-01-08",
    ref: "NW-7",
    amount: "1250.00",
    due: "2027-01-05",
    net: "1250.00",
  },
  { id: "p2", paid: "2027-01-15", ref: "FB-2", amount: "80.10", due: "2027-01-15", net: "80.00" },
];
const columns = defineColumns<Payment>([
  { field: "id", type: "string", header: "Item", width: 100 },
  { field: "paid", type: "date", header: "Date", width: 130 },
  { field: "ref", type: "string", header: "Reference", width: 130 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 130 },
  { field: "due", type: "date", header: "Due", width: 130 },
  { field: "net", type: "currency", currency: "EUR", header: "Booked", width: 130 },
]);
const groups = columnGroups([
  { id: "bank", header: "Bank", columns: ["paid", "ref", "amount"] },
  { id: "ledger", header: "Ledger", columns: ["due", "net"] },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    <div data-bmesh-theme="light">
      <BMesh
        adapter={adapter}
        columns={columns}
        columnGroups={groups}
        getRowId={getRowId}
        aria-label="Payments"
        style={{ height: 400 }}
      />
    </div>
  );
};
