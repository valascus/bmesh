import { createGrid, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { BMesh, type ColumnHeaderSlotContext } from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { BMeshColumnHeaderControls } from "./column-header-controls";
import { EVENTS } from "./late-trigger";
import { BMeshToolbarPopover } from "./toolbar-popover";

/** How often the parts of Base UI were mounted. */
const roots = vi.hoisted(() => ({ menu: 0, popover: 0 }));
vi.mock("@base-ui/react/menu", async (original) => {
  const { Menu } = await original<typeof import("@base-ui/react/menu")>();
  const Root = (props: Parameters<typeof Menu.Root>[0]) => {
    roots.menu += 1;
    return <Menu.Root {...props} />;
  };
  return { Menu: { ...Menu, Root } };
});
vi.mock("@base-ui/react/popover", async (original) => {
  const { Popover } = await original<typeof import("@base-ui/react/popover")>();
  const Root = (props: Parameters<typeof Popover.Root>[0]) => {
    roots.popover += 1;
    return <Popover.Root {...props} />;
  };
  return { Popover: { ...Popover, Root } };
});

interface Row {
  id: string;
  name: string;
}
const grids: GridApi<Row>[] = [];
afterEach(() => {
  cleanup();
  for (const grid of grids.splice(0)) grid.destroy();
  roots.menu = 0;
  roots.popover = 0;
});

const getRowId = (row: Row) => row.id;
const makeApi = (): GridApi<Row> => {
  const api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: [{ id: "1", name: "One" }],
      columns: [
        { id: "id", field: "id", type: "string", header: "ID" },
        { id: "name", field: "name", type: "string", header: "Name" },
      ],
      getRowId,
    }),
    getRowId,
  });
  grids.push(api);
  return api;
};
const controls = (context: ColumnHeaderSlotContext<Row>) => (
  <BMeshColumnHeaderControls context={context} insert />
);
const mountGrid = async (wrap = (grid: ReactElement) => grid): Promise<GridApi<Row>> => {
  const api = makeApi();
  await act(async () => {
    render(
      wrap(
        <BMesh.Root api={api}>
          <BMesh.Grid aria-label="Rows">
            <BMesh.Header renderColumnHeaderControls={controls} />
            <BMesh.Body />
          </BMesh.Grid>
        </BMesh.Root>,
      ),
    );
  });
  return api;
};
const menuButton = () => screen.getByRole("button", { name: "Column menu: Name" });

describe("late menus and dialogs", () => {
  it("T-LM-01: a header makes no menu until one is opened, and its buttons say what they do", async () => {
    await mountGrid();
    expect(roots.menu).toBe(0);
    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("aria-haspopup")).toBe("menu");
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.getAttribute("aria-label")).toBeTruthy();
    }
    fireEvent.click(menuButton());
    expect(await screen.findByRole("menuitem", { name: "Sort ascending" })).toBeTruthy();
    expect(new Set([roots.menu > 0, screen.getAllByRole("menu").length])).toEqual(
      new Set([true, 1]),
    );
  });

  it.each([
    ["a click without a press before it", (b: HTMLElement) => fireEvent.click(b)],
    [
      "a press",
      (b: HTMLElement) => {
        fireEvent.pointerDown(b, { pointerType: "mouse" });
        fireEvent.mouseDown(b);
      },
    ],
    ["ArrowDown", (b: HTMLElement) => fireEvent.keyDown(b, { key: "ArrowDown" })],
  ])("T-LM-02: the first time, %s opens the menu, on the same element", async (_, open) => {
    await mountGrid();
    const button = menuButton();
    button.focus();
    open(button);
    await screen.findByRole("menu");
    expect(menuButton()).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.hasAttribute("data-popup-open")).toBe(true);
    const menu = screen.getByRole("menu");
    expect(button.getAttribute("aria-controls")).toBe(menu.id);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(button.getAttribute("aria-expanded")).toBe("false"));
    expect(button.hasAttribute("data-popup-open")).toBe(false);
  });

  it("T-LM-03: hover, focus and Tab make nothing; the focus stays where it is", async () => {
    await mountGrid();
    const button = menuButton();
    button.focus();
    fireEvent.pointerEnter(button);
    fireEvent.mouseMove(button);
    fireEvent.keyDown(button, { key: "Tab" });
    expect(roots.menu).toBe(0);
    expect(document.activeElement).toBe(button);
  });

  it("T-LM-04: in StrictMode the first click opens the menu, and the second closes it", async () => {
    await mountGrid((grid) => <StrictMode>{grid}</StrictMode>);
    fireEvent.click(menuButton());
    await screen.findByRole("menu");
    fireEvent.click(menuButton());
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("T-LM-05: a dialog of the toolbar is made with its first click, and its content can close it", async () => {
    const api = makeApi();
    render(
      <BMeshToolbarPopover api={api} label="Views" title="Views">
        {(close) => (
          <button type="button" onClick={close}>
            Apply
          </button>
        )}
      </BMeshToolbarPopover>,
    );
    const button = screen.getByRole("button", { name: "Views" });
    expect([roots.popover, button.getAttribute("aria-haspopup")]).toEqual([0, "dialog"]);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("T-LM-06: the button hands on every event that a trigger of Base UI listens to", async () => {
    const heard = new Set<string>();
    const trigger = (props: object) => {
      for (const name of Object.keys(props)) if (/^on[A-Z]/.test(name)) heard.add(name);
      return <button {...props} />;
    };
    for (const isOpen of [false, true]) {
      render(
        <>
          <Menu.Root modal={false} open={isOpen}>
            <Menu.Trigger render={trigger}>Menu</Menu.Trigger>
          </Menu.Root>
          <Popover.Root open={isOpen}>
            <Popover.Trigger render={trigger}>Dialog</Popover.Trigger>
          </Popover.Root>
        </>,
      );
    }
    await waitFor(() => expect(heard.size).toBeGreaterThan(4));
    expect([...heard].filter((name) => !(EVENTS as readonly string[]).includes(name))).toEqual([]);
  });
});
