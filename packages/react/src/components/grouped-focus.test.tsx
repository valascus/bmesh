// @vitest-environment happy-dom
/**
 * Focus in a grouped view (INV-12, E-31, E-45; T-KB-10 and T-KB-12): the focused row stays mounted
 * and focused while it is outside the window, wherever its index goes, and the arrow keys walk
 * absolute display indices.
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter, type Adapter, type GridApi } from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  region: number;
  name: string;
}
afterEach(cleanup);
// happy-dom does not parse escaped attribute selectors: raw values, and ids without quotes.
beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());
const settle = (ms = 120): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const row = (id: string, region: number): Row => ({ id, region, name: `name ${id}` });
const G = (region: number): string => `group:region:number:${region}`;

const setup = async (rows: readonly Row[], detail = false, grouped = true) => {
  const memory = (data: readonly Row[]) =>
    new InMemoryAdapter<Row>({
      rows: data,
      columns: [
        { id: "region", field: "region", type: "number" },
        { id: "name", field: "name", type: "string" },
      ],
      getRowId: (r) => r.id,
    });
  let inner = memory(rows);
  /** ms per group; the group list answers at once. */
  const delay: Record<string, number> = {};
  const gate: { hold: Promise<void> | undefined } = { hold: undefined };
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    async getRows(query) {
      // The rows of one group come through `getRows` too: every group shares the longest delay.
      if (!query.groupBy?.length) await gate.hold;
      const ms = query.groupBy?.length ? 0 : Math.max(0, ...Object.values(delay));
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      return inner.getRows(query);
    },
    async getGroupChildren(req) {
      await gate.hold;
      const ms = delay[String(req.path[0]?.key)] ?? 0;
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      return inner.getGroupChildren(req);
    },
  };
  const api: GridApi<Row> = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    detailRows: detail,
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: grouped ? [{ field: "region" }] : [],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    },
  });
  const view = render(
    <BMesh api={api} {...(detail ? { renderDetail: () => <i>detail</i> } : {})} />,
  );
  await settle();
  return {
    api,
    delay,
    gate,
    setRows: (next: readonly Row[]) => void (inner = memory(next)),
    ...view,
  };
};
const mounted = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")].map(
    (e) => e.getAttribute("data-bmesh-row-id")!,
  );
const cell = (id: string): HTMLElement =>
  document
    .querySelector<HTMLElement>(`[data-bmesh-row-id='${id}']`)!
    .querySelector<HTMLElement>("[data-bmesh-column-id]")!;
const focusedRow = (): string | null | undefined =>
  document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
const press = async (key: string): Promise<void> => {
  act(() => void fireEvent.keyDown(document.activeElement!, { key }));
  await settle();
};
const topOf = (id: string): number =>
  Number(
    /translateY\((.*)px\)/.exec(
      cell(id).closest<HTMLElement>(".bmesh-row-positioner")!.style.transform,
    )![1],
  );
/** Group 1 has 500 rows, groups 2 and 3 have 3 each. */
const three = (): Row[] => [
  ...Array.from({ length: 500 }, (_, i) => row(`a${i}`, 1)),
  ...["b0", "b1", "b2"].map((id) => row(id, 2)),
  ...["c0", "c1", "c2"].map((id) => row(id, 3)),
];

