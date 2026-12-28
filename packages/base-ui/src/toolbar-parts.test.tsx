// First: it counts the renders of react-dom.
import { readTally, resetTally } from "../../react/src/__perf__/test-profiler";
import {
  createGrid,
  InMemoryAdapter,
  Operator,
  querySurface,
  type AdapterCapabilities,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { BMesh, useToolbarModel } from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BMeshColumnChooser } from "./column-chooser";
import {
  BMeshToolbarCustomise,
  BMeshToolbarFilters,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
  BMeshToolbarSort,
} from "./toolbar-parts";

interface Row {
  id: string;
  name: string;
  status: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  { id: "status", field: "status", type: "string", header: "Status" },
];
const grids: { destroy(): void }[] = [];
const settle = () => act(() => new Promise((done) => setTimeout(done, 40)));

const Toolbar = ({ api }: { api: GridApi<Row> }) => {
  const model = useToolbarModel(api);
  return (
    <div>
      <BMeshToolbarSearch api={api} model={model} />
      <BMeshToolbarFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <BMeshToolbarSort api={api} model={model} />
      <BMeshToolbarCustomise api={api} model={model} />
      <BMeshColumnChooser api={api} />
    </div>
  );
};

const setup = async (capabilities: Partial<AdapterCapabilities> = {}, searches = true) => {
  const getRowId = (row: Row) => row.id;
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "1", name: "A", status: "open" }],
    columns,
    getRowId,
    capabilities,
  });
  if (!searches) delete adapter.capabilities.search;
  const api = createGrid<Row>({ adapter, getRowId, querySurface: querySurface() });
  grids.push(api);
  api.start();
  render(
    <>
      <Toolbar api={api} />
      <BMesh api={api} aria-label="Items" />
    </>,
  );
  await settle();
  return api;
};

afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
});

const button = (name: string) => screen.getByRole("button", { name });
const GRID_PARTS =
  /^(BMesh|Root|Grid|Header|HeaderCell|Body|Cell|PinnedColumnPane|BodyRows|VirtualRow|Viewport)$/;

describe("toolbar parts", () => {
  it("INV-23 shows no search box where the adapter cannot search", async () => {
    await setup();
    expect(screen.queryByRole("searchbox")).not.toBeNull();
    cleanup();
    await setup({ filtering: { enabled: true, operators: ["eq"] } }, false);
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("T-CP-15 T-RN-08 a popover mounts when it opens, and the grid renders nothing", async () => {
    await setup();
    expect(document.querySelector("[data-bmesh-toolbar-popover]")).toBeNull();
    // The grid draws its columns off screen a moment after it is mounted.
    await waitFor(() => expect(document.querySelector("[data-bmesh-settling]")).toBeNull());
    await settle();
    resetTally();
    for (const name of ["No filters", "Group", "Sort", "Customise", "Columns"]) {
      fireEvent.click(button(name));
      const dialog = await screen.findByRole("dialog", { name });
      await settle();
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await settle();
    }
    const { commits, renders } = readTally();
    expect(commits).toBeGreaterThan(0);
    expect(Object.keys(renders).filter((name) => GRID_PARTS.test(name))).toEqual([]);
  });

  it("T-CP-15 filters, groups, search and look act on the grid", async () => {
    const api = await setup();
    act(() => void api.setColumnFilter("status", { op: "eq", value: "open" }));
    await settle();
    expect(button("Clear filters")).toBeTruthy();
    fireEvent.click(button("1 filter"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove filter: Status Equals open" }),
    );
    await settle();
    expect(api.getSnapshot().columnFilters ?? {}).toEqual({});
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), {
      target: { value: "a " },
    });
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search" }), { key: "Enter" });
    expect(api.getSearch()?.text).toBe("a");
    fireEvent.click(button("Clear filters"));
    expect(api.getSearch()).toBeUndefined();
    await settle();

    fireEvent.click(button("Group"));
    fireEvent.click(await screen.findByRole("button", { name: "Group by Status" }));
    expect(api.getState().groupBy).toEqual([{ field: "status" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Stop grouping by Status" }));
    expect(api.getState().groupBy ?? []).toEqual([]);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await settle();

    fireEvent.click(button("Customise"));
    fireEvent.click(await screen.findByRole("radio", { name: "Comfortable" }));
    // T-CP-38: checked from the start, as the rows are striped, so the first click changes something.
    const banded = screen.getByRole<HTMLInputElement>("checkbox", { name: "Banded rows" });
    expect(banded.checked).toBe(true);
    fireEvent.click(banded);
    await settle();
    expect(api.getSnapshot().viewport.rowHeight).toBe(40);
    expect(document.querySelector(".bmesh-root")?.getAttribute("data-look-banded")).toBe("false");
  });

  it("T-CP-20 the sort is shown, turned round and taken away, also of a hidden column", async () => {
    const api = await setup();
    act(() => {
      api.setSort([{ field: "status", direction: "desc" }]);
      api.setColumnVisibility("status", false);
    });
    await settle();
    fireEvent.click(button("Sort: Status"));
    const dialog = within(await screen.findByRole("dialog", { name: "Sort" }));
    expect(dialog.getByRole("listitem").textContent).toContain("Status, descending");
    fireEvent.click(dialog.getByRole("button", { name: "Sort Status ascending" }));
    await settle();
    expect(api.getState().sort).toEqual([{ field: "status", direction: "asc" }]);
    fireEvent.click(dialog.getByRole("button", { name: "Stop sorting by Status" }));
    await settle();
    expect(api.getState().sort).toBeUndefined();
    expect(dialog.getByText("The rows are not sorted.")).toBeTruthy();
  });

  it("T-CP-21 the dialog lists a filter of the app that the button counts, and takes it away", async () => {
    const api = await setup();
    act(
      () =>
        void api.setFilterSlot("quick:open", {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "open" },
        }),
    );
    await settle();
    fireEvent.click(button("1 filter"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(dialog.getByRole("button", { name: "Remove filter: open" }));
    await settle();
    expect(api.getFilterSlots()).toEqual({});
  });

  it("T-CP-22 a control that goes away hands the focus to the next one, else to the one before", async () => {
    const api = await setup();
    act(() => {
      api.setColumnFilter("name", { op: "eq", value: "A" });
      api.setColumnFilter("status", { op: "eq", value: "open" });
    });
    await settle();
    fireEvent.click(button("2 filters"));
    const dialog = await screen.findByRole("dialog");
    await settle(); // the dialog takes the focus when it has opened
    const press = async (name: string) => {
      const target = within(dialog).getByRole("button", { name });
      target.focus();
      fireEvent.click(target);
      await settle();
      return (
        document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent
      );
    };
    expect(await press("Remove filter: Name Equals A")).toBe("Remove filter: Status Equals open");
    expect(await press("Remove filter: Status Equals open")).toBe("Close");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await settle();

    act(() => void api.setColumnFilter("name", { op: "eq", value: "A" }));
    await settle();
    button("Clear filters").focus();
    fireEvent.click(button("Clear filters"));
    await settle();
    expect(document.activeElement).toBe(button("No filters"));
  });

  it("T-CP-22 leaves the focus alone when the user has gone elsewhere", async () => {
    const api = await setup();
    act(() => void api.setColumnFilter("name", { op: "eq", value: "A" }));
    await settle();
    button("Clear filters").focus();
    screen.getByRole("searchbox", { name: "Search" }).focus();
    act(() => void api.setColumnFilter("name", null));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search" }));
  });
});
