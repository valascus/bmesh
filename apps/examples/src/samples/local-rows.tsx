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
