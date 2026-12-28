// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, RowAction } from "@bmesh/core";
import { ActionsCell } from "./actions-cell";

interface Row {
  id: string;
}

const api = { refresh: vi.fn() } as unknown as GridApi<Row>;
const action = (id: string, over: Partial<RowAction<Row>> = {}): RowAction<Row> => ({
  id,
  label: id,
  scope: "row",
  onClick: vi.fn(),
  ...over,
});

afterEach(() => cleanup());

describe("ActionsCell", () => {
  it("renders inline buttons up to the display max", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one"), action("two")]}
        displayMax={3}
      />,
    );
    expect(screen.getByRole("button", { name: "one" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "two" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more actions/i })).toBeNull();
  });

  it("collapses to a kebab trigger when actions exceed the display max", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one"), action("two"), action("three")]}
        displayMax={2}
      />,
    );
    expect(screen.getByRole("button", { name: /more actions/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "one" })).toBeNull();
  });

  it("hides actions whose visible predicate returns false", () => {
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one", { visible: () => false }), action("two")]}
        displayMax={3}
      />,
    );
    expect(screen.queryByRole("button", { name: "one" })).toBeNull();
    expect(screen.getByRole("button", { name: "two" })).toBeTruthy();
  });

  it("disables an action while its onClick promise is pending and ignores a second click", () => {
    const onClick = vi.fn(() => new Promise<void>(() => {}));
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one", { onClick })]}
        displayMax={3}
      />,
    );
    const button = screen.getByRole("button", { name: "one" }) as HTMLButtonElement;
    act(() => button.click());
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.disabled).toBe(true);
    act(() => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("defers a requiresConfirm action to the confirm callback and only runs on true", async () => {
    const onClick = vi.fn();
    const confirm = vi.fn(() => Promise.resolve(false));
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("delete", { requiresConfirm: true, onClick })]}
        displayMax={3}
        requestConfirm={confirm}
      />,
    );
    act(() => screen.getByRole("button", { name: "delete" }).click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: "delete", label: "delete", rowId: "a" }),
    );
    expect(onClick).not.toHaveBeenCalled();
  });

  it("runs a requiresConfirm action after the confirm resolves true", async () => {
    const onClick = vi.fn();
    const confirm = vi.fn(() => Promise.resolve(true));
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("delete", { requiresConfirm: true, onClick })]}
        displayMax={3}
        requestConfirm={confirm}
      />,
    );
    act(() => screen.getByRole("button", { name: "delete" }).click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not run a requiresConfirm action without requestConfirm, and names the prop", async () => {
    const onClick = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("delete", { requiresConfirm: true, onClick })]}
        displayMax={3}
      />,
    );
    await act(async () => screen.getByRole("button", { name: "delete" }).click());
    expect(onClick).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("requestConfirm"));
    error.mockRestore();
  });

  it("takes a confirm that throws for a no", async () => {
    const onClick = vi.fn();
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("delete", { requiresConfirm: true, onClick })]}
        displayMax={3}
        requestConfirm={() => {
          throw new Error("no dialog");
        }}
      />,
    );
    await act(async () => screen.getByRole("button", { name: "delete" }).click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not open a second confirm dialog when clicked again while the first is open", async () => {
    let resolveConfirm!: (value: boolean) => void;
    const confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onClick = vi.fn();
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("delete", { requiresConfirm: true, onClick })]}
        displayMax={3}
        requestConfirm={confirm}
      />,
    );
    const button = screen.getByRole("button", { name: "delete" });
    act(() => button.click());
    act(() => button.click());
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveConfirm(true);
      await Promise.resolve();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("closes the menu before it asks for a confirmation: the menu is above the dialog", () => {
    const requestConfirm = vi.fn(() => new Promise<boolean>(() => {}));
    render(
      <ActionsCell
        api={api}
        row={{ id: "a" }}
        rowId="a"
        actions={[action("one", { requiresConfirm: true }), action("two")]}
        displayMax={1}
        requestConfirm={requestConfirm}
      />,
    );
    const more = screen.getByRole("button", { name: /more actions/i });
    act(() => more.click());
    act(() => screen.getByRole("menuitem", { name: "one" }).click());
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });

  it("a confirm of a button in the row leaves the popover of the app open that the grid is in", () => {
    const hidden = vi.fn();
    Object.assign(HTMLElement.prototype, { hidePopover: hidden });
    try {
      render(
        <div popover="manual">
          <ActionsCell
            api={api}
            row={{ id: "a" }}
            rowId="a"
            actions={[action("one", { requiresConfirm: true })]}
            displayMax={1}
            requestConfirm={() => new Promise<boolean>(() => {})}
          />
        </div>,
      );
      const button = document.querySelector<HTMLElement>("[data-bmesh-action-id]")!;
      act(() => {
        button.focus();
        button.click();
      });
      expect(hidden).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover;
    }
  });
});
