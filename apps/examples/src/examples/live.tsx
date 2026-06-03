import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  replaceRow,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Live: a Start/Stop ticker that mutates a window of visible rows' amounts on an interval and
 * re-publishes via `adapter.setData`, producing direction-aware cell flashes. A "Catching up…"
 * indicator reflects the core `events.liveBackpressure` signal. DEV globals (incl. `patchRow`)
 * are exposed for hbfs-grid-live-flash.spec.
 */
export const LiveExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });
  const [ticking, setTicking] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);

  // Surface the core backpressure signal as a transient "Catching up…" indicator.
  useEffect(() => {
    const unsubscribe = api.events.liveBackpressure.subscribe(() => {
      setCatchingUp(true);
      window.setTimeout(() => setCatchingUp(false), 800);
    });
    return unsubscribe;
  }, [api]);

  // The ticker mutates a handful of visible rows' amounts on an interval and re-publishes via the
  // adapter's `setData`, which emits cell-update patches → direction-aware cell flashes.
  useEffect(() => {
    if (!ticking) return;
    const interval = window.setInterval(() => {
      const visibleIds = api.getSnapshot().rowIdByIndex.slice(0, 12);
      let next = rowsRef.current;
      for (const rowId of visibleIds) {
        const current = next.find((row) => row.id === rowId);
        if (!current) continue;
        const delta = Math.round((Math.random() - 0.5) * 200) / 100;
        next = replaceRow(next, current.id, {
          amount: Math.round((current.amount + delta) * 100) / 100,
        });
      }
      rowsRef.current = next;
      adapter.setData(next);
    }, 250);
    return () => window.clearInterval(interval);
  }, [ticking, api, adapter]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  const patchRandomCell = () => {
    const visibleIds = api.getSnapshot().rowIdByIndex;
    const rowId = visibleIds[Math.floor(Math.random() * visibleIds.length)];
    if (rowId === undefined) return;
    const current = rowsRef.current.find((row) => row.id === rowId);
    if (!current) return;
    const next = replaceRow(rowsRef.current, current.id, {
      amount: Math.round((current.amount + 1) * 100) / 100,
    });
    rowsRef.current = next;
    adapter.setData(next);
  };

  return (
    <ExampleShell
      title="hbfs-grid — live updates"
      toolbarExtras={
        <>
          <button type="button" onClick={patchRandomCell}>
            Patch random cell
          </button>
          <button type="button" onClick={() => setTicking((value) => !value)}>
            {ticking ? "Stop ticker" : "Start ticker"}
          </button>
          <span aria-live="polite" data-testid="catching-up">
            {catchingUp ? "Catching up…" : ""}
          </span>
        </>
      }
    >
      <GridFrame>
        <HBFSGrid api={api} />
      </GridFrame>
    </ExampleShell>
  );
};
