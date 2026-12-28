import { useEffect, useState } from "react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import { linkColumns, linkScrollX } from "@bmesh/multi-grid";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

// A finance pair: a bank statement and a ledger. They share every column but one; the app
// owns the layout and the "Linked tables" switch, `@bmesh/multi-grid` keeps the columns in step.
interface Item {
  id: string;
  amount: number;
  currency: string;
  account: string;
  counterparty: string;
  status: string;
  note: string;
}
interface Bank extends Item {
  ref: string;
}
interface Ledger extends Item {
  entry: string;
}

const makeItem = (prefix: string, i: number): Item => ({
  id: `${prefix}${i}`,
  amount: (i + 1) * 10,
  currency: ["EUR", "USD", "GBP"][i % 3]!,
  account: `ACC-${(i % 12).toString().padStart(3, "0")}`,
  counterparty: `Counterparty ${i % 25}`,
  status: i % 4 === 0 ? "Open" : "Matched",
  note: `${prefix} note ${i}`,
});
const indices = Array.from({ length: 200 }, (_, i) => i);
const bankRows: Bank[] = indices.map((i) => ({
  ...makeItem("B", i),
  ref: `BANK-${i.toString().padStart(4, "0")}`,
}));
const ledgerRows: Ledger[] = indices.map((i) => ({
  ...makeItem("G", i),
  entry: `LEDGER-${i.toString().padStart(4, "0")}`,
}));

const sharedColumns = [
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
  { id: "currency", field: "currency", type: "string", header: "Currency", width: 110 },
  { id: "account", field: "account", type: "string", header: "Account", width: 140 },
  { id: "counterparty", field: "counterparty", type: "string", header: "Counterparty", width: 200 },
  { id: "status", field: "status", type: "string", header: "Status", width: 130 },
  { id: "note", field: "note", type: "string", header: "Note", width: 220 },
] as const satisfies readonly ColumnDef<Item>[];
const bankColumns: ColumnDef<Bank>[] = [
  { id: "ref", field: "ref", type: "string", header: "Bank Ref", width: 160 },
  ...sharedColumns,
];
const ledgerColumns: ColumnDef<Ledger>[] = [
  { id: "entry", field: "entry", type: "string", header: "Ledger Entry", width: 160 },
  ...sharedColumns,
];

const getRowId = (row: Item): string => row.id;
// An explicit header height: the structural CSS collapses an `auto` header without pinned columns.
const density = { rowHeight: 32, headerHeight: 32 };

declare global {
  interface Window {
    bankApi?: GridApi<Bank>;
    ledgerApi?: GridApi<Ledger>;
  }
}

/**
 * Linked tables: resize, reorder, hide or pin a shared column, or scroll sideways, on either side
 * and the other follows. Sort, filters, selection and vertical scroll stay independent. Doubles as
 * the Playwright + axe fixture (`?example=multi-grid`).
 */
export const MultiGridExample = () => {
  const [bankAdapter] = useState(
    () => new InMemoryAdapter<Bank>({ rows: bankRows, columns: bankColumns, getRowId }),
  );
  const [ledgerAdapter] = useState(
    () => new InMemoryAdapter<Ledger>({ rows: ledgerRows, columns: ledgerColumns, getRowId }),
  );
  const bankApi = useGridApi<Bank>({ adapter: bankAdapter, getRowId, density });
  const ledgerApi = useGridApi<Ledger>({ adapter: ledgerAdapter, getRowId, density });
  const [linked, setLinked] = useState(true);

  useEffect(() => {
    if (!linked) return;
    const unlinkColumns = linkColumns([bankApi, ledgerApi]);
    const unlinkScroll = linkScrollX([bankApi, ledgerApi]);
    return () => {
      unlinkScroll();
      unlinkColumns();
    };
  }, [bankApi, ledgerApi, linked]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.bankApi = bankApi;
    window.ledgerApi = ledgerApi;
    return () => {
      if (window.bankApi === bankApi) delete window.bankApi;
      if (window.ledgerApi === ledgerApi) delete window.ledgerApi;
    };
  }, [bankApi, ledgerApi]);

  return (
    <ExampleShell
      title="bmesh — linked tables"
      toolbarExtras={
        <label>
          <input
            type="checkbox"
            checked={linked}
            onChange={(event) => setLinked(event.currentTarget.checked)}
          />{" "}
          Linked tables
        </label>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        <section aria-label="Bank statement">
          <GridFrame>
            <BMesh api={bankApi} aria-label="Bank statement" />
          </GridFrame>
        </section>
        <section aria-label="Ledger">
          <GridFrame>
            <BMesh api={ledgerApi} aria-label="Ledger" />
          </GridFrame>
        </section>
      </div>
    </ExampleShell>
  );
};
