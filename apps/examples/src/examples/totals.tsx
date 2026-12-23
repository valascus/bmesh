import { useMemo, useState } from "react";
import {
  deferredLive,
  err,
  formatMoney,
  gridError,
  InMemoryAdapter,
  querySurface,
  totals,
  type ColumnDef,
} from "@bmesh/core";
import { createLatencyAdapter } from "@bmesh/adapter-kit";
import {
  BMesh,
  TotalsFooter,
  useGridApi,
  useGridSelector,
  type ReactColumnOverlay,
} from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Totals per currency over a server with latency: one request per question, whatever the user sorts,
 * scrolls, hides or pins. "Totals fail" shows the retry; "Hold updates" keeps live changes out of the
 * list and out of its sums until they are applied.
 */
interface Payment {
  id: string;
  account: string;
  reference: string;
  currency: string;
  /** Decimal strings: money never passes through a float (INV-10). */
  amount: string;
  fee: string | null;
}

const accounts = ["Acme", "Bolt", "Core"];
const currencies = ["GBP", "EUR", "JPY"];
const makeRows = (): readonly Payment[] =>
  Array.from({ length: 300 }, (_, i) => {
    const currency = currencies[i % 3]!;
    const whole = `${i % 4 === 0 ? "-" : ""}${1_000 + i * 7}`;
    return {
      id: String(i),
      account: accounts[Math.floor(i / 3) % 3]!,
      reference: `REF-${String(i).padStart(4, "0")}`,
      currency,
      amount: currency === "JPY" ? whole : `${whole}.${String(i % 100).padStart(2, "0")}`,
      fee: i < 3 ? (currency === "JPY" ? "10" : "0.10") : null,
    };
  });

const columns: readonly ColumnDef<Payment>[] = [
  { id: "account", field: "account", header: "Account", type: "string", width: 180 },
  { id: "reference", field: "reference", header: "Reference", type: "string", width: 220 },
  { id: "currency", field: "currency", header: "Currency", type: "string", width: 110 },
  { id: "amount", field: "amount", header: "Amount", type: "currency", width: 200 },
  { id: "fee", field: "fee", header: "Fee", type: "currency", width: 160 },
  { id: "id", field: "id", header: "Number", type: "string", width: 700 },
];
const money = (value: unknown, row: Payment): string =>
  formatMoney(typeof value === "string" ? value : null, { currency: row.currency });
const overlays: readonly ReactColumnOverlay<Payment>[] = [
  { id: "amount", formatValue: money },
  { id: "fee", formatValue: money },
];
const getRowId = (row: Payment): string => row.id;

const makeServer = (onTotals: () => void) => {
  const inner = new InMemoryAdapter<Payment>({ rows: makeRows(), columns, getRowId });
  const slow = createLatencyAdapter(inner, { baseMs: 80, jitterMs: 0 });
  let fails = false;
  let rows = makeRows();
  const getRows = slow.getRows.bind(slow);
  slow.getRows = async (query, ctx) => {
    const isTotals = ctx?.reason?.kind === "aux" && ctx.reason.op === "totals";
    if (isTotals) onTotals();
    const answer = await getRows(query, ctx);
    return isTotals && fails ? err(gridError("network", "No answer.")) : answer;
  };
  return {
    adapter: slow,
    setFails(next: boolean) {
      fails = next;
    },
    changeAmount() {
      rows = rows.map((row) => (row.id === "1" ? { ...row, amount: "1000000.01" } : row));
      inner.setData(rows);
    },
  };
};

export const TotalsExample = () => {
  const [requests, setRequests] = useState(0);
  const [server] = useState(() => makeServer(() => setRequests((count) => count + 1)));
  const [held, setHeld] = useState(false);
  const [showsFee, setShowsFee] = useState(true);
  const [fails, setFails] = useState(false);
  const surface = useMemo(() => querySurface<Payment>(), []);
  const api = useGridApi<Payment>({
    adapter: server.adapter,
    getRowId,
    columns: overlays,
    querySurface: surface,
    live: deferredLive({ mode: held ? "defer" : "apply" }),
    totals: totals({ columns: ["amount", "fee"], by: "currency" }),
  });
  const waiting = useGridSelector(api, (state) => state.live.pendingCount);
  const status = useGridSelector(api, (state) => state.totals?.status);
  const isGrouped = useGridSelector(api, (state) => state.groupBy.length > 0);

  return (
    <ExampleShell
      title="bmesh — totals"
      toolbarExtras={
        <>
          <label>
            Account{" "}
            <select
              defaultValue=""
              onChange={({ target: { value } }) =>
                api.setFilterSlot(
                  "quick:account",
                  value === ""
                    ? undefined
                    : { kind: "predicate", predicate: { field: "account", op: "eq", value } },
                )
              }
            >
              <option value="">All</option>
              {[...accounts, "Nobody"].map((account) => (
                <option key={account}>{account}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={isGrouped}
              onChange={() => api.setGroupBy(isGrouped ? [] : [{ field: "account" }])}
            />{" "}
            Group by account
          </label>
          <label>
            <input
              type="checkbox"
              checked={showsFee}
              onChange={() => {
                setShowsFee(!showsFee);
                api.setColumnVisibility("fee", !showsFee);
              }}
            />{" "}
            Fee
          </label>
          <label>
            <input
              type="checkbox"
              checked={fails}
              onChange={() => {
                setFails(!fails);
                server.setFails(!fails);
              }}
            />{" "}
            Totals fail
          </label>
          <label>
            <input type="checkbox" checked={held} onChange={() => setHeld(!held)} /> Hold updates
          </label>
          <button type="button" onClick={server.changeAmount}>
            Change an amount
          </button>
          <button type="button" disabled={waiting === 0} onClick={() => void api.applyPending()}>
            Show {waiting} updates
          </button>
          <output aria-label="Status">
            {status}, {requests} requests for totals
          </output>
        </>
      }
    >
      <GridFrame>
        <BMesh api={api} aria-label="Payments" footer={<TotalsFooter />} />
      </GridFrame>
    </ExampleShell>
  );
};
