// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGrid, InMemoryAdapter, viewState, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal } from "../hooks/test-adapters";
import { effectiveLayout, getMoneyFloor, setMoneyFloorMeasure } from "./money-floor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(cleanup);

interface Row {
  id: string;
  amount: number;
  name: string;
}

// 10 px per character: "1,234.00" is 8 chars -> 80 + 16 padding + 2 = 98.
const measure = (text: string) => text.length * 10;

const makeRows = (n: number, wideFrom = Infinity): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    amount: i >= wideFrom ? 123_456_789.5 : 12.5,
    name: `n${i}`,
  }));

const makeApi = (rows: Row[]): GridApi<Row> => {
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string" },
      { id: "amount", field: "amount", type: "currency", currency: "GBP" },
    ],
    getRowId: (row) => row.id,
  });
  return createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    initialViewport: { containerHeight: 320, containerWidth: 800, rowHeight: 32 },
    viewState: viewState(),
  });
};

/** `columnsChange` lands with the column events (later phase); subscribe once it exists. */
const watchColumnsChange = (api: GridApi<Row>, listener: () => void): void => {
  const events = api.events as unknown as Record<string, { subscribe(l: () => void): unknown }>;
  events.columnsChange?.subscribe(listener);
};

const settle = async () => {
  await act(async () => {
    await settleReal();
  });
};

describe("money width floor (R-PRO-02, E-158)", () => {
  it("T-CP-16 a width applied below the floor renders at the floor; ViewState.widths and columnsChange are untouched", async () => {
    const api = makeApi(makeRows(30));
    setMoneyFloorMeasure(api, measure);
    let columnsChanges = 0;
    watchColumnsChange(api, () => {
      columnsChanges += 1;
    });
    await settle();

    // A width from applyViewState (the same path a token or a link takes) below the floor.
    const applied = api.applyViewState({
      version: 1,
      columns: { order: ["name", "amount"], widths: { amount: 50 }, hidden: [] },
    } as never);
    expect(applied.ok).toBe(true);
    await settle();
    columnsChanges = 0;

    const snapshot = api.getSnapshot();
    expect(snapshot.columnLayout.widths.amount).toBe(50);
    const layout = effectiveLayout(api, snapshot);
    // "12.5" formats as a currency amount; the floor is its measured width plus the padding.
    const floor = getMoneyFloor(api, "amount")!;
    expect(floor).toBeGreaterThan(50);
    expect(layout.widths.amount).toBe(floor);
    expect(layout.widths.name).toBe(snapshot.columnLayout.widths.name);
    expect(layout.totalWidth).toBe(layout.widths.name! + layout.widths.amount!);
    // Core state is unchanged and nothing was emitted.
    expect(api.getViewState()!.columns.widths.amount).toBe(50);
    expect(columnsChanges).toBe(0);
    // Same object while nothing changes: identity-based memoisation keeps working.
    expect(effectiveLayout(api, snapshot)).toBe(layout);
    expect(effectiveLayout(api, { ...snapshot, rows: [...snapshot.rows] })).toBe(layout);
    // A width above the floor is not lowered, and the layout is the one of the state.
    api.setColumnWidth("amount", floor + 100);
    const wider = api.getSnapshot();
    expect(effectiveLayout(api, wider)).toBe(wider.columnLayout);
    api.destroy();
  });

  it("T-CP-16 a later block with a wider value grows the rendered width for the session", async () => {
    const api = makeApi(makeRows(600, 400));
    setMoneyFloorMeasure(api, measure);
    let columnsChanges = 0;
    watchColumnsChange(api, () => {
      columnsChanges += 1;
    });
    await settle();
    const before = effectiveLayout(api, api.getSnapshot()).widths.amount!;
    expect(api.getSnapshot().rowIdByIndex).not.toContain("450");

    api.setViewport({ scrollTop: 450 * 32 });
    await settle();
    const wide = effectiveLayout(api, api.getSnapshot());
    expect(wide.widths.amount!).toBeGreaterThan(before);
    expect(api.getViewState()!.columns.widths.amount ?? before).not.toBe(wide.widths.amount);

    // Scrolling back: the floor never shrinks within the session.
    api.setViewport({ scrollTop: 0 });
    await settle();
    expect(effectiveLayout(api, api.getSnapshot()).widths.amount).toBe(wide.widths.amount);
    expect(columnsChanges).toBe(0);
    api.destroy();
  });

  it("T-CP-16 the rendered header and rows use the floored width", async () => {
    const api = makeApi(makeRows(30));
    setMoneyFloorMeasure(api, measure);
    api.applyViewState({
      version: 1,
      columns: { order: ["name", "amount"], widths: { amount: 50 }, hidden: [] },
    } as never);
    const { container } = render(<BMesh api={api} aria-label="Items" />);
    await settle();
    const floor = getMoneyFloor(api, "amount")!;
    expect(floor).toBeGreaterThan(50);
    const headerCell = container.querySelector<HTMLElement>(
      '[role="columnheader"][data-bmesh-column-id="amount"]',
    );
    expect(headerCell).not.toBeNull();
    expect(headerCell!.style.width).toBe(`${floor}px`);
    const cell = container.querySelector<HTMLElement>(
      '[role="gridcell"][data-bmesh-column-id="amount"]',
    );
    expect(cell?.style.inlineSize ?? cell?.parentElement?.style.inlineSize).toBe(`${floor}px`);
    expect(api.getViewState()!.columns.widths.amount).toBe(50);
  });

  it("non-amount columns are never floored", async () => {
    const api = makeApi(makeRows(10));
    setMoneyFloorMeasure(api, measure);
    await settle();
    expect(getMoneyFloor(api, "name")).toBeUndefined();
    api.destroy();
  });

  it("gives a layout again after a formatter of the app threw once", async () => {
    const api = makeApi(makeRows(3));
    setMoneyFloorMeasure(api, measure);
    api.start();
    await settle();
    const format = vi.spyOn(api, "getFormattedCellValue").mockImplementationOnce(() => {
      throw new Error("a formatter of the app");
    });
    const snapshot = api.getSnapshot();
    expect(() => effectiveLayout(api, snapshot)).toThrow("a formatter of the app");
    // An error boundary that tries again gets here with the same rows and columns.
    expect(effectiveLayout(api, snapshot)?.visibleMain).toEqual(snapshot.columnLayout.visibleMain);
    format.mockRestore();
    api.destroy();
  });

  it("T-CP-16 measures every row when the formatter threw for one after the first", async () => {
    const api = makeApi(makeRows(3, 1));
    setMoneyFloorMeasure(api, measure);
    api.start();
    await settle();
    const snapshot = api.getSnapshot();
    const real = api.getFormattedCellValue;
    let calls = 0;
    const format = vi.spyOn(api, "getFormattedCellValue").mockImplementation((...of) => {
      calls += 1;
      if (calls === 2) throw new Error("a formatter of the app");
      return real(...of);
    });
    expect(() => effectiveLayout(api, snapshot)).toThrow("a formatter of the app");
    // The first row is measured, and the wide second one is the one that threw.
    expect(effectiveLayout(api, snapshot).widths.amount).toBe(real("1", "amount").length * 10 + 18);
    expect(calls).toBe(4);
    format.mockRestore();
    api.destroy();
  });
});
