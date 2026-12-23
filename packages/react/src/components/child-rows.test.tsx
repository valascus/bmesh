// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  InMemoryAdapter,
  childRows,
  createGrid,
  scopedSelection,
  err,
  getChildRowId,
  gridError,
  ok,
  type Adapter,
  type ColumnOverlay,
} from "@bmesh/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLatencyAdapter } from "../../../adapter-kit/src/latency-adapter";
import { initGridOptions } from "../hooks/grid-options";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  name: string;
  childCount?: number;
}

/** The row id of a line of row "a". */
const line = (id: string): string => getChildRowId("a", id);
afterEach(cleanup);
/**
 * Until the DOM is at rest for 60 ms. A fixed wait was too short now and then, also on an idle machine:
 * an answer takes 5 ms here, and rows are drawn over several frames (T-TR-20).
 */
const settle = (): Promise<void> =>
  act(async () => {
    for (let changes = 1; changes > 0; ) {
      changes = 0;
      const observer = new MutationObserver((records) => void (changes += records.length));
      observer.observe(document.body, { childList: true, subtree: true });
      await new Promise((resolve) => setTimeout(resolve, 60));
      observer.disconnect();
    }
  });

const setup = async (latency: boolean, rowName?: (row: Row) => string) => {
  const state = { fail: false, lines: 2, calls: 0 };
  const memory: Adapter<Row> = Object.assign(
    new InMemoryAdapter<Row>({
      rows: [
        { id: "a", name: "Parent", childCount: 2 },
        { id: "b", name: "Plain" },
      ],
      columns: [{ id: "name", field: "name", type: "string" }],
      getRowId: (r) => r.id,
    }),
    {
      getChildren: async () => {
        state.calls += 1;
        if (state.fail) return err(gridError("network", "down"));
        return ok(
          Array.from({ length: state.lines }, (_, i) => ({ id: `a${i}`, name: `Line ${i}` })),
        );
      },
    },
  );
  const adapter = latency ? createLatencyAdapter(memory, { baseMs: 5, jitterMs: 0 }) : memory;
  const api = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    childRows: childRows(),
    selection: scopedSelection(),
  });
  if (rowName) initGridOptions(api, { interaction: { rowName } });
  const view = render(<BMesh api={api} />);
  await settle();
  const $ = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  await vi.waitFor(() => expect($('[data-bmesh-row-id="a"]')).not.toBeNull(), { timeout: 10_000 });
  const row = (id: string) => $(`[data-bmesh-row-id="${id}"]`)!;
  const cell = (id: string) => row(id).querySelector<HTMLElement>('[role="gridcell"]')!;
  const press = async (key: string) => {
    fireEvent.keyDown(document.activeElement!, { key });
    await settle();
  };
  const focus = async (id: string) => {
    act(() => cell(id).focus());
    await settle();
  };
  const click = async (element: HTMLElement) => {
    act(() => void fireEvent.click(element));
    await settle();
  };
  return { api, state, $, row, cell, press, focus, click };
};

describe.each([
  ["in-memory", false],
  ["latency", true],
])("child rows in React over the %s adapter", (_name, latency) => {
  it("T-TR-01 the chevron shows the lines, with treegrid levels and aria-expanded", async () => {
    const { $, row, cell, click } = await setup(latency);
    expect($('[role="treegrid"]')).not.toBeNull();
    expect(row("b").querySelector("[data-bmesh-tree-toggle]")).toBeNull();
    expect(cell("a").textContent).toContain("Parent");
    const chevron = row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!;
    expect(chevron.getAttribute("aria-label")).toBe("Show the 2 lines of a");
    expect(row("a").getAttribute("aria-expanded")).toBe("false");

    await click(chevron);
    expect(row("a").getAttribute("aria-expanded")).toBe("true");
    expect(row("a").getAttribute("aria-level")).toBe("1");
    expect(row(line("a0")).getAttribute("aria-level")).toBe("2");
    expect(row(line("a1")).textContent).toBe("Line 1");
    expect($(".bmesh")!.getAttribute("aria-rowcount")).toBe("5");

    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    expect(row(line("a0"))).toBeNull();
    expect($(".bmesh")!.getAttribute("aria-rowcount")).toBe("3");
  });

  it("T-TR-31 the viewport says whether a row of the window has a chevron", async () => {
    const { api, $ } = await setup(latency);
    const spacer = $(".bmesh-viewport-spacer")!;
    expect(spacer.hasAttribute("data-bmesh-tree")).toBe(true);
    await act(
      async () =>
        void api.setFilter({
          kind: "predicate",
          predicate: { field: "name", op: "eq", value: "Plain" },
        }),
    );
    await vi.waitFor(() => expect($('[data-bmesh-row-id="a"]')).toBeNull());
    expect($("[data-bmesh-tree-toggle]")).toBeNull();
    expect(spacer.hasAttribute("data-bmesh-tree")).toBe(false);
  });

  it("T-TR-02 arrows and Enter on the chevron cell expand and collapse", async () => {
    const { row, state, press, focus } = await setup(latency);
    await focus("a");
    await press("ArrowRight");
    expect(row(line("a0"))).not.toBeNull();
    await press("ArrowLeft");
    expect(row(line("a0"))).toBeNull();
    await press("Enter");
    expect(row(line("a0"))).not.toBeNull();
    await press("ArrowDown");
    await press("ArrowLeft");
    expect(
      document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    ).toBe("a");
    expect(state.calls).toBe(1);
  });

  it("T-KB-24 in a right-to-left grid Left opens the lines and Right closes them", async () => {
    const { $, row, press, focus } = await setup(latency);
    $(".bmesh")!.parentElement!.setAttribute("dir", "rtl");
    await focus("a");
    await press("ArrowRight");
    expect(row(line("a0"))).toBeNull();
    await focus("a");
    await press("ArrowLeft");
    expect(row(line("a0"))).not.toBeNull();
    await press("ArrowDown");
    await press("ArrowRight");
    expect(
      document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    ).toBe("a");
    await press("ArrowRight");
    expect(row(line("a0"))).toBeNull();
  });

  it("T-TR-20 lines stay on screen when a refresh fails, with the retry below them", async () => {
    const { api, state, row, click } = await setup(latency);
    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    state.fail = true;
    await act(async () => void api.refresh());
    await settle();
    expect(row(line("a0")).textContent).toBe("Line 0");
    expect(row("children:a").textContent).toContain("Lines could not be loaded");
    state.fail = false;
    await click(row("children:a").querySelector<HTMLElement>("button")!);
    expect(row("children:a")).toBeNull();
    expect(row(line("a1")).textContent).toBe("Line 1");
  });

  it("T-TR-03 a child row is opened by a click, never selected", async () => {
    const { api, row, cell, click } = await setup(latency);
    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    await click(cell(line("a0")));
    expect(api.getSelection().include.size).toBe(0);
    act(() => cell(line("a0")).focus());
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(api.getSelection().include.size).toBe(0);
    act(() => {
      api.selectAllMatching();
      api.selectRows([line("a0")]);
    });
    expect(row("a").getAttribute("aria-selected")).toBe("true");
    expect(row(line("a0")).getAttribute("aria-selected")).toBeNull();
    expect(api.getSelectionCount()).toEqual({ value: 2, precision: "exact" });
  });

  it("T-TR-04 the error row retries by click and by Enter; empty lines say so", async () => {
    const { api, state, $, row, press, focus, click } = await setup(latency);
    state.fail = true;
    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    expect(row("children:a").textContent).toContain("Lines could not be loaded");
    await click(row("children:a").querySelector<HTMLElement>("button")!);
    expect(state.calls).toBe(2);

    state.fail = false;
    state.lines = 0;
    await focus("a");
    await press("ArrowDown");
    await press("Enter");
    expect(state.calls).toBe(3);
    expect($('[data-bmesh-row-id="children:a"]')!.textContent).toBe("No lines");
    expect(api.getChildRowsState("a")).toEqual({ status: "ready", count: 0 });
  });
});

