import { useEffect, useState } from "react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@hbfs-grid/core";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { createMatchSet, MultiGrid } from "@hbfs-grid/multi-grid";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

// A finance pair: a bank statement (left) and a ledger (right). The coordinator highlights
// the matched partner rows on the opposite grid on click and scrolls the first partner into view.
interface Bank {
  id: string;
  ref: string;
  amount: number;
}
interface Ledger {
  id: string;
  entry: string;
  amount: number;
}

const bankRows: Bank[] = Array.from({ length: 200 }, (_, i) => ({
  id: `B${i}`,
  ref: `BANK-${i.toString().padStart(4, "0")}`,
  amount: (i + 1) * 10,
}));
const ledgerRows: Ledger[] = Array.from({ length: 200 }, (_, i) => ({
  id: `G${i}`,
  entry: `LEDGER-${i.toString().padStart(4, "0")}`,
  amount: (i + 1) * 10,
}));

const bankColumns: ColumnDef<Bank>[] = [
  { id: "ref", field: "ref", type: "string", header: "Bank Ref", width: 160 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
];
const ledgerColumns: ColumnDef<Ledger>[] = [
  { id: "entry", field: "entry", type: "string", header: "Ledger Entry", width: 160 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
];

const getBankId = (row: Bank): string => row.id;
const getLedgerId = (row: Ledger): string => row.id;

// 1:1 match B{i} <-> G{i}, plus one 1:N (B0 -> G0, G1) for demonstration.
const matchSet = createMatchSet([
  ...bankRows.slice(0, 150).map((row, i) => ({ leftIds: [row.id], rightIds: [`G${i}`] })),
  { leftIds: ["B0"], rightIds: ["G0", "G1"] },
]);

declare global {
  interface Window {
    bankApi?: GridApi<Bank>;
    ledgerApi?: GridApi<Ledger>;
  }
}

/**
 * Multi-grid finance pair (bank statement left, ledger right). Clicking a row highlights the
 * matched partner rows on the opposite grid with `.hbfs-grid-paired-highlight` (colored by
 * `@hbfs-grid/themes`) and scrolls the first partner into view. Doubles as the Playwright + axe fixture
 * (`?example=multi-grid`).
 */
export const MultiGridExample = () => {
  const [bankAdapter] = useState(
    () => new InMemoryAdapter<Bank>({ rows: bankRows, columns: bankColumns, getRowId: getBankId }),
  );
  const [ledgerAdapter] = useState(
    () =>
      new InMemoryAdapter<Ledger>({
        rows: ledgerRows,
        columns: ledgerColumns,
        getRowId: getLedgerId,
      }),
  );
  const bankApi = useGridApi<Bank>({ adapter: bankAdapter, getRowId: getBankId });
  const ledgerApi = useGridApi<Ledger>({ adapter: ledgerAdapter, getRowId: getLedgerId });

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
    <ExampleShell title="hbfs-grid — multi-grid account">
      <GridFrame>
        <MultiGrid
          grids={[
            { name: "bank", api: bankApi as GridApi<unknown> },
            { name: "ledger", api: ledgerApi as GridApi<unknown> },
          ]}
          matchSet={matchSet}
        >
          {[<HBFSGrid key="bank" api={bankApi} />, <HBFSGrid key="ledger" api={ledgerApi} />]}
        </MultiGrid>
      </GridFrame>
    </ExampleShell>
  );
};
