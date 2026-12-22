// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InMemoryAdapter, querySurface, type Adapter, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal, testGetRowId, testRows, type TestRow } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { useGridSelector } from "./use-grid-selector";
import { useSelectionBanner, type SelectionBannerContext } from "../selection/use-selection-banner";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let viewportStub: ViewportStub;
beforeEach(() => {
  viewportStub = stubViewportSize();
});
afterEach(() => {
  cleanup();
  viewportStub.restore();
});

let api: GridApi<TestRow>;
let renderAgain: () => void;
let state: { text: string | undefined; slots: string[] };
let banner: SelectionBannerContext;

const Page = ({ adapter }: { adapter: Adapter<TestRow> }) => {
  const [, setTick] = useState(0);
  renderAgain = () => setTick((tick) => tick + 1);
  api = useGridApi<TestRow>({
    adapter,
    getRowId: testGetRowId,
    // A new option with every render: read once, so it neither rebuilds the grid nor fetches.
    querySurface: querySurface({ searchDebounceMs: 30, params: { mode: 1 } }),
  });
  const text = useGridSelector(api, (s) => s.search?.text);
  const slots = useGridSelector(api, (s) => s.filterSlots);
  state = { text, slots: Object.keys(slots) };
  banner = useSelectionBanner(api);
  return <BMesh api={api} />;
};

const surface = querySurface<TestRow>();
const settle = () => act(async () => settleReal(80));

it("T-QS-01 T-QS-06 the option is read once, and chrome follows the search and the slots", async () => {
  const inner = new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: testGetRowId,
  });
  const stats = { requests: 0 };
  const adapter: Adapter<TestRow> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows(query, ctx) {
      stats.requests += 1;
      return inner.getRows(query, ctx);
    },
  };
  render(
    <StrictMode>
      <Page adapter={adapter} />
    </StrictMode>,
  );
  await settle();
  expect(stats.requests).toBe(1);
  const first = api;
  for (let i = 0; i < 5; i += 1) act(() => renderAgain());
  await settle();
  expect(api).toBe(first);
  expect(stats.requests).toBe(1);

  act(() => {
    api.setSearch("4");
    api.setSearch("49");
  });
  expect(state).toEqual({ text: "49", slots: [] });
  expect(stats.requests).toBe(1);
  await settle();
  expect(stats.requests).toBe(2);
  expect(api.getLoadedRowIds()).toEqual(["49"]);

  act(() => {
    api.setFilterSlot("quick:none", { kind: "false" });
  });
  await settle();
  expect(state.slots).toEqual(["quick:none"]);
  expect(stats.requests).toBe(3);
  expect(api.getLoadedRowIds()).toEqual([]);
});

it("T-QS-18 a slot set from an effect, with a filter made in render, settles", async () => {
  const adapter = new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: testGetRowId,
  });
  let renders = 0;
  const Scoped = () => {
    const grid = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, querySurface: surface });
    useGridSelector(grid, (s) => s.filterSlots);
    renders += 1;
    const scope = { kind: "predicate", predicate: { field: "id", op: "eq", value: "4" } } as const;
    useEffect(() => {
      grid.setFilterSlot("scope", scope);
    }, [grid, scope]);
    api = grid;
    return <BMesh api={grid} />;
  };
  render(<Scoped />);
  await settle();
  expect(renders).toBeLessThan(5);
  expect(api.getLoadedRowIds()).toEqual(["4"]);
});

it("T-QS-19 the banner does not offer what a search or params refuse, and Ctrl+A takes the rows on screen", async () => {
  const inner = new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: testGetRowId,
  });
  const adapter: Adapter<TestRow> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
  };
  render(<Page adapter={adapter} />);
  await settle();
  // The page starts with params.
  expect(banner.canSelectAll).toBe(false);
  expect(banner.cannotSelectAllReason).toContain("params");
  await act(async () => void api.setParams({}));
  await settle();
  expect([banner.canSelectAll, banner.cannotSelectAllReason]).toEqual([true, undefined]);

  await act(async () => void api.setSearch("49"));
  expect(banner.canSelectAll).toBe(false); // at once, while the search still waits
  await settle();
  const cell = document.querySelector<HTMLElement>('[role="gridcell"]')!;
  await act(async () => cell.focus());
  await act(async () => void fireEvent.keyDown(cell, { key: "a", ctrlKey: true }));
  const { base, include } = api.getSelection();
  expect([base, [...include.keys()]]).toEqual(["none", ["49"]]);

  await act(async () => void api.setSearch(""));
  await settle();
  expect(banner.canSelectAll).toBe(true);
  expect(api.getSelectionCount()).toEqual({ value: 1, precision: "exact" });
});
