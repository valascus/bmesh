import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGrid,
  scopedSelection,
  selectRange,
  toggleGroupSelection,
  type Adapter,
} from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { getRowId, makeAdapter, makeGrid, settle, type Row } from "./test-grouped-grid";

afterEach(() => cleanup());

const said = (container: HTMLElement): string =>
  [...container.querySelectorAll("[aria-live]")].map((e) => e.textContent).join("|");

describe("what is announced about the selection", () => {
  it("T-SL-67 ticking a group without a count is not announced as 0 rows", async () => {
    const api = makeGrid(makeAdapter(false));
    const { container } = render(<BMesh api={api} />);
    await settle();
    const group = api.getSnapshot().rows.find((r) => r.kind === "group")!;
    act(() => void expect(toggleGroupSelection(api, group.rowId, "all").ok).toBe(true));
    await settle(400);
    expect(said(container)).not.toContain("0 rows selected");
    expect(said(container)).toContain("Rows selected");
    api.destroy();
  });

  it("T-SL-67 an approximate count is announced as one", async () => {
    const api = makeGrid(makeAdapter());
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r30"]); // its group is not known yet
    });
    await settle(400);
    expect(said(container)).toContain("About 39 rows selected");
    api.destroy();
  });

  it("T-RR-04 a range that was cut at the limit is announced with its count (E-62)", async () => {
    const api = makeGrid(makeAdapter());
    api.setGroupBy([]);
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => {
      api.selectRows(["r3"]);
      void selectRange(api, "r9", { limit: 4 });
    });
    await settle(400);
    expect(said(container)).toContain("4 rows selected. The range was limited to 4 rows");
    api.destroy();
  });

  it("T-RR-02 a range that has to be read shows it at once, and a failure is said", async () => {
    const inner = makeAdapter();
    let fail = (): void => {};
    const adapter: Adapter<Row> = {
      ...inner,
      getRowIds: () =>
        new Promise((resolve) => {
          fail = () => resolve({ ok: false, error: { kind: "network", message: "down" } });
        }),
    };
    const api = createGrid<Row>({
      adapter,
      getRowId,
      selection: scopedSelection(),
      blockCache: { blockSize: 5 },
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      overscanRows: 0,
      initialViewport: { containerHeight: 80, rowHeight: 40 },
    });
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => void api.selectRows(["r0"]));
    act(() => void api.setViewport({ scrollTop: 40 * 30, containerHeight: 80 }));
    await settle(200);
    const grid = container.querySelector("[data-bmesh-part=grid]")!;
    act(() => void selectRange(api, "r30"));
    expect(api.getSnapshot().rangeResolving).toBe(true);
    expect(grid.getAttribute("aria-busy")).toBe("true");
    expect(grid.hasAttribute("data-bmesh-ranging")).toBe(true);
    await act(async () => fail());
    await settle(400);
    expect(grid.hasAttribute("data-bmesh-ranging")).toBe(false);
    expect(said(container)).toContain("The range was not selected.");
    expect([...api.getSelection().include.keys()]).toEqual(["r0"]);
    api.destroy();
  });

  it("T-RR-18 Escape gives up a range that is being read, says so, and keeps the selection", async () => {
    const adapter: Adapter<Row> = { ...makeAdapter(), getRowIds: () => new Promise(() => {}) };
    const api = createGrid<Row>({
      adapter,
      getRowId,
      selection: scopedSelection(),
      blockCache: { blockSize: 5 },
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      overscanRows: 0,
      initialViewport: { containerHeight: 80, rowHeight: 40 },
    });
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => void api.selectRows(["r0"]));
    act(() => void api.setViewport({ scrollTop: 40 * 30, containerHeight: 80 }));
    await settle(200);
    act(() => void selectRange(api, "r30"));
    const grid = container.querySelector("[data-bmesh-part=grid]")!;
    expect(grid.hasAttribute("data-bmesh-ranging")).toBe(true);
    const cell = container.querySelector('[data-bmesh-row-id="r30"] [data-bmesh-column-id]')!;
    act(() => void fireEvent.keyDown(cell, { key: "Escape" }));
    expect(grid.hasAttribute("data-bmesh-ranging")).toBe(false);
    await settle(400);
    expect(said(container)).toContain("The range was not selected.");
    expect([...api.getSelection().include.keys()]).toEqual(["r0"]);
    api.destroy();
  });

  it("T-SL-60 ticked rows that a ticked group drops because the filter hides them are announced", async () => {
    const api = makeGrid(makeAdapter());
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => void api.selectRows(["r1"])); // EUR
    await settle(400);
    act(() => {
      api.setFilter({ kind: "predicate", predicate: { field: "id", op: "neq", value: "r1" } });
    });
    await settle();
    const eur = api.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === "EUR")!;
    act(() => void toggleGroupSelection(api, eur.rowId, "all"));
    await settle(400);
    expect(said(container)).toContain(
      "19 rows selected. 1 selected row that the filter hides was deselected",
    );
    api.destroy();
  });
});
