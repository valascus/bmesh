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
