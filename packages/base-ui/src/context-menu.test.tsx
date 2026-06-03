// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, RowAction } from "@hbfs-grid/core";
import type { OpenContextMenu } from "@hbfs-grid/react";
import { HBFSGridContextMenu } from "./context-menu";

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

describe("HBFSGridContextMenu", () => {
  it("renders one menu item per resolved row action and runs it on click", () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [{ id: "open", label: "Open", scope: "row", onClick }];
    const close = vi.fn();
    render(
      <HBFSGridContextMenu api={api} menu={menu} close={close} resolveRowActions={() => actions} />,
    );
    screen.getByRole("menuitem", { name: "Open" }).click();
    expect(onClick).toHaveBeenCalled();
  });

  it("gates a requiresConfirm action on requestConfirm before running it", async () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick },
    ];
    const requestConfirm = vi.fn(() => Promise.resolve(true));
    render(
      <HBFSGridContextMenu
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

  it("does not run a requiresConfirm action when the confirm resolves false", async () => {
    const onClick = vi.fn();
    const actions: RowAction<Row>[] = [
      { id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick },
    ];
    render(
      <HBFSGridContextMenu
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
