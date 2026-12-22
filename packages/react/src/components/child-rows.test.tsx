// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  InMemoryAdapter,
  childRows,
  createGrid,
  scopedSelection,
  err,
  gridError,
  ok,
  type Adapter,
} from "@bmesh/core";
import { afterEach, describe, expect, it } from "vitest";
import { createLatencyAdapter } from "../../../adapter-kit/src/latency-adapter";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  name: string;
  childCount?: number;
}

afterEach(cleanup);
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

const setup = async (latency: boolean) => {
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
  const view = render(<BMesh api={api} />);
  await settle();
  const $ = (selector: string) => view.container.querySelector<HTMLElement>(selector);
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
    expect(row("a0").getAttribute("aria-level")).toBe("2");
    expect(row("a1").textContent).toBe("Line 1");
    expect($(".bmesh")!.getAttribute("aria-rowcount")).toBe("5");

    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    expect($('[data-bmesh-row-id="a0"]')).toBeNull();
    expect($(".bmesh")!.getAttribute("aria-rowcount")).toBe("3");
  });

  it("T-TR-02 arrows and Enter on the chevron cell expand and collapse", async () => {
    const { $, state, press, focus } = await setup(latency);
    await focus("a");
    await press("ArrowRight");
    expect($('[data-bmesh-row-id="a0"]')).not.toBeNull();
    await press("ArrowLeft");
    expect($('[data-bmesh-row-id="a0"]')).toBeNull();
    await press("Enter");
    expect($('[data-bmesh-row-id="a0"]')).not.toBeNull();
    await press("ArrowDown");
    await press("ArrowLeft");
    expect(
      document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    ).toBe("a");
    expect(state.calls).toBe(1);
  });

  it("T-TR-03 a child row is opened by a click, never selected", async () => {
    const { api, row, cell, click } = await setup(latency);
    await click(row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!);
    await click(cell("a0"));
    expect(api.getSelection().include.size).toBe(0);
    act(() => cell("a0").focus());
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(api.getSelection().include.size).toBe(0);
    act(() => {
      api.selectAllMatching();
      api.selectRows(["a0"]);
    });
    expect(row("a").getAttribute("aria-selected")).toBe("true");
    expect(row("a0").getAttribute("aria-selected")).toBeNull();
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