describe("focus in a grouped view", () => {
  it("T-KB-10a a focused group row scrolled out of the window stays mounted (INV-12)", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, i));
    const { api, container } = await setup(rows);
    act(() => cell(G(0)).focus());
    expect(focusedRow()).toBe(G(0));
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(mounted(container)).toContain(G(200));
    expect(document.activeElement).not.toBe(document.body);
    expect(focusedRow()).toBe(G(0));
  });

  it("T-KB-10c flat view, a focused row scrolled out of the window stays mounted", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, 1));
    const { api } = await setup(rows, false, false);
    act(() => cell("r1").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(focusedRow()).toBe("r1");
  });

  it("T-KB-10b grouped view, a focused data row scrolled out of the window stays mounted", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row(`r${i}`, 1));
    const { api } = await setup(rows);
    act(() => void api.toggleGroup(G(1)));
    await settle();
    act(() => cell("r1").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    expect(focusedRow()).toBe("r1");
  });

  it("T-KB-10d the retained row follows its index when groups above it expand and collapse", async () => {
    const { api } = await setup(Array.from({ length: 500 }, (_, i) => row(`r${i}`, i)));
    act(() => void api.toggleGroup(G(5)));
    await settle();
    act(() => cell("r5").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    const element = document.activeElement;
    expect(topOf("r5")).toBe(6 * 32);
    act(() => void api.toggleGroup(G(1)));
    await settle();
    expect(focusedRow()).toBe("r5");
    expect(document.activeElement).toBe(element);
    expect(topOf("r5")).toBe(7 * 32);
    const aria = element!.closest("[data-bmesh-row-id]")!;
    expect(aria.getAttribute("aria-rowindex")).toBe("9");
    expect(aria.getAttribute("aria-level")).toBe("2");
    act(() => void api.toggleGroup(G(1)));
    await settle();
    expect(focusedRow()).toBe("r5");
    expect(topOf("r5")).toBe(6 * 32);
  });

  it("T-KB-10e an arrow key on a row outside the window moves to its neighbour", async () => {
    const { api } = await setup(Array.from({ length: 500 }, (_, i) => row(`r${i}`, i)));
    act(() => cell(G(3)).focus());
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    await press("ArrowDown");
    // happy-dom does not fire `scroll` when a script sets `scrollTop`.
    act(() => void fireEvent.scroll(document.querySelector(".bmesh-viewport")!));
    await settle(200);
    expect(focusedRow()).toBe(G(4));
  });

  it("T-KB-10f a jump that brings the focused row back as an overscan row keeps its focus", async () => {
    const { api } = await setup(Array.from({ length: 500 }, (_, i) => row(`r${i}`, i)));
    act(() => cell(G(0)).focus());
    const element = document.activeElement;
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle();
    act(() => void api.setViewport({ scrollTop: 32 * 5 }));
    await settle(40); // before the fill of the cold commit
    expect(document.activeElement).toBe(element);
    await settle();
    expect(document.activeElement).toBe(element);
  });

  it("T-KB-12a collapsing the group of the focused row moves focus to the group row", async () => {
    const { api } = await setup(three());
    act(() => void api.expandAllGroups());
    await settle();
    act(() => cell("a1").focus());
    act(() => void api.toggleGroup(G(1)));
    await settle();
    expect(focusedRow()).toBe(G(1));
    expect(api.getSnapshot().focusedCell?.rowId).toBe(G(1));
  });

  it("T-KB-12b the same while the focused row is outside the window", async () => {
    const { api } = await setup(three());
    act(() => void api.expandAllGroups());
    await settle();
    act(() => cell("a1").focus());
    act(() => void api.setViewport({ scrollTop: 32 * 300 }));
    await settle();
    expect(focusedRow()).toBe("a1");
    act(() => void api.toggleGroup(G(1)));
    await settle();
    expect(focusedRow()).toBe(G(1));
  });

  it("T-KB-12c a refetch that reloads the group keeps focus on the same row", async () => {
    const { api, delay } = await setup([row("a", 1), row("b", 1), row("c", 2)]);
    act(() => void api.expandAllGroups());
    await settle();
    act(() => cell("b").focus());
    delay[1] = 80;
    act(() => void api.refetch());
    await settle(300);
    expect(focusedRow()).toBe("b");
  });

  it("T-KB-14a a deleted row of an open group gives focus to the row that takes its index", async () => {
    const { api, setRows } = await setup([row("a", 1), row("b", 1), row("c", 1), row("d", 2)]);
    act(() => void api.expandAllGroups());
    await settle();
    act(() => cell("b").focus());
    setRows([row("a", 1), row("c", 1), row("d", 2)]);
    act(() => void api.refresh());
    await settle();
    expect(focusedRow()).toBe("c");
  });

  it("T-KB-04a ArrowDown into a group that still loads waits for its first row", async () => {
    const { api, gate } = await setup([row("a", 1), row("b", 1), row("c", 2)]);
    act(() => cell(G(1)).focus());
    let release = (): void => {};
    gate.hold = new Promise((resolve) => (release = resolve));
    act(() => void api.toggleGroup(G(1)));
    act(() => void fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }));
    await settle(40);
    expect(focusedRow()).toBe(G(1));
    release();
    await settle(200);
    expect(focusedRow()).toBe("a");
  });

  it("T-KB-04d keys pressed while a row loads each count: the next one starts where the last one goes", async () => {
    const { api, gate } = await setup([row("a", 1), row("b", 1), row("c", 1), row("d", 2)]);
    act(() => cell(G(1)).focus());
    let release = (): void => {};
    gate.hold = new Promise((resolve) => (release = resolve));
    act(() => void api.toggleGroup(G(1)));
    const down = (key = "ArrowDown") =>
      act(() => void fireEvent.keyDown(document.activeElement!, { key }));
    down();
    down();
    down();
    down("ArrowUp");
    release();
    await settle(300);
    expect(focusedRow()).toBe("b");
  });

  it("T-KB-04e keys pressed at the edge of the drawn rows each count", async () => {
    const { api } = await setup(
      Array.from({ length: 500 }, (_, i) => row(`r${i}`, i)),
      false,
      false,
    );
    act(() => void api.setViewport({ scrollTop: 32 * 200 }));
    await settle(20);
    const drawn = mounted(document.body);
    const at = Math.max(...drawn.map((id) => Number(id.slice(1))));
    // The next row is loaded, and outside the window. (Inside it but not drawn yet: T-A11Y-07.)
    expect(api.getRow(`r${at + 1}`)).toBeDefined();
    act(() => cell(`r${at}`).focus());
    act(() => {
      for (let i = 0; i < 3; i += 1)
        fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    });
    // happy-dom does not fire `scroll` when a script sets `scrollTop`.
    act(() => void fireEvent.scroll(document.querySelector(".bmesh-viewport")!));
    await settle(300);
    expect(focusedRow()).toBe(`r${at + 3}`);
  });

  it("T-KB-04b collapsing the group drops the waiting move", async () => {
    const { api, gate } = await setup([row("a", 1), row("b", 1), row("c", 2)]);
    act(() => cell(G(1)).focus());
    let release = (): void => {};
    gate.hold = new Promise((resolve) => (release = resolve));
    act(() => void api.toggleGroup(G(1)));
    act(() => void fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" }));
    act(() => void api.toggleGroup(G(1)));
    release();
    await settle(300);
    expect(focusedRow()).toBe(G(1));
  });

  it("T-KB-04c arrow keys pass over an open detail row", async () => {
    const { api } = await setup([row("a", 1), row("b", 1), row("c", 2)], true);
    act(() => void api.expandAllGroups());
    await settle();
    act(() => void api.toggleDetail("a"));
    await settle();
    act(() => cell("a").focus());
    await press("ArrowDown");
    expect(focusedRow()).toBe("b");
    await press("ArrowUp");
    expect(focusedRow()).toBe("a");
  });
});