it("T-TR-01 text cells beside the chevron and an app renderer keep the column order", async () => {
  const columns = ["name", "note", "total"] as const;
  type Line = { id: string; childCount?: number } & Record<(typeof columns)[number], string>;
  const rowNamed = (id: string): Line => ({
    id,
    name: `n ${id}`,
    note: `o ${id}`,
    total: `t ${id}`,
  });
  const adapter: Adapter<Line> = Object.assign(
    new InMemoryAdapter<Line>({
      rows: [{ ...rowNamed("a"), childCount: 1 }, rowNamed("b")],
      columns: columns.map((id) => ({ id, field: id, type: "string" as const })),
      getRowId: (r) => r.id,
    }),
    { getChildren: async () => ok([rowNamed("a0")]) },
  );
  const renderCell = ({ row }: { row: Line }) => <i>{row.total}</i>;
  const api = createGrid<Line>({
    adapter,
    getRowId: (r) => r.id,
    childRows: childRows(),
    columns: [{ id: "total", renderCell } as unknown as ColumnOverlay<Line>],
  });
  const { container } = render(<BMesh api={api} />);
  await settle();
  const row = (id: string) => container.querySelector<HTMLElement>(`[data-bmesh-row-id="${id}"]`)!;
  const cells = (id: string) => [...row(id).querySelectorAll('[role="gridcell"]')];
  const check = (order: readonly string[]): void => {
    for (const id of ["a", line("a0"), "b"]) {
      expect(cells(id).map((cell) => cell.getAttribute("data-bmesh-column-id"))).toEqual(order);
      expect(cells(id).map((cell) => cell.getAttribute("aria-colindex"))).toEqual(["1", "2", "3"]);
      for (const column of columns) {
        const cell = cells(id)[order.indexOf(column)]!;
        expect(cell.textContent).toContain(rowNamed(id === line("a0") ? "a0" : id)[column]);
      }
    }
    const toggles = row("a").querySelectorAll("[data-bmesh-tree-toggle]");
    expect(toggles).toHaveLength(1);
  };
  act(() => void fireEvent.click(row("a").querySelector("[data-bmesh-tree-toggle]")!));
  await settle();
  check(["name", "note", "total"]);
  // The chevron moves to the new first column, whose text cell was a clone until now.
  for (const order of [
    ["note", "total", "name"],
    ["total", "name", "note"],
    ["name", "note", "total"],
  ]) {
    act(() => void api.setColumnOrder(order));
    await settle();
    check(order);
  }
  act(() => void fireEvent.click(row("a").querySelector("[data-bmesh-tree-toggle]")!));
  await settle();
  expect(row(line("a0"))).toBeNull();
});

it("T-TR-01 the chevron says the name that the app gives a row", async () => {
  const { row } = await setup(false, ({ name }) => `invoice ${name}`);
  expect(row("a").querySelector("[data-bmesh-tree-toggle]")!.getAttribute("aria-label")).toBe(
    "Show the 2 lines of invoice Parent",
  );
});
