import { useState } from "react";
import {
  computeColumns,
  formatDecimal,
  formatMoney,
  InMemoryAdapter,
  parseDecimal,
  querySurface,
  type ColumnDef,
  type ComputedColumnDef,
  type FilterExpr,
} from "@bmesh/core";
import { createLatencyAdapter } from "@bmesh/adapter-kit";
import { BMesh, useGridApi, useGridSelector, type ReactColumnOverlay } from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Quick search, a filter slot and a computed column over a server with latency. The toolbar counts
 * the requests: typing is one, 250 ms after the last key; hiding the fee is none.
 */
interface Payment {
  id: string;
  account: string;
  reference: string;
  status: "open" | "settled";
  /** A decimal string: money never passes through a float (INV-10). */
  amount: string;
}

const accounts = ["Acme", "Bolt", "Core", "Dyne"];
const rows: readonly Payment[] = Array.from({ length: 200 }, (_, i) => ({
  id: String(i),
  account: `${accounts[i % 4]} ${i}`,
  reference: i % 10 === 1 ? `ACME-${i}` : `REF-${i}`,
  status: i % 3 === 0 ? "settled" : "open",
  amount: `${i + 1}.10`,
}));

const columns: readonly ColumnDef<Payment>[] = [
  { id: "account", field: "account", header: "Account", type: "string", width: 200 },
  { id: "reference", field: "reference", header: "Reference", type: "string", width: 160 },
  { id: "status", field: "status", header: "Status", type: "enum", values: ["open", "settled"] },
  { id: "amount", field: "amount", header: "Amount", type: "currency", width: 140 },
];

const euros = (value: unknown): string =>
  formatMoney(typeof value === "string" ? value : null, { currency: "EUR" });
const overlays: readonly ReactColumnOverlay<Payment>[] = [
  { id: "amount", formatValue: euros },
  { id: "fee", formatValue: euros },
];

/** The expression is for the server; this one reads the percentage back. */
const fee = (percent: string): ComputedColumnDef => ({
  id: "fee",
  header: `Fee (${percent}%)`,
  expression: `amount * ${percent} / 100`,
  dataType: "currency",
});

const makeAdapter = (onRequest: () => void) => {
  const server = createLatencyAdapter(
    new InMemoryAdapter<Payment>({
      rows,
      columns,
      getRowId: (row) => row.id,
      computedColumns: computeColumns(({ expression }, row) => {
        const amount = parseDecimal(row.amount);
        const percent = BigInt(/\* (\d+)/.exec(expression)![1]!);
        return amount.ok
          ? formatDecimal(amount.value.minor * percent, amount.value.scale + 2)
          : null;
      }),
    }),
    { baseMs: 60, jitterMs: 0 },
  );
  const getRows = server.getRows.bind(server);
  server.getRows = (query, ctx) => {
    onRequest();
    return getRows(query, ctx);
  };
  return server;
};

const open: FilterExpr<Payment> = {
  kind: "predicate",
  predicate: { field: "status", op: "eq", value: "open" },
};

export const SearchExample = () => {
  const [requests, setRequests] = useState(0);
  const [adapter] = useState(() => makeAdapter(() => setRequests((count) => count + 1)));
  const [text, setText] = useState("");
  const api = useGridApi<Payment>({
    adapter,
    getRowId: (row) => row.id,
    columns: overlays,
    querySurface: querySurface({ computedColumns: [fee("1")] }),
  });
  const onlyOpen = useGridSelector(api, (s) => "quick:open" in s.filterSlots);
  const total = useGridSelector(api, (s) => s.totalCount);

  return (
    <ExampleShell
      title="bmesh — search and computed columns"
      toolbarExtras={
        <>
          <input
            type="search"
            aria-label="Search"
            placeholder="Search account or reference"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              api.setSearch(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") api.flushQuery();
            }}
          />
          <button
            type="button"
            aria-pressed={onlyOpen}
            onClick={() => api.setFilterSlot("quick:open", onlyOpen ? undefined : open)}
          >
            Open only
          </button>
          <label>
            Fee{" "}
            <select
              defaultValue="1"
              onChange={(event) => {
                const percent = event.target.value;
                api.setColumnVisibility("fee", percent !== "");
                if (percent !== "") api.setComputedColumns([fee(percent)]);
              }}
            >
              <option value="">Hidden</option>
              <option value="1">1%</option>
              <option value="2">2%</option>
            </select>
          </label>
          <output aria-label="Status">
            {total ?? "–"} rows, {requests} requests
          </output>
        </>
      }
    >
      <GridFrame>
        <BMesh api={api} aria-label="Payments" />
      </GridFrame>
    </ExampleShell>
  );
};
