import {
  createGrid,
  InMemoryAdapter,
  viewState,
  type ColumnDef,
  type GridState,
} from "@bmesh/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BMeshColumnChooser } from "./column-chooser";
import { internalOf } from "./internal-api";

interface Row {
  id: string;
  name: string;
  amount: number;
  note: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "ID", system: true },
  { id: "name", field: "name", type: "string", header: "Name", lockVisible: true, pinned: "start" },
  { id: "amount", field: "amount", type: "number", header: "Amount" },
  { id: "note", field: "note", type: "string", header: "Note" },
];
const grids: { destroy(): void }[] = [];
const makeGrid = (hidden: string[] = []) => {
  const getRowId = (row: Row) => row.id;
  const grid = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({ rows: [], columns, getRowId }),
    getRowId,
    viewState: viewState(),
    ...(hidden.length > 0 && {
      initialState: {
        columns: { order: columns.map(({ id }) => id), widths: {}, pinned: {}, hidden },
      } as unknown as GridState<Row>,
    }),
  });
  grids.push(grid);
  return grid;
};
const openChooser = async (api: ReturnType<typeof makeGrid>) => {
  render(<BMeshColumnChooser api={api} isLinked={(id) => id === "note"} />);
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  return screen.findByRole("dialog", { name: "Columns" });
};

afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
});

describe("BMeshColumnChooser", () => {
  it("T-QS-11 is a named dialog with a list per zone; it listens only while it is open", async () => {
    const api = makeGrid();
    const getState = vi.spyOn(api, "getState");
    render(<BMeshColumnChooser api={api} />);
    expect(getState).not.toHaveBeenCalled();
    cleanup();
    const dialog = within(await openChooser(api));
    expect(dialog.getAllByRole("list").map((list) => list.getAttribute("aria-label"))).toEqual([
      "Pinned to the start",
      "Not pinned",
    ]);
    const name = dialog.getByRole<HTMLInputElement>("checkbox", { name: "Name" });
    expect(name.disabled).toBe(true);
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(
      "(always shown)",
    );
    expect(dialog.queryByText("ID")).toBeNull();
    expect(dialog.getAllByText("(linked)")).toHaveLength(1);
  });

  it("T-CR-03, E-160 says that a column shows while items are created, also one that the view hides", async () => {
    const api = makeGrid(["note"]);
    internalOf(api)._setDrafts({ count: 1, forcedVisibleColumns: ["note"] });
    const dialog = within(await openChooser(api));
    const note = dialog.getByRole<HTMLInputElement>("checkbox", { name: "Note" });
    expect([note.checked, note.disabled]).toEqual([true, true]);
    expect(document.getElementById(note.getAttribute("aria-describedby")!)?.textContent).toBe(
      "(shown while you create items)",
    );
    act(() => internalOf(api)._setDrafts(undefined));
    expect([note.checked, note.disabled]).toEqual([false, false]);
  });

  it("T-QS-11 a grip moves with ArrowDown, keeps the focus, and says where it is", async () => {
    const api = makeGrid();
    const dialog = within(await openChooser(api));
    const grip = dialog.getByRole("button", { name: "Move Amount, position 2 of 3" });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(api.getState().columns.order).toEqual(["id", "name", "amount", "note"]);
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    expect(api.getState().columns.order).toEqual(["id", "name", "note", "amount"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Amount, position 3 of 3");
    expect(dialog.getByRole("status").textContent).toBe("Amount moved to position 3 of 3");
  });

  it("T-QS-11 shows and hides, finds, and resets", async () => {
    const api = makeGrid();
    const dialog = within(await openChooser(api));
    const reset = dialog.getByRole<HTMLButtonElement>("button", { name: "Reset columns" });
    expect(reset.getAttribute("aria-disabled")).toBe("true");
    const applied = vi.spyOn(api, "applyColumnState");
    fireEvent.click(reset);
    expect(applied).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("checkbox", { name: "Note" }));
    expect(api.getState().columns.hidden).toEqual(["note"]);
    expect(dialog.getByText("2 of 3 shown")).toBeTruthy();
    fireEvent.change(dialog.getByRole("searchbox", { name: "Find a column" }), {
      target: { value: "zzz" },
    });
    expect(dialog.getByText("No column has this name.")).toBeTruthy();
    fireEvent.click(reset);
    expect(api.getState().columns.hidden).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("T-CP-19 a lockVisible column that starts hidden can be shown, and then not hidden", async () => {
    const api = makeGrid(["name"]);
    const dialog = within(await openChooser(api));
    const name = () => dialog.getByRole<HTMLInputElement>("checkbox", { name: "Name" });
    expect([name().checked, name().disabled]).toEqual([false, false]);
    expect(dialog.queryByText("(always shown)")).toBeNull();
    name().focus();
    fireEvent.click(name());
    expect(api.getState().columns.hidden).toEqual([]);
    expect([name().checked, name().disabled]).toEqual([true, true]);
    expect(dialog.getByText("(always shown)")).toBeTruthy();
    // The checkbox is disabled now: the focus goes on.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Move Amount, position 2 of 3",
      ),
    );
  });

  it("T-CP-33 follows a view and a new adapter while it is open", async () => {
    const api = makeGrid();
    const first = api.getViewState();
    const dialog = within(await openChooser(api));
    const amount = () => dialog.getByRole<HTMLInputElement>("checkbox", { name: "Amount" });
    act(() => void api.setColumnVisibility("amount", false));
    expect(amount().checked).toBe(false);
    act(() => void api.applyViewState(first));
    expect(amount().checked).toBe(true);
    act(() => {
      api.setAdapter(
        new InMemoryAdapter<Row>({
          rows: [],
          columns: columns.filter(({ id }) => id !== "note"),
          getRowId: (row) => row.id,
        }),
      );
    });
    expect(await dialog.findByText("2 of 2 shown")).toBeTruthy();
    expect(dialog.queryByRole("checkbox", { name: "Note" })).toBeNull();
  });
});
