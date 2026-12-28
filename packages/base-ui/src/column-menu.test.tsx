import { createGrid, InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BMesh, listColumns, type ColumnHeaderSlotContext } from "@bmesh/react";
import { BMeshColumnInsert } from "./column-insert";
import { BMeshColumnMenu } from "./column-menu";
import { internalOf } from "./internal-api";

interface Row {
  id: string;
  amount: number;
  status: string;
}

afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
});

const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "ID", system: true },
  { id: "amount", field: "amount", type: "number", header: "Amount" },
  { id: "status", field: "status", type: "string", header: "Status", lockVisible: true },
];
const grids: GridApi<Row>[] = [];

const makeApi = (schema = columns): GridApi<Row> => {
  const getRowId = (row: Row) => row.id;
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "r1", amount: 1, status: "open" }],
    columns: schema,
    getRowId,
  });
  const api = createGrid<Row>({ adapter, getRowId });
  grids.push(api);
  return api;
};
const columnOf = (api: GridApi<Row>, id: string) =>
  api.getNormalizedColumns().find((column) => column.id === id)!;

const makeContext = (
  overrides: Partial<ColumnHeaderSlotContext<Row>> = {},
): ColumnHeaderSlotContext<Row> => {
  const api = overrides.api ?? makeApi();
  const actions = {
    cycleSort: vi.fn(),
    setSort: vi.fn(),
    clearSort: vi.fn(),
    clearAllSorts: vi.fn(),
    groupBy: vi.fn(),
    ungroup: vi.fn(),
    pinStart: vi.fn(),
    pinEnd: vi.fn(),
    unpin: vi.fn(),
    hide: vi.fn(),
    setWidth: vi.fn(),
    autosize: vi.fn(),
  };
  return {
    api,
    snapshot: api.getSnapshot(),
    column: columnOf(api, "amount"),
    label: "Amount",
    sortDirection: "asc",
    sortIndex: 1,
    canSort: true,
    canGroup: true,
    grouped: false,
    width: 120,
    canHide: true,
    messages: (_key, fallback) => fallback,
    actions,
    ...overrides,
  };
};

