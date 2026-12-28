import { useState } from "react";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import { BMesh, defineColumns, useGridApi, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/editing/styles.css";

type Payment = { id: string; payee: string; amount: string };
const first: Payment[] = [
  { id: "p1", payee: "Northwind", amount: "1250.00" },
  { id: "p2", payee: "Fabrikam", amount: "80.10" },
];
const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240, editable: true },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 140 },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const [rows, setRows] = useState(first);
  const adapter = useLocalRows({ rows, columns, getRowId });
  const editing = useCellEditing<Payment>({
    onCellEdit: async ({ rowId, field, value }) => {
      if (field !== "payee") throw new Error("Only the payee can be edited");
      // Save it on your server here, and throw if that fails: the cell keeps the old value and says why.
      setRows((all) =>
        all.map((row) => (row.id === rowId ? { ...row, payee: String(value) } : row)),
      );
    },
    editors: { payee: { required: true } },
  });
  const api = useGridApi({ adapter, getRowId, columns, editing });
  return (
    <BMesh
      api={api}
      aria-label="Payments"
      overlay={<CellEditing session={editing} />}
      style={{ height: 400 }}
    />
  );
};
