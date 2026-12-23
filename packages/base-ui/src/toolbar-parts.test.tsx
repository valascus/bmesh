// First: it counts the renders of react-dom.
import { readTally, resetTally } from "../../react/src/__perf__/test-profiler";
import {
  createGrid,
  InMemoryAdapter,
  querySurface,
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
      <BMeshToolbarCustomise api={api} model={model} />
      <BMeshColumnChooser api={api} />
    </div>
  );
};

const setup = async () => {
  const getRowId = (row: Row) => row.id;
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "1", name: "A", status: "open" }],
    columns,
    getRowId,
  });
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
  it("T-CP-15 T-RN-08 a popover mounts when it opens, and the grid renders nothing", async () => {
    await setup();
    expect(document.querySelector("[data-bmesh-toolbar-popover]")).toBeNull();
    // The grid draws its columns off screen a moment after it is mounted.
    await waitFor(() => expect(document.querySelector("[data-bmesh-settling]")).toBeNull());
    await settle();
    resetTally();
    for (const name of ["No filters", "Group", "Customise", "Columns"]) {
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
    fireEvent.click(screen.getByRole("checkbox", { name: "Banded rows" }));
    await settle();
    expect(api.getSnapshot().viewport.rowHeight).toBe(40);
    expect(document.querySelector(".bmesh-root")?.getAttribute("data-look-banded")).toBe("true");
  });
});
