// @vitest-environment happy-dom
/** Third review of P12 cell mode, DOM part. A failing test is a finding. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { BMesh, type ReactColumnOverlay } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountCells, type CellHarness, type HarnessOptions, type Item } from "../cell/cell.harness";
import { CellEditing } from "./cell-editing";

afterEach(cleanup);
beforeAll(() => void vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterAll(() => vi.unstubAllGlobals());

const cell = (rowId: string, columnId: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const input = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input")!;
type Context = Parameters<NonNullable<ReactColumnOverlay<Item>["renderEditor"]>>[0];

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? <p>failed</p> : this.props.children;
  }
}
const mount = async (
  options: HarnessOptions = {},
  renderEditor?: (context: Context) => ReactNode,
): Promise<CellHarness & { settled(): Promise<void>; unmount(): void }> => {
  const h = await mountCells({ rows: 5, ...options, attach: false });
  if (renderEditor) h.api.setColumnOverlays([{ id: "name", renderEditor }] as never);
  const { unmount } = render(
    <Boundary>
      <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />
    </Boundary>,
  );
  const settled = async (): Promise<void> => {
    await act(() => h.settle());
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
  };
  await settled();
  return Object.assign(h, { settled, unmount });
};
const status = (): string => document.querySelector(".bmesh-edit-status")!.textContent ?? "";

describe("R3 the DOM", () => {
  it("R3-20 a press whose release is never heard does not make a later move of the focus by the app a commit", async () => {
    const h = await mount();
    // A right click on the page: the system menu swallows the release.
    fireEvent.pointerDown(document.body, { button: 2 });
    fireEvent.mouseDown(document.body, { button: 2 });
    act(() => cell("r0", "name").focus());
    fireEvent.keyDown(cell("r0", "name"), { key: "F2" });
    fireEvent.input(input(), { target: { value: "half" } });
    const dialog = document.createElement("input");
    document.body.append(dialog);
    await act(async () => dialog.focus()); // the app opens a dialog
    await h.settled();
    dialog.remove();
    expect(h.saves.map(({ request }) => request.value)).toEqual([]);
  });

  it("R3-21 an editor that throws while it renders after typing keeps the text as a draft and sends nothing", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let isBroken = false;
    const h = await mount({ validateCell: () => "No" }, ({ fieldProps, setValue }) => {
      if (isBroken) throw new Error("broken");
      return (
        <input
          {...fieldProps}
          className="bmesh-edit-input"
          onInput={(event) => setValue(event.currentTarget.value)}
        />
      );
    });
    fireEvent.dblClick(cell("r0", "name"));
    fireEvent.input(input(), { target: { value: "half" } });
    isBroken = true;
    fireEvent.keyDown(input(), { key: "Enter" });
    await act(() => h.settle());
    quiet.mockRestore();
    expect(h.saves).toEqual([]);
    expect(h.session.getEditing()).toMatchObject([{ rowId: "r0", columnId: "name" }]);
    expect(h.session.isDirty("r0")).toBe(true);
  });

  it("R3-22 a commit from a promise after the grid was unmounted sends nothing", async () => {
    let late: Context | undefined;
    const h = await mount({}, (context) => {
      late = context;
      return <input {...context.fieldProps} className="bmesh-edit-input" />;
    });
    fireEvent.dblClick(cell("r0", "name"));
    act(() => late!.setValue("picked"));
    h.unmount();
    act(() => late!.setValue("later"));
    act(() => late!.commit());
    await h.settle();
    expect(h.saves).toEqual([]);
    expect(h.session.getMarkedText("r0", "name")).toBe("picked");
  });

  it("R3-23 the failure of a cell that is not on screen stays in the live region", async () => {
    const h = await mount();
    fireEvent.dblClick(cell("r0", "name"));
    fireEvent.input(input(), { target: { value: "X" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    act(() => h.api.setColumnVisibility("name", false));
    await h.settled();
    act(() => h.saves[0]!.fail(new Error("Period closed")));
    await h.settled();
    expect(status()).toContain("Period closed");
  });
});
