import { useState } from "react";
import { CellEditing, useCellEditing } from "@bmesh/editing/react";
import { BMesh, defineColumns, useGridApi, useLocalRows } from "@bmesh/react";
import "@bmesh/editing/styles.css";

interface Payment {
  id: string;
  payee: string | null;
  amount: string | null;
  due: string | null;
}

const columns = defineColumns<Payment>([
  { field: "id", type: "string", header: "Reference" },
  { field: "payee", type: "string", header: "Payee", editable: true },
  { field: "amount", type: "currency", currency: "GBP", header: "Amount", editable: true },
  { field: "due", type: "string", header: "Due", editable: true },
]);
const getRowId = (payment: Payment) => payment.id;
const editors = { payee: { maxLength: 120, required: true }, due: { kind: "date" } } as const;

export const Payments = ({
  first,
  save,
}: {
  first: Payment[];
  save(id: string, change: Partial<Payment>): Promise<Payment>;
}) => {
  const [rows, setRows] = useState(first);
  const adapter = useLocalRows({ rows, columns, getRowId });
  const editing = useCellEditing<Payment>({
    onCellEdit: async ({ rowId, field, value }) => {
      if (field === undefined) return; // a column without a field
      const saved = await save(rowId, { [field]: value });
      setRows((all) => all.map((row) => (row.id === rowId ? saved : row)));
      return saved; // the server's row; return nothing when the value was stored as sent
    },
    rowName: (payment) => payment.id,
    editors,
  });
  const api = useGridApi({ adapter, getRowId, columns, editing });
  return (
    <BMesh
      api={api}
      aria-label="Payments"
      style={{ height: 400 }}
      overlay={<CellEditing session={editing} />}
    />
  );
};