describe("BMeshColumnMenu", () => {
  it("renders default BaseUI menu actions with fallback labels", () => {
    render(<BMeshColumnMenu context={makeContext()} defaultOpen />);

    expect(screen.getByRole("button", { name: "Column menu: Amount" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sort ascending" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sort descending" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clear column sort" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clear all sorts" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin start" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin end" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Unpin" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Autosize column" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Hide column" })).toBeTruthy();
    expect(screen.queryByLabelText("Sort priority 2")).toBeNull();
  });

  it("omits column sort actions when the column is not sortable", () => {
    render(
      <BMeshColumnMenu
        context={makeContext({
          canSort: false,
          sortDirection: undefined,
          sortIndex: undefined,
        } as Partial<ColumnHeaderSlotContext<Row>>)}
        defaultOpen
      />,
    );

    expect(screen.queryByRole("menuitem", { name: "Sort ascending" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Sort descending" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Clear column sort" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Clear all sorts" })).toBeTruthy();
  });

  it("reads labels through the messages reader", () => {
    const context = makeContext({
      messages: (key, fallback) => (key === "bmesh.columnMenu.hide" ? "Remove" : fallback),
    });

    render(<BMeshColumnMenu context={context} defaultOpen />);

    expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
  });

  it("shows group-by when grouping is supported and the column is field-backed", () => {
    render(
      <BMeshColumnMenu context={makeContext({ canGroup: true, grouped: false })} defaultOpen />,
    );

    expect(screen.getByRole("menuitem", { name: "Group by Amount" })).toBeTruthy();
  });

  it("shows ungroup when the column is already grouped", () => {
    const context = makeContext({ canGroup: true, grouped: true });

    render(<BMeshColumnMenu context={context} defaultOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Ungroup Amount" }));

    expect(screen.queryByRole("menuitem", { name: "Group by Amount" })).toBeNull();
    expect(context.actions.ungroup).toHaveBeenCalled();
  });

  it("hides group-by when grouping is unsupported", () => {
    render(
      <BMeshColumnMenu context={makeContext({ canGroup: false, grouped: false })} defaultOpen />,
    );

    expect(screen.queryByRole("menuitem", { name: /Group by/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Ungroup/i })).toBeNull();
  });

  it("disables hide when it would hide the last visible column", () => {
    render(<BMeshColumnMenu context={makeContext({ canHide: false })} defaultOpen />);

    expect(
      screen.getByRole("menuitem", { name: "Hide column" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("hides the column and moves the focused cell to its neighbour", async () => {
    const context = makeContext();
    const { api } = context;
    api.start();
    await waitFor(() => expect(api.getLoadedRowIds()).toEqual(["r1"]));
    api.focusCell("r1", "amount", true);

    render(<BMeshColumnMenu context={context} defaultOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide column" }));

    expect(api.getState().columns.hidden).toEqual(["amount"]);
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "r1", columnId: "status" });
  });

  it("T-CP-13 one click on Wider is one step of 20 px, and the menu stays open", () => {
    const context = makeContext();
    const setColumnWidth = vi.spyOn(context.api, "setColumnWidth");
    render(<BMeshColumnMenu context={context} defaultOpen />);
    const wider = screen.getByRole("menuitem", { name: "Wider" });
    fireEvent.pointerDown(wider);
    fireEvent.mouseDown(wider);
    fireEvent.pointerUp(wider);
    fireEvent.mouseUp(wider);
    fireEvent.click(wider);
    expect(setColumnWidth.mock.calls).toEqual([["amount", 140]]);
    expect(screen.getByRole("menuitem", { name: "Narrower" })).toBeTruthy();
  });

  it("T-CP-13 Narrower is disabled at the limit", () => {
    render(<BMeshColumnMenu context={makeContext()} width={{ min: 120 }} defaultOpen />);
    expect(screen.getByRole("menuitem", { name: "Narrower" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Wider" }).getAttribute("aria-disabled")).not.toBe(
      "true",
    );
  });

  it("T-CP-14 moves, and is disabled at the ends", () => {
    const context = makeContext();
    render(<BMeshColumnMenu context={context} defaultOpen />);
    expect(screen.getByRole("menuitem", { name: "Move left" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Move right" }));
    expect(context.api.getState().columns.order).toEqual(["id", "status", "amount"]);
  });

  it("T-QS-11 says that a lockVisible column is always shown", () => {
    const api = makeApi();
    const context = makeContext({ api, column: columnOf(api, "status"), label: "Status" });
    render(<BMeshColumnMenu context={context} defaultOpen />);
    expect(
      screen
        .getByRole("menuitem", { name: "Hide column (always shown)" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("T-CR-03, E-160 says that a column shows while items are created", () => {
    const api = makeApi();
    internalOf(api)._setDrafts({ count: 1, forcedVisibleColumns: ["status"] });
    const context = makeContext({ api, column: columnOf(api, "status"), label: "Status" });
    render(<BMeshColumnMenu context={context} defaultOpen />);
    expect(
      screen
        .getByRole("menuitem", { name: "Hide column (shown while you create items)" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("T-CP-28 a move is counted among the visible columns", async () => {
    const api = makeApi([
      { id: "note", field: "id", type: "string", header: "Note" },
      ...columns.filter(({ id }) => id !== "id"),
    ]);
    api.setColumnVisibility("note", false);
    render(
      <BMesh
        api={api}
        aria-label="Items"
        renderColumnHeaderControls={(slot) =>
          slot.column.id === "amount" ? <BMeshColumnMenu context={slot} defaultOpen /> : null
        }
      />,
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move right" }));
    // The chooser would say "position 3 of 3": it lists the hidden note too.
    expect(document.querySelector('.bmesh-root > [role="status"]')?.textContent).toBe(
      "Amount moved to position 2 of 2 visible columns",
    );
    expect(listColumns(api).map(({ id }) => id)).toEqual(["note", "status", "amount"]);
  });

  it("T-CP-29 says why a column cannot be unpinned", () => {
    const api = makeApi([{ id: "amount", field: "amount", type: "number", pinned: "start" }]);
    const context = makeContext({ api, column: columnOf(api, "amount") });
    render(<BMeshColumnMenu context={context} defaultOpen />);
    expect(
      screen.getByRole("menuitem", { name: "Unpin (always pinned)" }).getAttribute("aria-disabled"),
    ).toBe("true");
    cleanup();
    render(<BMeshColumnMenu context={makeContext()} defaultOpen />);
    expect(screen.getByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  });

  it("T-VS-08 a system column has no menu and no +", () => {
    const api = makeApi();
    const context = makeContext({ api, column: columnOf(api, "id"), label: "ID" });
    render(
      <>
        <BMeshColumnMenu context={context} />
        <BMeshColumnInsert context={context} />
      </>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("BMeshColumnInsert", () => {
  it("T-QS-11 lists the hidden columns, or says that all are shown", async () => {
    const api = makeApi();
    const context = makeContext({ api, column: columnOf(api, "status"), label: "Status" });
    render(<BMeshColumnInsert context={context} />);
    const button = screen.getByRole("button", { name: "Add a column after Status" });
    fireEvent.click(button);
    expect(await screen.findByRole("menuitem", { name: "All columns are shown." })).toBeTruthy();
    fireEvent.click(button);
    api.setColumnVisibility("amount", false);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Amount" }));
    expect(api.getState().columns).toMatchObject({
      order: ["id", "status", "amount"],
      hidden: [],
    });
  });
});

it("T-QS-23 the button of a filtered column says so (R-PRO-36)", async () => {
  const api = makeApi();
  render(<BMeshColumnMenu context={makeContext({ api, column: columnOf(api, "status") })} />);
  const name = (): string | null => screen.getByRole("button").getAttribute("aria-label");
  const before = name();
  expect(before).not.toContain("filtered");
  act(() => void api.setColumnFilter("status", { op: "contains", value: "open" }));
  await waitFor(() => expect(name()).toBe(`${before}, filtered`));
  act(() => void api.setColumnFilter("status", null));
  await waitFor(() => expect(name()).toBe(before));
});
