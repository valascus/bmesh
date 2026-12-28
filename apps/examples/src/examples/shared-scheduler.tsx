import { useEffect, useRef, useState } from "react";
import { err, gridError, ok, type ColumnDef, type GridApi } from "@bmesh/core";
import {
  createCallbackAdapter,
  createLatencyAdapter,
  createRequestScheduler,
  type RequestScheduler,
} from "@bmesh/adapter-kit";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * `shared-scheduler`: two grids on one route share one app-owned `RequestScheduler` (D-8), so one
 * concurrency cap holds for the page. Each grid is an owner: its visible blocks are served
 * round-robin with the other grid's, and unmounting one grid cancels only its own work.
 *
 * The toolbar shows `refresh()` (revalidate: rows stay, the window refetches first), `refresh({
 * mode: "reset" })`, and a "fail next requests" switch that turns blocks into inline errors with
 * "Try again" (`api.retry()`, INV-15).
 */

interface Row {
  id: string;
  ref: string;
  amount: number;
}

const ROW_COUNT = 50_000;
const columns: ColumnDef<Row>[] = [
  { id: "ref", field: "ref", type: "string", header: "Reference", width: 180 },
  { id: "amount", field: "amount", type: "number", header: "Amount", width: 140 },
];
const getRowId = (row: Row): string => row.id;

/** A latency adapter over 50,000 synthetic rows that fails while `failing()` is true. */
const makeAdapter = (prefix: string, failing: () => boolean) =>
  createLatencyAdapter(
    createCallbackAdapter<Row>({
      columns,
      capabilities: { pagination: "offset", totalCount: "exact" },
      getRows: async (query) => {
        if (failing()) return err(gridError("network", `${prefix}: the server is unavailable.`));
        const range =
          query.range.kind === "offset" ? query.range : { offset: 0, limit: query.range.limit };
        const end = Math.min(ROW_COUNT, range.offset + range.limit);
        const rows: Row[] = [];
        for (let i = range.offset; i < end; i += 1) {
          rows.push({ id: `${prefix}${i}`, ref: `${prefix}-${i}`, amount: (i % 997) * 3 });
        }
        return ok({ kind: "flat", rows, totalCount: ROW_COUNT });
      },
    }),
    { seed: prefix.length, baseMs: 150, jitterMs: 50 },
  );

const Pane = ({
  label,
  prefix,
  requestScheduler,
  failing,
  onApi,
}: {
  label: string;
  prefix: string;
  requestScheduler: RequestScheduler;
  failing: () => boolean;
  onApi: (api: GridApi<Row>) => void;
}) => {
  const [adapter] = useState(() => makeAdapter(prefix, failing));
  // `requestScheduler` is read once per grid: pass the same app-owned instance to both panes.
  const api = useGridApi<Row>({ adapter, getRowId, requestScheduler });
  useEffect(() => onApi(api), [api, onApi]);
  return (
    <section aria-label={label} style={{ flex: 1, minWidth: 0 }}>
      <h3>{label}</h3>
      <GridFrame>
        <BMesh api={api} aria-label={label} />
      </GridFrame>
    </section>
  );
};

export const SharedSchedulerExample = () => {
  // One scheduler for the whole route (create it where the route mounts, not per grid).
  const [requestScheduler] = useState(() =>
    createRequestScheduler({ maxConcurrent: 4, fairness: "round-robin-by-owner" }),
  );
  // Read by the adapters when a request runs, so it is not state.
  const failingRef = useRef(false);
  const [failing, setFailing] = useState(false);
  const [apis] = useState<GridApi<Row>[]>([]);
  const [metrics, setMetrics] = useState(requestScheduler.getMetrics());
  const [onApi] = useState(() => (api: GridApi<Row>) => {
    if (!apis.includes(api)) apis.push(api);
  });

  useEffect(() => {
    const id = setInterval(() => setMetrics(requestScheduler.getMetrics()), 100);
    return () => clearInterval(id);
  }, [requestScheduler]);

  const toggleFailing = (): void => {
    failingRef.current = !failingRef.current;
    setFailing(failingRef.current);
  };

  return (
    <ExampleShell title="bmesh — two grids, one request scheduler">
      <div role="toolbar" aria-label="Scheduler demo" style={{ display: "flex", gap: 8 }}>
        <button type="button" onClick={() => apis.forEach((api) => api.refresh())}>
          Refresh (revalidate)
        </button>
        <button type="button" onClick={() => apis.forEach((api) => api.refresh({ mode: "reset" }))}>
          Reset
        </button>
        <button type="button" aria-pressed={failing} onClick={toggleFailing}>
          {failing ? "Requests fail: on" : "Requests fail: off"}
        </button>
        <output data-testid="scheduler-metrics">
          running {metrics.running} / queued {metrics.queued} / max {metrics.maxConcurrent}
        </output>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Pane
          label="Bank statement"
          prefix="B"
          requestScheduler={requestScheduler}
          failing={() => failingRef.current}
          onApi={onApi}
        />
        <Pane
          label="Ledger"
          prefix="G"
          requestScheduler={requestScheduler}
          failing={() => failingRef.current}
          onApi={onApi}
        />
      </div>
    </ExampleShell>
  );
};
