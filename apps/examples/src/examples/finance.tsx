import { useEffect, useState } from "react";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@hbfs-grid/core";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { defineConfidenceColumn, defineDeltaColumn, defineStatusColumn } from "@hbfs-grid/finance";
import "./styles";
import "@hbfs-grid/themes/finance.css";
import { ExampleShell, GridFrame } from "./example-shell";

// A self-contained finance dataset so the finance cells (status badge, signed delta with a
// direction arrow, and the [0,1] confidence bar) render against representative values: matched /
// review / break statuses, positive/negative/zero deltas, and confidences spanning the clamp range.
interface FinanceRow {
  id: string;
  account: string;
  status: "matched" | "review" | "break";
  delta: number;
  confidence: number;
}

const statuses: FinanceRow["status"][] = ["matched", "review", "break"];

const financeRows: FinanceRow[] = Array.from({ length: 60 }, (_, index) => ({
  id: String(index),
  account: `Account ${index.toString().padStart(4, "0")}`,
  status: statuses[index % 3]!,
  // Alternating positive / negative / zero deltas so success / danger / neutral all appear.
  delta: index % 3 === 0 ? (index + 1) * 5 : index % 3 === 1 ? -(index + 1) * 3 : 0,
  // Spread confidences across [0,1] (and a few intentionally out of range to exercise the clamp).
  confidence: ((index * 17) % 110) / 100,
}));

const getFinanceRowId = (row: FinanceRow): string => row.id;

const financeColumns: ColumnDef<FinanceRow>[] = [
  { id: "account", field: "account", type: "string", header: "Account", width: 220 },
  { id: "status", field: "status", type: "string", header: "Status", width: 160 },
  { id: "delta", field: "delta", type: "number", header: "Delta", width: 140 },
  { id: "confidence", field: "confidence", type: "number", header: "Confidence", width: 200 },
];

// The finance factories co-produce a `formatValue` + matching `renderCell`; attaching them as column
// overlays lights up the status / delta / confidence columns with the finance cells.
const financeOverlays = [
  defineStatusColumn<FinanceRow>({
    id: "status",
    values: {
      matched: { tone: "success", label: "Matched" },
      review: { tone: "warning", label: "Needs review" },
      break: { tone: "danger", label: "Break" },
    },
  }),
  defineDeltaColumn<FinanceRow>({ id: "delta" }),
  defineConfidenceColumn<FinanceRow>({ id: "confidence" }),
];

declare global {
  interface Window {
    financeApi?: GridApi<FinanceRow>;
  }
}

/**
 * Finance cells: status badge, signed delta with a direction arrow, and a [0,1] confidence bar from
 * `@hbfs-grid/finance`, styled by `@hbfs-grid/themes/finance.css`. The factories attach via `setColumnOverlays`
 * so both the displayed badge text and the column's `formatValue` (copy-TSV / CSV / ARIA) stay in
 * lockstep. Doubles as the Playwright + axe fixture (`?example=finance`).
 */
export const FinanceExample = () => {
  const [adapter] = useState(
    () =>
      new InMemoryAdapter<FinanceRow>({
        rows: financeRows,
        columns: financeColumns,
        getRowId: getFinanceRowId,
      }),
  );
  const api = useGridApi<FinanceRow>({ adapter, getRowId: getFinanceRowId });

  useEffect(() => {
    api.setColumnOverlays(financeOverlays as never);
  }, [api]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.financeApi = api;
    return () => {
      if (window.financeApi === api) delete window.financeApi;
    };
  }, [api]);

  return (
    <ExampleShell title="hbfs-grid — finance cells">
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
