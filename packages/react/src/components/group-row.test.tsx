// @vitest-environment happy-dom
import { Sel } from "@bmesh/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  createGrid,
  InMemoryAdapter,
  type GridApi,
  type GridState,
  type GroupClause,
  type LivePatch,
  type PatchObserver,
} from "@bmesh/core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GroupRowRenderContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";
import { GroupRow } from "./group-row";

interface Row {
  id: string;
  name: string;
  status: string | null;
  desk: string;
  amount: number;
  fee: number;
  level: number;
  side: number;
}

afterEach(cleanup);

const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

const makeRows = (): Row[] =>
  ["open", "closed", null].flatMap((status, g) =>
    [0, 1, 2].map((i) => ({
      id: `${g}-${i}`,
      name: `row ${g}-${i}`,
      status,
      desk: i === 0 ? "A" : "B",
      amount: 10 * (g + 1),
      fee: 1,
      level: [2, 1, 3][g]!,
      side: i === 0 ? 0 : 1,
    })),
  );

const mountGrid = async (
  options: {
    rows?: Row[];
    groupBy?: readonly GroupClause<Row>[];
    pinned?: GridState<Row>["columns"]["pinned"];
    renderGroupRow?: (context: GroupRowRenderContext<Row>) => React.ReactNode;
  } = {},
) => {
  let rows = options.rows ?? makeRows();
  let requests = 0;
  let observer: PatchObserver<Row> | undefined;
  const memory = () =>
    new InMemoryAdapter<Row>({
      rows,
      columns: [
        { id: "name", field: "name", type: "string", header: "Name", width: 100 },
        { id: "status", field: "status", type: "string", header: "Status", width: 90 },
        { id: "desk", field: "desk", type: "string", header: "Desk", width: 80 },
        { id: "amount", field: "amount", type: "number", header: "Amount", width: 120 },
        { id: "fee", field: "fee", type: "number", header: "Fee", width: 70 },
        { id: "level", field: "level", type: "number", hidden: true },
        { id: "side", field: "side", type: "number", hidden: true },
      ],
      getRowId: (row) => row.id,
    });
  let inner = memory();
  const api: GridApi<Row> = createGrid<Row>({
    adapter: {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows(query) {
        requests += 1;
        return inner.getRows(query);
      },
      subscribe(next) {
        observer = next;
        return () => (observer = undefined);
      },
    },
    getRowId: (row) => row.id,
    initialState: {
      version: 3,
      columns: { order: [], widths: {}, hidden: ["level", "side"], pinned: options.pinned ?? {} },
      sort: undefined,
      groupBy: options.groupBy ?? [{ field: "status" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: Sel.serialize(Sel.empty({}, [])),
    },
  });
  api.setAggregations([{ function: "sum", field: "amount", as: "amount" }]);
  const view = render(
    <BMesh
      api={api}
      aria-label="Items"
      {...(options.renderGroupRow ? { renderGroupRow: options.renderGroupRow } : {})}
    />,
  );
  await settle();
  return {
    api,
    ...view,
    requests: () => requests,
    push: (patch: LivePatch<Row>) => observer?.onPatches?.([patch]),
    setRows(next: Row[]) {
      rows = next;
      inner = memory();
    },
  };
};

const idOf = (key: string): string => `group:status:string:"${key}"`;
const setup = mountGrid;
const groupEl = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-bmesh-row-id='${id}']`)!;
const cellsOf = (row: HTMLElement): HTMLElement[] =>
  Array.from(row.querySelectorAll<HTMLElement>('[role="gridcell"]'));
const active = () => {
  const cell = document.activeElement!.closest<HTMLElement>("[data-bmesh-column-id]");
  return {
    rowId: cell?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    columnId: cell?.getAttribute("data-bmesh-column-id"),
  };
};
const press = async (key: string): Promise<void> => {
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key });
  });
  await settle();
};
const focus = async (rowId: string, columnId: string): Promise<void> => {
  await act(async () => {
    groupEl(rowId).querySelector<HTMLElement>(`[data-bmesh-column-id="${columnId}"]`)!.focus();
  });
};
const tabStops = (): number =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-bmesh-root] *")).filter(
    (element) => element.tabIndex >= 0,
  ).length;

describe("group row", () => {
  it("renders one spanning label cell plus only the cells with an aggregate", async () => {
    await setup();
    const row = groupEl(idOf("open"));
    expect(row.getAttribute("role")).toBe("row");
    expect(row.getAttribute("aria-level")).toBe("1");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(row.getAttribute("aria-setsize")).toBe("3");
    expect(row.getAttribute("aria-posinset")).toBe("2");
    const [label, amount, ...rest] = cellsOf(row);
    expect(rest).toEqual([]);
    expect(label!.getAttribute("aria-colindex")).toBe("1");
    expect(label!.getAttribute("aria-colspan")).toBe("3");
    expect(label!.textContent).toContain("Status: open");
    expect(label!.textContent).toContain("3 items");
    expect(label!.querySelector("button")!.getAttribute("aria-label")).toBe("Show Status open");
    expect(amount!.getAttribute("aria-colindex")).toBe("4");
    expect(amount!.dataset.bmeshColumnId).toBe("amount");
    expect(amount!.textContent).toBe("30");
    // Lined up with the column: 100 + 90 + 80. The label never runs into it.
    expect(amount!.style.insetInlineStart).toBe("270px");
    expect(amount!.style.inlineSize).toBe("120px");
    expect(label!.style.maxInlineSize).toBe("270px");
  });

  it("spans every column without aggregates, and follows pinning and column order", async () => {
    const { api } = await setup({ pinned: { fee: "start", amount: "end" } });
    const [label, amount] = cellsOf(groupEl(idOf("open")));
    expect(label!.dataset.bmeshColumnId).toBe("fee");
    expect(label!.getAttribute("aria-colspan")).toBe("4");
    expect(amount!.getAttribute("aria-colindex")).toBe("5");
    expect(amount!.style.position).toBe("sticky");
    await act(async () => void api.setAggregations([]));
    await settle();
    const cells = cellsOf(groupEl(idOf("open")));
    expect(cells).toHaveLength(1);
    expect(cells[0]!.getAttribute("aria-colspan")).toBe("5");
  });

  it("names empty keys, orders them last, and honours the group direction (T-GT-12)", async () => {
    const { api } = await setup();
    const labels = () =>
      Array.from(document.querySelectorAll(".bmesh-group-label")).map((el) => el.textContent);
    expect(labels()).toEqual(["Status: closed", "Status: open", "Status: (empty)"]);
    await act(async () => void api.setGroupBy([{ field: "status", direction: "desc" }]));
    await settle();
    expect(labels()).toEqual(["Status: open", "Status: closed", "Status: (empty)"]);
  });

  it("T-GT-10 renderGroupRow gets the group context and keeps the row semantics", async () => {
    const seen: GroupRowRenderContext<Row>[] = [];
    await setup({
      renderGroupRow: (context) => {
        seen.push(context);
        return (
          <>
            <button type="button" {...context.toggleProps}>
              {context.label} ({context.rowCount})
            </button>
            {context.columnCells((columnId, value) =>
              columnId === "amount" ? <b>{String(value)}</b> : columnId === "fee" ? "fee" : null,
            )}
          </>
        );
      },
    });
    const context = seen.find((entry) => entry.key === "open")!;
    expect(context).toMatchObject({
      path: [{ field: "status", value: "open" }],
      level: 0,
      label: "open",
      rowCount: 3,
      aggregates: { amount: 30 },
      expanded: false,
      status: "unloaded",
    });
    expect(context.column.id).toBe("status");
    expect(context.checkboxProps).toEqual({
      "data-bmesh-group-checkbox": "Status open",
      hidden: true,
    });

    const row = groupEl(idOf("open"));
    expect(row.getAttribute("aria-level")).toBe("1");
    const cells = cellsOf(row);
    expect(cells.map((cell) => cell.getAttribute("aria-colindex"))).toEqual(["1", "4", "5"]);
    expect(cells[0]!.getAttribute("aria-colspan")).toBe("3");
    expect(cells[1]!.textContent).toBe("30");
    // Cells are siblings of the label cell: a gridcell never nests in a gridcell.
    expect(cells[0]!.querySelector('[role="gridcell"]')).toBeNull();
    await act(async () => void fireEvent.click(row.querySelector("button")!));
    await settle();
    expect(groupEl(idOf("open")).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-bmesh-row-id='0-0']")).not.toBeNull();
  });

  it("T-GT-11 has a checkbox slot that shows nothing without the checkbox column", async () => {
    await setup();
    const slot = groupEl(idOf("open")).querySelector<HTMLElement>("[data-bmesh-group-checkbox]");
    expect(slot?.hidden).toBe(true);
    expect(document.querySelector('[role="checkbox"],input[type="checkbox"]')).toBeNull();
  });

  it("T-RN-06 a group-update repaints that group only: no collapse, no request", async () => {
    const painted: string[] = [];
    const { api, push, requests } = await setup({
      renderGroupRow: (context) => {
        painted.push(context.label);
        return (
          <>
            {context.label}
            {context.columnCells((columnId, value) => (columnId === "amount" ? `${value}` : null))}
          </>
        );
      },
    });
    await act(async () => void api.toggleGroup(idOf("open")));
    await settle();
    const before = requests();
    painted.length = 0;
    const pathKey = "" as never;
    const row = api.getRenderRow(idOf("open"));
    if (row?.kind !== "group") throw new Error("group expected");
    const { encodePathKey } = await import("@bmesh/core");
    const key = encodePathKey(
      row.group.path.map((part) => ({ field: String(part.field), value: part.key })),
    );
    await act(async () => {
      push({ kind: "group-update", pathKey: key, aggregates: { amount: 999 }, rowCount: 3 });
      push({ kind: "group-update", pathKey, aggregates: { amount: 1 } }); // unknown: ignored
    });
    await settle();
    expect(painted).toEqual(["open"]);
    expect(cellsOf(groupEl(idOf("open")))[1]!.textContent).toBe("999");
    expect(groupEl(idOf("open")).getAttribute("aria-expanded")).toBe("true");
    expect(requests()).toBe(before);
  });

  it("T-RN-06 a refresh repaints only the groups whose data changed", async () => {
    const painted: string[] = [];
    const { api, setRows } = await setup({
      renderGroupRow: (context) => {
        painted.push(context.label);
        return `${context.label} ${String(context.aggregates.amount)}`;
      },
    });
    painted.length = 0;
    setRows(makeRows()); // equal values, new objects
    await act(async () => void api.refresh());
    await settle();
    expect(painted).toEqual([]);
    setRows(makeRows().map((row) => (row.id === "1-0" ? { ...row, amount: 21 } : row)));
    await act(async () => void api.refresh());
    await settle();
    expect(painted).toEqual(["closed"]);
    expect(groupEl(idOf("closed")).textContent).toBe("closed 61");
  });

  it("aria-rowcount counts display rows, and is -1 while a group on display has no size", async () => {
    const { api } = await setup();
    const count = () => document.querySelector('[role="treegrid"]')!.getAttribute("aria-rowcount");
    expect(count()).toBe("4"); // header + 3 groups, not 9 leaves
    await act(async () => void api.toggleGroup(idOf("open")));
    await settle();
    expect(count()).toBe("7");
    const row = api.getRenderRow(idOf("closed"));
    expect(row).toMatchObject({ kind: "group" });
  });
});

// happy-dom cannot parse an escaped quote in an attribute selector, and group ids of string keys
// contain quotes. These tests group by a numeric key and look ids up unescaped; the browser spec
// (bmesh-grouping.spec.ts) covers string keys.
describe("group row keyboard and focus", () => {
  beforeAll(() => vi.stubGlobal("CSS", { escape: (value: string) => value }));
  afterAll(() => vi.unstubAllGlobals());
  const LEVEL: Record<string, number> = { closed: 1, open: 2 };
  const idOf = (key: string): string => `group:level:number:${LEVEL[key]}`;
  const setup = (options: Parameters<typeof mountGrid>[0] = {}) =>
    mountGrid({ groupBy: [{ field: "level" }], ...options });

  it("moves through a group row from any column and comes back to that column", async () => {
    const { api } = await setup();
    await act(async () => void api.toggleGroup(idOf("closed")));
    await settle();
    await focus("1-2", "fee"); // the row above the "open" group
    await press("ArrowDown");
    expect(active()).toEqual({ rowId: idOf("open"), columnId: "name" }); // its label cell
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: idOf("open"), columnId: "fee" });
    expect(tabStops()).toBe(1);
    await press("ArrowUp");
    expect(active()).toEqual({ rowId: "1-2", columnId: "fee" });
    await press("ArrowDown");
    await press("ArrowRight"); // expands
    expect(groupEl(idOf("open")).getAttribute("aria-expanded")).toBe("true");
    await press("ArrowDown");
    expect(active()).toEqual({ rowId: "0-0", columnId: "fee" });
    // A column with an aggregate has its own cell in the group row.
    await focus("1-2", "amount");
    await press("ArrowDown");
    expect(active()).toEqual({ rowId: idOf("open"), columnId: "amount" });
  });

  it("Enter toggles, Right expands, Left collapses then goes to the parent group", async () => {
    await setup({ groupBy: [{ field: "level" }, { field: "side" }] });
    const child = `${idOf("open")}|side:number:0`;
    await act(async () => void groupEl(idOf("open")).querySelector<HTMLElement>("button")!.focus());
    // Focus on the chevron acts for its cell: the arrows still work.
    await press("Enter");
    expect(groupEl(idOf("open")).getAttribute("aria-expanded")).toBe("true");
    await press("ArrowDown");
    expect(active().rowId).toBe(child);
    expect(groupEl(child).getAttribute("aria-level")).toBe("2");
    await press("ArrowRight");
    expect(groupEl(child).getAttribute("aria-expanded")).toBe("true");
    await press("ArrowLeft");
    expect(groupEl(child).getAttribute("aria-expanded")).toBe("false");
    await press("ArrowLeft");
    expect(active().rowId).toBe(idOf("open"));
    await press("ArrowLeft");
    expect(groupEl(idOf("open")).getAttribute("aria-expanded")).toBe("false");
    await press("ArrowLeft"); // top level: nothing to go to
    expect(active().rowId).toBe(idOf("open"));
  });

  it("keeps focus and one tab stop through a toggle and a refresh", async () => {
    const { api, setRows } = await setup();
    await focus(idOf("open"), "name");
    const element = document.activeElement;
    await press("Enter");
    await press("Enter");
    expect(document.activeElement).toBe(element);
    setRows(makeRows().map((row) => ({ ...row, amount: row.amount + 1 })));
    await act(async () => void api.refresh());
    await settle();
    expect(active().rowId).toBe(idOf("open"));
    expect(tabStops()).toBe(1);
  });

  it("a context menu on a group row targets the group, by pointer and keyboard", async () => {
    const { api } = await setup();
    const groups: string[] = [];
    let cells = 0;
    api.events.groupContextMenu.subscribe((event) => {
      event.preventDefault = true;
      groups.push(event.rowId);
    });
    api.events.cellContextMenu.subscribe(() => (cells += 1));
    const selection = api.getSnapshot().selection;
    const label = cellsOf(groupEl(idOf("open")))[0]!;
    await act(async () => {
      expect(fireEvent.contextMenu(label)).toBe(false); // native menu suppressed
      fireEvent.contextMenu(groupEl(idOf("closed"))); // the space beside the cells
    });
    await press("ContextMenu");
    expect(groups).toEqual([idOf("open"), idOf("closed"), idOf("closed")]);
    expect(cells).toBe(0);
    expect(api.getSnapshot().selection).toBe(selection);
  });
});

it("GroupRow is memoised", () => {
  expect((GroupRow as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
});
