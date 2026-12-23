// @vitest-environment happy-dom
import {
  createGrid,
  InMemoryAdapter,
  querySurface,
  scopedSelection,
  Sel,
  type BulkAction,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { BMesh, BMeshToolbar, useToolbarModel } from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize, type ViewportStub } from "../../react/src/hooks/test-viewport";
import { BMeshBulkToolbar } from "./bulk-toolbar";
import { BMeshToolbarClearFilters, BMeshToolbarColumnFilter } from "./toolbar-parts";

interface Row {
  id: string;
  name: string;
  status: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  {
    id: "state",
    field: "status",
    type: "enum",
    values: ["open", "done", "late"],
    header: "Status",
  },
];
const statuses = [
  { value: "open", label: "Open" },
  { value: "done", label: "Done" },
  { value: "late", label: "Late" },
];
const settle = (ms = 60) => act(() => new Promise((done) => setTimeout(done, ms)));

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(320, 900);
});
let grid: { destroy(): void } | undefined;
afterEach(() => {
  cleanup();
  grid?.destroy();
  viewport.restore();
});

const Filters = ({ api }: { api: GridApi<Row> }) => {
  const model = useToolbarModel(api);
  return (
    <>
      <BMeshToolbarColumnFilter api={api} columnId="state" values={statuses} />
      <BMeshToolbarClearFilters api={api} model={model} />
    </>
  );
};

const setup = async (
  action: Partial<BulkAction<Row>> = {},
  { outside = false, count = 6 } = {},
) => {
  const getRowId = (row: Row) => row.id;
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: count }, (_, i) => ({
      id: `r${i}`,
      name: `Name ${i}`,
      status: i % 2 ? "done" : "open",
    })),
    columns,
    getRowId,
  });
  const getRows = vi.spyOn(adapter, "getRows");
  const api = createGrid<Row>({
    adapter,
    getRowId,
    querySurface: querySurface(),
    selection: scopedSelection(),
  });
  grid = api;
  api.start();
  const close: BulkAction<Row> = {
    id: "close",
    label: "Close items",
    scope: "bulk",
    onClick: () => void api.clearSelection(),
    ...action,
  };
  const toolbar = (
    <BMeshToolbar
      api={api}
      bulkActions={[close]}
      renderStart={() => <Filters api={api} />}
      renderEnd={(context) => <BMeshBulkToolbar context={context} />}
    />
  );
  render(
    <>
      {outside ? toolbar : null}
      <BMesh api={api} aria-label="Items" toolbar={outside ? undefined : toolbar} />
    </>,
  );
  await settle();
  const select = async () => {
    act(() => void api.setSelection(Sel.fromIds(["r1", "r2"])));
    await settle();
  };
  return { api, getRows, select };
};
const button = (name: string) => screen.getByRole("button", { name });
const press = async (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
  await settle();
};
const focused = () => {
  const cell = document.activeElement?.closest("[data-bmesh-column-id]");
  return [
    cell?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    cell?.getAttribute("data-bmesh-column-id"),
  ];
};

describe("T-CP-39 the bulk bar goes away with the focus in it", () => {
  for (const outside of [false, true]) {
    it(`gives it to the active cell, after Clear and after an action (outside Root: ${outside})`, async () => {
      const { api, select } = await setup({}, { outside });
      act(() => void api.focusCell("r2", "state"));
      await settle();
      for (const name of ["Clear", "Close items"]) {
        await select();
        await press(name);
        expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
        expect(focused()).toEqual(["r2", "state"]);
      }
    });
  }

  it("also after an action that takes its time: meanwhile the button keeps it", async () => {
    let done = (): void => {};
    const { api, select } = await setup({
      onClick: async () => {
        await new Promise<void>((resolve) => (done = resolve));
        api.clearSelection();
      },
    });
    await select();
    await press("Close items");
    expect(document.activeElement).toBe(button("Close items"));
    done();
    await settle();
    expect(focused()).toEqual([undefined, "name"]); // nothing was active: the first header cell
  });

  it("leaves the focus where the user has it", async () => {
    const { api, select } = await setup();
    await select();
    const chip = button("Status");
    chip.focus();
    act(() => void api.clearSelection());
    await settle();
    expect(document.activeElement).toBe(chip);
  });
});

describe("T-CP-40 a bulk action that is disabled says why", () => {
  it("can be focused, has the reason as its description, and does not run", async () => {
    const onClick = vi.fn();
    const reason = "Only approved items can be closed";
    const { select } = await setup({ onClick, disabled: () => ({ disabled: true, reason }) });
    await select();
    const close = button("Close items");
    expect(close.getAttribute("aria-disabled")).toBe("true");
    expect(close.hasAttribute("disabled")).toBe(false);
    expect(document.getElementById(close.getAttribute("aria-describedby")!)?.textContent).toBe(
      reason,
    );
    expect(close.title).toBe(reason);
    await press("Close items");
    expect(onClick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(close);
  });

  it("keeps the boolean, and says nothing while the action is enabled", async () => {
    const { select } = await setup({ disabled: () => true });
    await select();
    expect(button("Close items").hasAttribute("disabled")).toBe(true);
    cleanup();
    const enabled = await setup({ disabled: () => ({ disabled: false, reason: "Never shown" }) });
    await enabled.select();
    const close = button("Close items");
    expect(
      ["disabled", "aria-disabled", "aria-describedby", "title"].filter((name) =>
        close.hasAttribute(name),
      ),
    ).toEqual([]);
  });
});

describe("T-CP-41 the chip of one column, and Clear filters on its own", () => {
  it("writes the column filter, with one request for a tick, and shows what is chosen", async () => {
    const { api, getRows } = await setup();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    fireEvent.click(button("Status"));
    const dialog = await screen.findByRole("dialog", { name: "Status" });
    await settle();
    expect(getRows).toHaveBeenCalledTimes(1);
    const tick = async (name: string) => {
      fireEvent.click(within(dialog).getByRole("checkbox", { name }));
      await settle();
    };
    await tick("Late");
    await tick("Open");
    expect(getRows).toHaveBeenCalledTimes(3);
    // In the order of the list, whatever was ticked first.
    expect(api.getState().columnFilters).toEqual({ state: { op: "in", values: ["open", "late"] } });
    expect(screen.getByText("Status: 2")).toBeTruthy();
    await tick("Late");
    expect(screen.getByText("Status: Open")).toBeTruthy();
    await tick("Open");
    expect(api.getState().columnFilters ?? {}).toEqual({});
  });

  it("knows a filter that came from elsewhere, and keeps a value that its list lacks", async () => {
    const { api } = await setup();
    act(() => void api.setColumnFilter("state", { op: "in", values: ["gone"] }));
    await settle();
    fireEvent.click(button("Status: gone"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Done" }));
    expect(api.getState().columnFilters?.["state"]).toEqual({ op: "in", values: ["done", "gone"] });
  });

  it("clears the filters and the search, and the grid gets the focus", async () => {
    const { api } = await setup();
    act(() => {
      api.focusCell("r0", "name");
      api.setColumnFilter("state", { op: "eq", value: "open" });
      api.setSearch("name");
    });
    await settle();
    expect(button("Status: Open")).toBeTruthy();
    await press("Clear filters");
    await settle();
    expect(api.getState().columnFilters ?? {}).toEqual({});
    expect(api.getSearch()).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(focused()).toEqual(["r0", "name"]);
  });
});
