// @vitest-environment happy-dom
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdapter, type GridApi, type RowAction } from "@bmesh/core";
import { unlessRowLocked, useGridApi, type OpenContextMenu } from "@bmesh/react";
import { BMeshContextMenu } from "./context-menu";

interface Row {
  id: string;
}

const api = { refetch: vi.fn(), getRow: () => ({ id: "a" }) } as unknown as GridApi<Row>;
const menu: OpenContextMenu = {
  target: "row",
  rowId: "a",
  anchor: { x: 10, y: 20, width: 0, height: 0 },
};

afterEach(() => cleanup());

describe("BMeshContextMenu", () => {
  it("renders one menu item per resolved row action and runs it on click", () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [{ id: "open", label: "Open", scope: "row", onClick }];
    const close = vi.fn();
    render(
      <BMeshContextMenu api={api} menu={menu} close={close} resolveRowActions={() => actions} />,
    );
    screen.getByRole("menuitem", { name: "Open" }).click();
    expect(onClick).toHaveBeenCalled();
  });

  it("leaves out what is not for the row, and does not run what the row refuses", () => {
    const onClick = vi.fn();
    const action = { scope: "row" as const, onClick };
    const actions: RowAction<Row>[] = [
      { ...action, id: "split", label: "Split", disabled: (row) => row.id === "a" },
      { ...action, id: "merge", label: "Merge", visible: (row) => row.id !== "a" },
    ];
    const show = (resolve: () => readonly RowAction<Row>[]) =>
      render(
        <BMeshContextMenu api={api} menu={menu} close={vi.fn()} resolveRowActions={resolve} />,
      );
    show(() => actions);
    const split = screen.getByRole("menuitem", { name: "Split" });
    expect(split.getAttribute("aria-disabled")).toBe("true");
    split.click();
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.queryByRole("menuitem", { name: "Merge" })).toBeNull();
    cleanup();
    // A row without actions gets no empty menu.
    show(() => []);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("says why a locked row refuses an action, and leaves the one that reads", () => {
    const { result } = renderHook(() =>
      useGridApi<Row>({
        adapter: new InMemoryAdapter<Row>({
          rows: [],
          columns: [{ id: "id", field: "id", type: "string" }],
          getRowId: (r) => r.id,
        }),
        getRowId: (r) => r.id,
        interaction: { isRowLocked: (row) => row.id === "a" },
      }),
    );
    vi.spyOn(result.current, "getRow").mockReturnValue({ id: "a" });
    const onSplit = vi.fn();
    const onOpen = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "open", label: "Open", scope: "row", onClick: onOpen },
      unlessRowLocked<Row>(
        { id: "split", label: "Split", scope: "row", onClick: onSplit },
        "A closed item cannot be split",
      ),
    ];
    render(
      <BMeshContextMenu
        api={result.current}
        menu={menu}
        close={vi.fn()}
        resolveRowActions={() => actions}
      />,
    );
    const split = screen.getByRole("menuitem", { name: "Split" });
    expect(split.getAttribute("aria-disabled")).toBe("true");
    expect(split.title).toBe("A closed item cannot be split");
    split.click();
    expect(onSplit).not.toHaveBeenCalled();
    const open = screen.getByRole("menuitem", { name: "Open" });
    expect(open.title).toBe("");
    open.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("refuses the act when the row got locked while the menu was open", async () => {
    let isLocked = false;
    const { result } = renderHook(() =>
      useGridApi<Row>({
        adapter: new InMemoryAdapter<Row>({
          rows: [],
          columns: [{ id: "id", field: "id", type: "string" }],
          getRowId: (r) => r.id,
        }),
        getRowId: (r) => r.id,
        interaction: { isRowLocked: () => isLocked },
      }),
    );
    vi.spyOn(result.current, "getRow").mockReturnValue({ id: "a" });
    const warned = vi.fn();
    result.current.events.warning.subscribe(warned);
    const onSplit = vi.fn();
    const split = unlessRowLocked<Row>(
      { id: "split", label: "Split", scope: "row", onClick: onSplit },
      "A closed item cannot be split",
    );
    render(
      <BMeshContextMenu
        api={result.current}
        menu={menu}
        close={vi.fn()}
        resolveRowActions={() => [split]}
      />,
    );
    isLocked = true;
    screen.getByRole("menuitem", { name: "Split" }).click();
    await vi.waitFor(() => expect(warned).toHaveBeenCalledTimes(1));
    expect(warned).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "row-locked", message: "A closed item cannot be split" }),
    );
    expect(onSplit).not.toHaveBeenCalled();
  });

  it("opens in the container of the grid's popups, where its theme is", () => {
    const container = document.body.appendChild(document.createElement("div"));
    const adapter = new InMemoryAdapter<Row>({
      rows: [],
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId: (r) => r.id,
    });
    const { result } = renderHook(() =>
      useGridApi<Row>({ adapter, getRowId: (r) => r.id, portalContainer: container }),
    );
    vi.spyOn(result.current, "getRow").mockReturnValue({ id: "a" });
    render(
      <BMeshContextMenu
        api={result.current}
        menu={menu}
        close={vi.fn()}
        resolveRowActions={() => [{ id: "a", label: "A", scope: "row", onClick: vi.fn() }]}
      />,
    );
    expect(container.contains(screen.getByRole("menu"))).toBe(true);
    container.remove();
  });

  it("gates a requiresConfirm action on requestConfirm before running it", async () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick },
    ];
    const requestConfirm = vi.fn(() => Promise.resolve(true));
    render(
      <BMeshContextMenu
        api={api}
        menu={menu}
        close={vi.fn()}
        resolveRowActions={() => actions}
        requestConfirm={requestConfirm}
      />,
    );
    screen.getByRole("menuitem", { name: "Delete" }).click();
    expect(requestConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: "delete", label: "Delete", rowId: "a" }),
    );
    expect(onClick).not.toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not run a requiresConfirm action without requestConfirm, or with one that throws", async () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick },
    ];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const press = async (requestConfirm?: () => Promise<boolean>): Promise<void> => {
      render(
        <BMeshContextMenu
          api={api}
          menu={menu}
          close={vi.fn()}
          resolveRowActions={() => actions}
          {...(requestConfirm ? { requestConfirm } : {})}
        />,
      );
      screen.getByRole("menuitem", { name: "Delete" }).click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      cleanup();
    };
    await press();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("<BMeshContextMenu>"));
    await press(() => {
      throw new Error("no dialog");
    });
    expect(onClick).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("does not run a requiresConfirm action when the confirm resolves false", async () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick },
    ];
    render(
      <BMeshContextMenu
        api={api}
        menu={menu}
        close={vi.fn()}
        resolveRowActions={() => actions}
        requestConfirm={() => Promise.resolve(false)}
      />,
    );
    screen.getByRole("menuitem", { name: "Delete" }).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(onClick).not.toHaveBeenCalled();
  });
});
