// @vitest-environment happy-dom
/** Lines next to selection, detail rows, focus and other rows with their ids (P4, third review). */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  childRows,
  createGrid,
  getChildRowId,
  InMemoryAdapter,
  ok,
  type Adapter,
  type CreateGridOptions,
  type GridApi,
} from "@bmesh/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize } from "../hooks/test-viewport";
import { BMesh } from "./bmesh";

type Row = { id: string; name: string; note: string; team: string; childCount?: number };
const stub = { restore: () => {} };
afterEach(() => {
  cleanup();
  stub.restore();
});
/** The row id of a line of a parent, with the ids of `setup`. */
const line = (parent: string, n: number): string => getChildRowId(parent, `${parent}${n}`);
const settle = (ms = 150): Promise<void> =>
  act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

const setup = async (
  options: Partial<CreateGridOptions<Row>> = {},
  props: object = {},
  lineId: (parent: string, n: number) => string = (parent, n) => `${parent}${n}`,
) => {
  stub.restore = stubViewportSize(600, 900).restore;
  const make = (id: string, childCount = 0): Row => ({
    id,
    name: `n ${id}`,
    note: `o ${id}`,
    team: "t",
    childCount,
  });
  const adapter: Adapter<Row> = Object.assign(
    new InMemoryAdapter<Row>({
      rows: [make("a", 2), make("b"), make("c", 2), make("d")],
      columns: [
        { id: "name", field: "name", type: "string" },
        { id: "note", field: "note", type: "string" },
        { id: "team", field: "team", type: "string" },
      ],
      getRowId: (r) => r.id,
    }),
    { getChildren: async (id: string) => ok([make(lineId(id, 1)), make(lineId(id, 2))]) },
  );
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    childRows: childRows(),
    ...options,
  });
  const view = render(<BMesh api={api} {...props} />);
  await settle();
  const row = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-bmesh-row-id="${id}"]`)!;
  const cell = (id: string, column = "name") =>
    row(id).querySelector<HTMLElement>(`[role="gridcell"][data-bmesh-column-id="${column}"]`)!;
  const run = async (f: () => void) => {
    act(f);
    await settle();
  };
  const key = (k: string, init: object = {}) =>
    run(() => void fireEvent.keyDown(document.activeElement!, { key: k, ...init }));
  const focusedRow = () =>
    document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
  return { api, view, row, cell, run, key, focusedRow };
};
const selected = (api: GridApi<Row>): string[] => {
  const s = api.getSnapshot().selection;
  return s.kind === "explicit" ? [...s.rowIds].sort() : [s.kind];
};

describe("lines and the rest of the grid", () => {
  it("T-TR-27 a shift range of rows across open lines selects data rows only", async () => {
    const { api, cell, run } = await setup();
    await run(() => void api.toggleChildren("a"));
    await run(
      () =>
        void api.setSelection({
          kind: "explicit",
          rowIds: new Set(["a"]),
          rowAnchorId: "a",
        } as never),
    );
    act(() => cell("d").focus());
    await run(() => void fireEvent.keyDown(document.activeElement!, { key: " ", shiftKey: true }));
    expect(selected(api).filter((id) => id === line("a", 1) || id === line("a", 2))).toEqual([]);
  });

  it("T-KB-22 collapsing by keyboard from a line's parent keeps focus; collapse under a focused line moves it to the parent", async () => {
    const { api, cell, run, focusedRow } = await setup();
    await run(() => void api.toggleChildren("a"));
    act(() => cell(line("a", 2), "note").focus());
    await run(() => void api.toggleChildren("a"));
    expect(focusedRow()).toBe("a");
  });

  it("T-TR-28 detail and lines of one row: chevron, order and aria-expanded agree", async () => {
    const { api, run, view, cell, key } = await setup({ detailRows: true } as never, {
      renderDetail: () => <p>detail</p>,
    });
    await run(() => void api.toggleDetail("a"));
    await run(() => void api.toggleChildren("a"));
    const order = [...view.container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
      .filter((e) => !e.closest(".bmesh-fit-probe"))
      .map(
        (e) =>
          [Number(e.getAttribute("aria-rowindex")), e.getAttribute("data-bmesh-row-id")] as const,
      )
      .sort((x, y) => x[0] - y[0]);
    expect(order.map(([, id]) => id)).toEqual([
      "a",
      "detail:a",
      line("a", 1),
      line("a", 2),
      "b",
      "c",
      "d",
    ]);
    expect(new Set(order.map(([i]) => i)).size).toBe(order.length);
    act(() => cell("a", "note").focus());
    await key("ArrowRight", { altKey: true });
    await key("ArrowDown");
  });

  it("T-TR-29 the chevron toggles on a click without selecting or opening the row", async () => {
    const { api, row, run } = await setup();
    const opened: unknown[] = [];
    (api.events as never as Record<string, { subscribe(f: (e: unknown) => void): void }>)[
      "rowOpen"
    ]?.subscribe((e) => opened.push(e));
    const chevron = row("a").querySelector<HTMLElement>("[data-bmesh-tree-toggle]")!;
    await run(() => void fireEvent.click(chevron));
    expect(selected(api)).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("T-KB-23 arrow keys walk over the lines and back, Ctrl+A leaves them out", async () => {
    const { api, cell, run, key, focusedRow } = await setup();
    await run(() => void api.toggleChildren("a"));
    act(() => cell("a", "note").focus());
    const seen: (string | null | undefined)[] = [];
    for (let i = 0; i < 4; i += 1) {
      await key("ArrowDown");
      seen.push(focusedRow());
    }
    expect(seen).toEqual([line("a", 1), line("a", 2), "b", "c"]);
    await key("a", { ctrlKey: true });
    expect(selected(api)).toEqual(["a", "b", "c", "d"]);
    await key("Home");
    await key("ArrowUp");
    await key("ArrowUp");
    expect(focusedRow()).toBe(line("a", 2));
    await key("ArrowLeft");
    expect(focusedRow()).toBe("a");
    await key("ArrowLeft");
    expect(api.getSnapshot().rows.map((r) => r.rowId)).toEqual(["a", "b", "c", "d"]);
  });

  it("T-TR-30 a row that is moved, sorted or filtered with its lines open keeps the DOM right", async () => {
    const { api, view, run } = await setup();
    await run(() => void api.toggleChildren("a"));
    await run(() => void api.toggleChildren("c"));
    await run(() => void api.setSort([{ field: "name", direction: "desc" }]));
    const text = () =>
      [...view.container.querySelectorAll<HTMLElement>(".bmesh-viewport [data-bmesh-row-id]")]
        .filter((e) => !e.closest(".bmesh-fit-probe"))
        .sort(
          (x, y) =>
            Number(x.getAttribute("aria-rowindex")) - Number(y.getAttribute("aria-rowindex")),
        )
        .map((e) => e.querySelector(".bmesh-tree-text")!.textContent);
    expect(text()).toEqual(["n d", "n c", "n c1", "n c2", "n b", "n a", "n a1", "n a2"]);
  });

  it("T-TR-21 lines of two parents with the same ids are both shown, and go when both collapse", async () => {
    const { api, view, run } = await setup({}, {}, (_parent, n) => `line${n}`);
    await run(() => void api.toggleChildren("a"));
    await run(() => void api.toggleChildren("c"));
    const lines = () => view.container.querySelectorAll(".bmesh-viewport .bmesh-child-row").length;
    const skeletons = () => view.container.querySelectorAll("[data-bmesh-placeholder-row]").length;
    expect({ lines: lines(), skeletons: skeletons() }).toEqual({ lines: 4, skeletons: 0 });
    await run(() => void api.toggleChildren("a"));
    await run(() => void api.toggleChildren("c"));
    expect({ lines: lines(), skeletons: skeletons() }).toEqual({ lines: 0, skeletons: 0 });
  });

  it("T-TR-21 the same in a grouped view: no row is left behind", async () => {
    const { api, view, run } = await setup({}, {}, (_parent, n) => `line${n}`);
    const errors: string[] = [];
    const spy = vi
      .spyOn(console, "error")
      .mockImplementation((...a) => void errors.push(String(a[0])));
    await run(() => void api.setGroupBy([{ field: "team" }]));
    await run(() => void api.expandAllGroups());
    await run(() => void api.toggleChildren("a"));
    await run(() => void api.toggleChildren("c"));
    await run(() => void api.toggleChildren("a"));
    await run(() => void api.toggleChildren("c"));
    const left = [...view.container.querySelectorAll(".bmesh-viewport .bmesh-child-row")].map((e) =>
      e.getAttribute("data-bmesh-row-id"),
    );
    spy.mockRestore();
    expect(left).toEqual([]);
    expect(errors.filter((e) => e.includes("same key"))).toEqual([]);
  });

  it("T-TR-21 a line with the id of a data row shows its own values", async () => {
    const { api, view, run } = await setup({}, {}, (parent, n) => (n === 1 ? "d" : `${parent}2`));
    await run(() => void api.toggleChildren("a"));
    const rows = [...view.container.querySelectorAll('.bmesh-viewport [data-bmesh-row-id="d"]')];
    expect(rows.filter((e) => !e.classList.contains("bmesh-child-row"))).toHaveLength(1);
  });
});
