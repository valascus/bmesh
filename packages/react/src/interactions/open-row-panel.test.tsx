/** @vitest-environment happy-dom */
/** A panel beside the grid that shows the open row (R-PRO-24, §8.17): what it hears, and what renders. */
import { Profiler, StrictMode, useEffect, useState, useSyncExternalStore } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { InMemoryAdapter, interactionOf, trackOpenRow, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { stubLayout } from "../components/soak.harness";
import { useGridApi } from "../hooks/use-grid-api";
import { useGridSelector } from "../hooks/use-grid-selector";

interface Row {
  id: string;
  n: number;
}
const rows: Row[] = Array.from({ length: 1_000 }, (_, i) => ({ id: `r${i}`, n: i }));
const columns = [{ id: "n", field: "n", type: "number" }] as const;
const getRowId = (row: Row): string => row.id;
const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** A refresh takes a few frames, and a busy computer has them late. */
const until = async (isDone: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !isDone(); i += 1) await act(() => wait(20));
  await act(() => wait());
};
let restoreLayout: () => void;
beforeAll(() => void (restoreLayout = stubLayout()));
afterAll(() => restoreLayout());
afterEach(cleanup);

/** The panel as the docs write it. */
const Panel = ({ api }: { readonly api: GridApi<Row> }) => {
  const openRowId = useGridSelector(api, (s) => s.openRowId);
  const row = useSyncExternalStore(
    (listener) => (openRowId === undefined ? () => {} : api.subscribeRow(openRowId, listener)),
    () => interactionOf(api).getOpenRowData(),
  );
  useEffect(
    () =>
      api.events.rowRemoved?.subscribe(({ rowIds }) => {
        const host = interactionOf(api);
        if (rowIds.includes(host.getOpenRow() ?? "")) host.setOpenRow(undefined);
      }),
    [api],
  );
  return row ? <aside>{row.n}</aside> : null;
};

it("T-LV-81 in StrictMode: opening shows it, a refresh keeps the panel up to date, a removal closes it, no row renders", async () => {
  let all = rows;
  const requests: string[] = [];
  const memory = () => new InMemoryAdapter<Row>({ rows: all, columns, getRowId });
  const adapter = memory();
  const { getRows } = adapter;
  adapter.getRows = (query, ctx) => {
    const reason = ctx?.reason;
    requests.push(reason?.kind === "aux" ? reason.op : (reason?.kind ?? "?"));
    return all === rows ? getRows.call(adapter, query, ctx) : memory().getRows(query, ctx);
  };
  let api!: GridApi<Row>;
  const renders = { grid: 0, panel: 0 };
  const Page = () => {
    const [option] = useState(trackOpenRow);
    api = useGridApi<Row>({ adapter, getRowId, openRow: option });
    return (
      <>
        <Profiler id="grid" onRender={() => (renders.grid += 1)}>
          <BMesh api={api} />
        </Profiler>
        <Profiler id="panel" onRender={() => (renders.panel += 1)}>
          <Panel api={api} />
        </Profiler>
      </>
    );
  };
  const view = render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
  const panel = () => view.container.querySelector("aside")?.textContent;
  await act(() => wait());
  await act(async () => {
    api.setViewport({ scrollTop: 900 * 32 });
    await wait(250);
  });
  await act(async () => interactionOf(api).setOpenRow("r900"));
  expect(panel()).toBe("900");
  await act(async () => {
    api.setViewport({ scrollTop: 0 });
    await wait(250);
  });

  requests.length = 0;
  Object.assign(renders, { grid: 0, panel: 0 });
  const asked = () => requests.filter((op) => op === "resolve-row").length;
  await act(async () => api.refresh());
  await until(() => asked() === 1);
  expect(asked()).toBe(1);
  // Nothing changed on the server: nothing renders.
  expect(renders).toEqual({ grid: 0, panel: 0 });

  all = rows.map((row) => (row.id === "r900" ? { ...row, n: 5 } : row));
  await act(async () => api.refresh());
  await until(() => panel() === "5");
  expect(panel()).toBe("5");
  expect(renders.grid).toBe(0);
  expect(renders.panel).toBeGreaterThan(0);

  all = rows.filter((row) => row.id !== "r900");
  await act(async () => api.refresh());
  await until(() => panel() === undefined);
  expect(panel()).toBeUndefined();
  expect(asked()).toBe(3);
});
