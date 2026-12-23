// @vitest-environment happy-dom
/** The editor host on a real `<BMesh>`; what needs a layout is in `bmesh-editing.spec.ts`. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  Component,
  Profiler,
  StrictMode,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  childRows,
  createGrid,
  editSeamsOf,
  getChildRowId,
  gridError,
  interactionOf,
} from "@bmesh/core";
import { BMesh, type ReactColumnOverlay } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createEditSession } from "../cell/cell-session";
import { createEditChannel } from "../cell/edit-channel";
import {
  itemAdapter,
  itemColumns,
  makeItems,
  mountCells,
  type CellHarness,
  type HarnessOptions,
  type Item,
} from "../cell/cell.harness";
import { CellEditing } from "./cell-editing";

afterEach(cleanup);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterAll(() => vi.unstubAllGlobals());

const cell = (rowId: string, columnId: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const input = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input")!;
const frame = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });

/** The grid draws rows over several frames; how many depends on the machine. */
const eventually = (check: () => void): Promise<void> =>
  vi.waitFor(
    async () => {
      await frame();
      check();
    },
    { timeout: 10_000 },
  );

const mount = async (
  options: HarnessOptions = {},
  wrap: (grid: ReactElement) => ReactElement = (grid) => grid,
): Promise<CellHarness & { settled(): Promise<void> }> => {
  const h = await mountCells({ ...options, attach: false });
  render(
    wrap(
      <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
    ),
  );
  const settled = async (): Promise<void> => {
    await act(() => h.settle());
    await frame();
  };
  await settled();
  return Object.assign(h, { settled });
};
const open = (rowId: string, columnId: string, key = "F2"): void => {
  act(() => cell(rowId, columnId).focus());
  fireEvent.keyDown(cell(rowId, columnId), { key });
};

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
const mountIn = async (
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

describe("what ends an editor", () => {
  it("T-ED-07 a press whose release is never heard does not make a later move of the focus by the app a commit", async () => {
    const h = await mountIn();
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

  it("T-ED-06 an editor that throws while it renders after typing keeps the text as a draft and sends nothing", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let isBroken = false;
    const h = await mountIn({ validateCell: () => "No" }, ({ fieldProps, setValue }) => {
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

  it("T-ED-07 a commit from a promise after the grid was unmounted sends nothing", async () => {
    let late: Context | undefined;
    const h = await mountIn({}, (context) => {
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

  it("T-ED-14 the failure of a cell that is not on screen stays in the live region", async () => {
    const h = await mountIn();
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

describe("an editor that is not on screen", () => {
  it("T-ED-07 the app moves the focus while the row is scrolled away: a draft, and nothing is sent", async () => {
    const h = await mount();
    open("r0", "name");
    fireEvent.input(input(), { target: { value: "half" } });
    const other = document.createElement("input");
    document.body.append(other);
    act(() => {
      document.querySelector(".bmesh-edit-host")!.remove(); // as a scroll does; no blur is fired
      other.focus();
    });
    await h.settled();
    other.remove();
    expect(h.saves).toEqual([]);
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.session.getView().marks).toMatchObject([{ phase: "draft", text: "half" }]);
  });

  it("T-ED-07 opening one scrolls to its row and its column, and it has the focus", async () => {
    const h = await mount({ rows: 50 });
    const scrolled: (Element | null)[] = [];
    const { scrollIntoView } = Element.prototype;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const viewport = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    expect(cell("r45", "status")).toBeNull();
    act(() => void h.session.beginEdit("r45", { columnId: "due" }));
    Element.prototype.scrollIntoView = scrollIntoView;
    expect(scrolled).toEqual([cell("r45", "due")]);
    const { visibleMain, widths } = h.api.getSnapshot().columnLayout;
    const before = visibleMain.slice(
      0,
      visibleMain.findIndex(({ id }) => id === "due"),
    );
    expect(viewport.scrollLeft).toBe(before.reduce((sum, { id }) => sum + widths[id]!, 0));
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    expect(document.activeElement).toBe(input());
    fireEvent.input(input(), { target: { value: "2027-01-01" } });
    act(() => void h.session.beginEdit("r46", { columnId: "due" }));
    expect(document.activeElement).toBe(input());
    expect(input().getAttribute("aria-label")).toContain("Due");
    expect(h.saves).toEqual([]); // the app does not commit for the user
  });
});

describe("what a screen reader hears, and what can be dropped", () => {
  it("T-ED-14 the same words twice are two announcements", async () => {
    const h = await mount();
    const said: (string | null)[] = [];
    for (const rowId of ["r0", "r1"]) {
      h.edit(rowId, "amount", "5");
      act(() => void h.session.commit("enter"));
      said.push(document.querySelector(".bmesh-edit-status")!.textContent);
    }
    expect(said.map((text) => text!.trim())).toEqual(["Saving", "Saving"]);
    expect(said[0]).not.toBe(said[1]); // a region that does not change is not read
  });

  it("T-ED-14 a request on its way has no button in the list; once it failed it has one", async () => {
    const h = await mount();
    h.edit("r0", "amount", "5");
    act(() => void h.session.commit("enter"));
    await act(async () => void h.api.setColumnVisibility("amount", false));
    await h.settled();
    const notice = (): Element => document.querySelector(".bmesh-edit-notice")!;
    expect(notice().textContent).toContain("£5.00");
    expect(notice().querySelectorAll("button")).toHaveLength(0);
    await act(async () => h.saves[0]!.fail(gridError("validation", "no")));
    await h.settled();
    expect(notice().querySelectorAll("button")).toHaveLength(1);
  });
});

describe("a callback belongs to one editor", () => {
  it("T-ED-06 what a custom editor calls after it closed does nothing to the next one", async () => {
    const calls = new Map<string, Context>();
    const h = await mountCells({ attach: false });
    h.api.setColumnOverlays(
      ["name", "due"].map((id) => ({
        id,
        renderEditor: (context: Context) => {
          calls.set(`${context.rowId}.${id}`, context);
          const { ref, fieldProps } = context;
          return (
            <input
              {...fieldProps}
              ref={ref as React.Ref<HTMLInputElement>}
              className="bmesh-edit-input"
            />
          );
        },
      })) as never,
    );
    render(
      <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
    );
    await act(() => h.settle());
    await frame();
    fireEvent.dblClick(cell("r0", "name"));
    fireEvent.keyDown(input(), { key: "Escape" });
    fireEvent.dblClick(cell("r1", "due"));
    const closed = calls.get("r0.name")!;
    act(() => closed.setValue("late answer of a lookup")); // a debounced picker
    act(() => closed.cancel());
    act(() => closed.commit());
    expect(h.session.getView().editor).toMatchObject({ rowId: "r1", columnId: "due" });
    expect(h.session.getDraft()).toBe("2026-12-01");
    fireEvent.keyDown(input(), { key: "Enter" });
    await act(() => h.settle());
    expect(h.saves).toEqual([]);
  });

  it("T-ED-08 an editor that is a plain element has its keys for itself, and so has an app's own one in a cell", async () => {
    const h = await mount();
    act(() => {
      h.api.setColumnOverlays([
        {
          id: "name",
          renderCell: () => <div tabIndex={-1} className="app" />,
          renderEditor: ({ ref, fieldProps }: Context) => (
            <div {...fieldProps} ref={ref as Ref<HTMLDivElement>} tabIndex={0} className="own" />
          ),
        },
      ] as never);
    });
    await h.settled();
    const keepsItsKeys = (selector: string, keys: readonly string[]): void => {
      const element = cell("r1", "name").querySelector<HTMLElement>(selector)!;
      act(() => element.focus());
      for (const key of keys) {
        expect(fireEvent.keyDown(element, { key }), `${selector} ${key}`).toBe(true);
        expect(document.activeElement, `${selector} ${key}`).toBe(element);
      }
    };
    const keys = [" ", "Home", "End", "PageDown", "ArrowDown", "ArrowLeft"];
    act(() => cell("r1", "name").focus());
    keepsItsKeys(".app", ["Enter", ...keys]);
    open("r1", "name");
    keepsItsKeys(".own", keys); // Enter saves
    expect(h.api.isRowSelected("r1")).toBe(false);
  });

  it("T-ED-07 a press inside the editor is not a press elsewhere, also when its release is never heard", async () => {
    const h = await mount();
    fireEvent.dblClick(cell("r0", "name"));
    fireEvent.input(input(), { target: { value: "half" } });
    fireEvent.mouseDown(input(), { button: 2 }); // some systems swallow the release of a right click
    const other = document.createElement("input");
    document.body.append(other);
    await act(async () => other.focus()); // the app opens a dialog
    await h.settled();
    other.remove();
    expect(h.saves).toEqual([]);
    expect(h.session.getView().marks).toMatchObject([{ phase: "draft", text: "half" }]);
  });

  it("T-ED-07 a press counts for the focus that it moves itself, not for a later one", async () => {
    const h = await mount();
    fireEvent.mouseDown(document.body); // its release is never heard
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    fireEvent.dblClick(cell("r0", "name"));
    fireEvent.input(input(), { target: { value: "half" } });
    const other = document.createElement("input");
    document.body.append(other);
    await act(async () => other.focus());
    await h.settled();
    other.remove();
    expect(h.saves).toEqual([]);
    expect(h.session.getView().marks).toMatchObject([{ phase: "draft", text: "half" }]);
  });

  it("T-ED-07 the editor that moves with its cell does not take the focus from its own popup", async () => {
    await mount();
    fireEvent.dblClick(cell("r0", "name"));
    const popup = document.createElement("input");
    popup.setAttribute("data-bmesh-editor", "");
    document.body.append(popup);
    act(() => popup.focus());
    const host = document.querySelector(".bmesh-edit-host")!;
    act(() => host.remove()); // the grid makes the cell again
    await eventually(() => expect(cell("r0", "name").contains(host)).toBe(true));
    expect(document.activeElement).toBe(popup);
    act(() => popup.remove());
    act(() => host.remove());
    await eventually(() => expect(document.activeElement).toBe(input()));
  });

  it("T-ED-14 discarding an entry of the list hands the focus to the next one, the last to the grid", async () => {
    const h = await mount();
    for (const rowId of ["r0", "r1"]) {
      h.edit(rowId, "amount", "99");
      act(() => h.session.park());
    }
    await act(async () => void h.api.setColumnVisibility("amount", false));
    await h.settled();
    const buttons = (): HTMLButtonElement[] => [
      ...document.querySelectorAll<HTMLButtonElement>(".bmesh-edit-notice button"),
    ];
    expect(buttons()).toHaveLength(2);
    act(() => buttons()[1]!.focus());
    act(() => buttons()[1]!.click());
    await h.settled();
    expect(document.activeElement).toBe(buttons()[0]);
    act(() => buttons()[0]!.click());
    await h.settled();
    expect(buttons()).toEqual([]);
    expect(document.activeElement?.closest("[data-bmesh-root]")).not.toBeNull();
  });
});

describe("CellEditing", () => {
  it("T-ED-04 F2, Enter and a double click open a labelled editor with the focus in it", async () => {
    const h = await mount({ rowName: ({ id }) => id });
    act(() => void h.api.focusCell("r0", "amount"));
    open("r0", "amount");
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("1.00");
    expect(input().getAttribute("aria-label")).toBe("Amount of r0");
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(cell("r0", "amount"));
    fireEvent.keyDown(cell("r0", "amount"), { key: "Enter" });
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Escape" });
    fireEvent.dblClick(cell("r1", "name"));
    expect(input().value).toBe("Item 1");
  });

  it("T-ED-04 PF-TYPE: a keystroke renders nothing outside the editor", async () => {
    let commits = 0;
    await mount({}, (grid) => (
      <Profiler id="grid" onRender={() => void (commits += 1)}>
        {grid}
      </Profiler>
    ));
    fireEvent.dblClick(cell("r0", "name"));
    commits = 0;
    for (const value of ["a", "ab", "abc"]) fireEvent.input(input(), { target: { value } });
    expect(commits).toBe(0);
  });

  it("T-ED-05 Escape in a dialog closes the editor only; a failed cell takes one Escape too", async () => {
    const closed = vi.fn();
    const h = await mount({}, (grid) => (
      <div role="dialog" onKeyDown={(event) => event.key === "Escape" && closed()}>
        {grid}
      </div>
    ));
    // Not with F2: the grid leaves every key alone when any ancestor is a dialog.
    const onDocument = vi.fn();
    document.addEventListener("keydown", onDocument);
    fireEvent.dblClick(cell("r0", "amount"));
    fireEvent.input(input(), { target: { value: "x" } });
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(h.session.getEditing()).toEqual([]);
    fireEvent.dblClick(cell("r0", "amount"));
    fireEvent.input(input(), { target: { value: "x" } });
    await act(() => h.session.commit("blur"));
    act(() => cell("r0", "amount").focus());
    onDocument.mockClear();
    fireEvent.keyDown(cell("r0", "amount"), { key: "Escape" });
    expect(h.session.getEditing()).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
    expect(onDocument).not.toHaveBeenCalled();
    document.removeEventListener("keydown", onDocument);
  });

  it("T-ED-17 Enter while composing does not commit", async () => {
    const h = await mount();
    open("r0", "name");
    fireEvent.input(input(), { target: { value: "に" } });
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    expect(h.session.getView().editor).toBeDefined();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(h.saves[0]?.request.value).toBe("に");
  });

  it("T-ED-10, T-ED-11 a pending cell is marked over the grid's text, and the mark goes with the answer", async () => {
    const h = await mount();
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    const target = cell("r0", "amount");
    expect(target.getAttribute("aria-busy")).toBe("true");
    expect(target.getAttribute("aria-label")).toBe("£5.00, Saving");
    expect(target.querySelector(".bmesh-edit-mark")?.textContent).toBe("£5.00");
    expect(document.querySelector(".bmesh-edit-status")?.textContent).toBe("Saving");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settled();
    expect(target.textContent).toBe("£5.00");
    for (const name of ["aria-busy", "aria-label", "data-bmesh-edit"]) {
      expect(target.hasAttribute(name)).toBe(false);
    }
  });

  it("T-ED-07 the marks come back when the rows are drawn again, and under StrictMode", async () => {
    const h = await mount({ rows: 3 }, (grid) => <StrictMode>{grid}</StrictMode>);
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    act(() => void h.api.setSort([{ field: "amount", direction: "desc" }]));
    await h.settled();
    act(() => void h.api.setColumnVisibility("amount", false));
    await h.settled();
    act(() => void h.api.setColumnVisibility("amount", true));
    await h.settled();
    act(() => void h.api.refresh({ mode: "reset" }));
    await h.settled();
    await eventually(() => {
      expect(cell("r0", "amount").getAttribute("aria-busy")).toBe("true");
      expect(document.querySelectorAll(".bmesh-edit-mark")).toHaveLength(1);
    });
  });

  it("T-ED-07 a refresh and a sort under an open editor keep its text, its focus and its element", async () => {
    const h = await mount({ rows: 3 });
    open("r0", "amount");
    const element = input();
    fireEvent.input(element, { target: { value: "5" } });
    act(() => void h.api.setSort([{ field: "amount", direction: "desc" }]));
    await h.settled();
    act(() => void h.api.refresh({ mode: "reset" }));
    await h.settled();
    await eventually(() => {
      expect(input()).toBe(element);
      expect(cell("r0", "amount").contains(element)).toBe(true);
      expect(document.activeElement).toBe(element);
    });
    expect(element.value).toBe("5");
    expect(h.saves).toHaveLength(0);
  });

  it("T-VS-01 a view under an open editor and a draft: nothing is sent, and the draft stays marked", async () => {
    const h = await mount({ rows: 3, view: true });
    open("r1", "name");
    fireEvent.input(input(), { target: { value: "half" } });
    act(() => h.session.park());
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    const view = h.api.getViewState();
    const apply = async (next: object): Promise<void> => {
      act(() => void expect(h.api.applyViewState({ ...view, ...next }).ok).toBe(true));
      await h.settled();
    };
    await apply({ sort: [{ columnId: "amount", direction: "desc" }] });
    await eventually(() => expect(input().value).toBe("5"));
    // The view hides the column of the editor: what was typed becomes a draft.
    await apply({ columns: { ...view.columns, hidden: ["amount"] } });
    expect(h.saves).toEqual([]);
    expect(h.session.isDirty("r0")).toBe(true);
    await apply({});
    await eventually(() => expect(h.session.isDirty("r0")).toBe(true));
    expect(h.saves).toEqual([]);
  });

  it("T-ED-03 F2 on a locked cell: `editRejected`, no editor, aria-readonly", async () => {
    const h = await mount({ isRowLocked: ({ id }) => id === "r1" });
    const reasons: string[] = [];
    interactionOf(h.api).events.editRejected.subscribe(({ reason }) => reasons.push(reason));
    open("r1", "amount");
    fireEvent.dblClick(cell("r1", "amount"));
    expect(reasons).toEqual(["row-locked", "row-locked"]);
    expect(input()).toBeNull();
    expect(cell("r1", "amount").getAttribute("aria-readonly")).toBe("true");
    open("r0", "amount");
    expect(cell("r0", "amount").hasAttribute("aria-readonly")).toBe(false);
  });

  it("T-ED-07 leaving the page's window keeps the editor; unmounting the grid saves nothing", async () => {
    const h = await mount();
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    // The window lost the focus: the element stays the active one.
    fireEvent.blur(input());
    await act(async () => {});
    expect(h.session.getView().editor).toBeDefined();
    cleanup();
    await h.settle();
    expect(h.saves).toHaveLength(0);
  });

  it("T-ED-01 an editor that comes after the first render works, also under StrictMode and after setAdapter", async () => {
    const h = await mountCells({ rows: 3, attach: false });
    const grid = (withEditor: boolean): ReactElement => (
      <StrictMode>
        <BMesh
          api={h.api}
          aria-label="Items"
          overlay={withEditor ? <CellEditing<Item> session={h.session} /> : null}
        />
      </StrictMode>
    );
    const view = render(grid(false));
    const settled = async (): Promise<void> => {
      await act(() => h.settle());
      await frame();
    };
    await settled();
    open("r0", "amount");
    expect(input()).toBeNull(); // nobody edits here yet
    view.rerender(grid(true));
    await settled();
    open("r0", "amount");
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Escape" });

    act(() => void h.api.setAdapter(h.nextAdapter()));
    await settled();
    await eventually(() => expect(cell("r1", "amount")).not.toBeNull());
    fireEvent.dblClick(cell("r1", "amount"));
    expect(document.activeElement).toBe(input());
    fireEvent.input(input(), { target: { value: "5" } });
    view.rerender(grid(false)); // taken away: the text stays with the session
    await settled();
    expect(input()).toBeNull();
    view.rerender(grid(true));
    await settled();
    await eventually(() =>
      expect(cell("r1", "amount").getAttribute("aria-label")).toBe("5, Not saved yet"),
    );
    expect(h.saves).toHaveLength(0);
  });

  it("T-ED-18 a live delete of the edited row closes the editor and leaves the focus in the grid", async () => {
    const h = await mount({ rows: 3, live: true });
    open("r1", "amount");
    const [row] = h.server.rows.splice(1, 1);
    act(() => h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]));
    await h.settled();
    await h.settled();
    expect(input()).toBeNull();
    expect(document.querySelector(".bmesh-edit-status")?.textContent).toBe("This item was removed");
    await eventually(() =>
      expect(document.activeElement?.closest("[data-bmesh-row-id]") ?? null).not.toBeNull(),
    );
  });

  it("T-ED-07 an editor without its cell is left when the focus goes to something else", async () => {
    const h = await mount({}, (grid) => (
      <>
        {grid}
        <button type="button">outside</button>
      </>
    ));
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    act(() => document.querySelector(".bmesh-edit-host")!.remove()); // as a scroll does
    fireEvent.mouseDown(document.querySelector("button")!);
    act(() => document.querySelector("button")!.focus());
    expect(h.saves[0]?.request.value).toBe("5");
  });

  it("T-ED-08 two options with one label: the option that was picked is saved", async () => {
    const h = await mount({
      editors: {
        name: {
          kind: "select",
          options: [
            { value: "ACME-UK", label: "Acme" },
            { value: "ACME-US", label: "Acme" },
          ],
        },
      },
    });
    open("r0", "name");
    const select = document.querySelector<HTMLSelectElement>(".bmesh-edit-host select")!;
    const last = select.options[select.options.length - 1]!;
    fireEvent.change(select, { target: { value: last.value } });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(h.saves[0]?.request.value).toBe("ACME-US");
  });

  it("T-ED-08 picking an option from the list commits it; the arrow keys only pass over it", async () => {
    const h = await mount();
    open("r0", "status");
    const select = (): HTMLSelectElement =>
      document.querySelector<HTMLSelectElement>(".bmesh-edit-host select")!;
    const matched = [...select().options].find(
      ({ textContent }) => textContent === "matched",
    )!.value;
    fireEvent.keyDown(select(), { key: "ArrowDown" });
    fireEvent.change(select(), { target: { value: matched } });
    expect(h.saves).toHaveLength(0);
    fireEvent.pointerDown(select());
    fireEvent.change(select(), { target: { value: matched } });
    expect(h.saves[0]?.request.value).toBe("matched");
    expect(select()).toBeNull();
  });

  it("T-ED-07 the app takes the focus: the text stays as a draft; a click elsewhere commits it", async () => {
    const h = await mount({}, (grid) => (
      <>
        {grid}
        <button type="button">outside</button>
      </>
    ));
    const outside = document.querySelector("button")!;
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "15" } });
    act(() => outside.focus());
    expect(h.saves).toHaveLength(0);
    expect(input()).toBeNull();
    const target = cell("r0", "amount");
    expect(target.getAttribute("aria-label")).toBe("15, Not saved yet");
    expect(target.getAttribute("data-bmesh-edit")).toBe("draft");

    open("r0", "amount");
    expect(input().value).toBe("15");
    fireEvent.input(input(), { target: { value: "1500" } });
    fireEvent.mouseDown(outside);
    act(() => outside.focus());
    expect(h.saves[0]?.request.value).toBe("1500");
  });

  it("T-ED-07 what is not saved and not on screen is listed, and can be discarded there", async () => {
    const h = await mount({ rows: 3, rowName: ({ id }) => id });
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "15" } });
    act(() => void h.api.setColumnVisibility("amount", false));
    await h.settled();
    const notice = (): Element | null => document.querySelector(".bmesh-edit-notice");
    expect(notice()?.textContent).toContain("Amount of r0: 15 (Not saved yet)");
    expect(notice()?.getAttribute("aria-label")).toBe(
      "1 change that is not on screen is not saved",
    );
    fireEvent.click(notice()!.querySelector("button")!);
    expect(notice()).toBeNull();
    expect(h.session.getEditing()).toEqual([]);
    expect(h.saves).toHaveLength(0);
  });

  it("T-ED-10 a copy gives what is on screen, and the api is the grid's own again when it returns", async () => {
    const written: string[] = [];
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: { writeText: (text: string) => Promise.resolve(void written.push(text)) },
    });
    const h = await mountCells({ rows: 3, attach: false });
    const own = { ...h.api };
    render(
      <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
    );
    await act(() => h.settle());
    await frame();
    open("r0", "amount");
    fireEvent.input(input(), { target: { value: "5" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    for (const repeat of [false, true, true]) {
      fireEvent.keyDown(cell("r0", "amount"), { key: "c", ctrlKey: true, repeat });
      expect(h.api.getFormattedCellValue("r0", "amount")).toBe("£1.00");
    }
    fireEvent(cell("r0", "amount"), new Event("copy", { bubbles: true, cancelable: true }));
    expect(written).toEqual(["£5.00", "£5.00", "£5.00", "£5.00"]);
    for (const [key, value] of Object.entries(own)) {
      if (typeof value === "function") expect(h.api[key as keyof typeof h.api]).toBe(value);
    }
  });

  it("T-ED-02, T-ED-06 a parent row's chevron cell can be edited, its lines cannot", async () => {
    const items = makeItems(3);
    const channel = createEditChannel<Item>();
    const adapter = {
      ...itemAdapter(
        () => Promise.resolve({ ok: true, value: { kind: "flat", rows: items, totalCount: 3 } }),
        itemColumns.filter(({ id }) => id !== "id"),
      ),
      getChildren: () =>
        Promise.resolve({ ok: true as const, value: [{ ...items[0]!, id: "line" }] }),
      childCount: (row: Item) => (row.id === "r0" ? 1 : 0),
    };
    const overlays: ReactColumnOverlay<Item>[] = [
      { id: "status", renderCell: ({ value }) => <b>{String(value)}</b> },
    ];
    const api = createGrid<Item>({
      adapter: channel.connect(adapter),
      getRowId: ({ id }) => id,
      childRows: childRows(),
      columns: overlays,
    });
    const session = createEditSession<Item>({
      api,
      channel,
      mode: "cell",
      onCellEdit: () => new Promise(() => {}),
    });
    render(
      <BMesh api={api} aria-label="Items" overlay={<CellEditing<Item> session={session} />} />,
    );
    await frame();
    await frame();
    const line = getChildRowId("r0", "line");
    act(() => void api.toggleChildren("r0"));
    await eventually(() => expect(cell(line, "name")).not.toBeNull());
    fireEvent.dblClick(cell(line, "amount"));
    expect(input()).toBeNull();
    expect(editSeamsOf(api).rejectReason(line, "amount")).toBe("not-a-data-row");

    const tree = cell("r0", "name");
    fireEvent.dblClick(tree);
    fireEvent.input(input(), { target: { value: "New" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(tree.querySelector(".bmesh-edit-mark")?.textContent).toBe("New");
    // The row still finds and writes its own text next to the mark.
    items[0] = { ...items[0]!, name: "From the server" };
    act(() => void api.refresh());
    await eventually(() =>
      expect(tree.querySelector("[data-bmesh-text-of]")?.textContent).toBe("From the server"),
    );

    // A cell of an app renderer.
    fireEvent.dblClick(cell("r1", "status"));
    const select = document.querySelector<HTMLSelectElement>(".bmesh-edit-host select")!;
    const matched = [...select.options].find(({ textContent }) => textContent === "matched")!;
    fireEvent.change(select, { target: { value: matched.value } });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(cell("r1", "status").querySelector(".bmesh-edit-mark")?.textContent).toBe("matched");
    expect(cell("r1", "status").querySelector("b")?.textContent).toBe("open");
    api.destroy();
  });
});

describe("INV-20 a row that gets a new id while its editor is open", () => {
  it("the editor stays, with what was typed", async () => {
    const h = await mount({ rows: 5, live: true });
    open("r1", "name");
    fireEvent.change(input(), { target: { value: "half a wo" } });
    const previousRow = h.server.rows[1]!;
    const row = { ...previousRow, id: "real" };
    h.server.rows[1] = row;
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow }]);
    await h.settled();
    expect(input()?.value).toBe("half a wo");
  });

  /** `r1` is `real` on the server from now on. */
  const rename = (h: CellHarness): void => {
    const previousRow = h.server.rows[1]!;
    const row = { ...previousRow, id: "real" };
    h.server.rows[1] = row;
    h.emit([{ kind: "row-update", rowId: "r1", row, previousRow }]);
  };
  const type = (text: string): void => {
    open("r1", "name");
    fireEvent.input(input(), { target: { value: text } });
  };

  it("grouped: the editor stays, with what was typed", async () => {
    const h = await mount({ rows: 5, live: true });
    act(() => void h.api.setGroupBy([{ field: "status" }]));
    await h.settled();
    act(() => void h.api.expandAllGroups());
    await h.settled();
    type("half a wo");
    rename(h);
    await h.settled();
    expect(input()?.value).toBe("half a wo");
  });

  // Open (section 5.5 of the plan): any other read brings the new id as well, one that a live list makes
  // all the time. Each page would have to keep the old row in its place until the editor closes.
  it.fails("a row that comes meanwhile does not close it either", async () => {
    const h = await mount({ rows: 5, live: true });
    type("half a wo");
    rename(h);
    await h.settled();
    const row = { ...h.server.rows[4]!, id: "other" };
    h.server.rows.splice(3, 0, row);
    h.emit([{ kind: "row-insert", rowId: "other", row, index: 3 }]);
    await h.settled();
    expect(input()?.value).toBe("half a wo");
  });

  it("Escape: the list is read once, and the row has its new id", async () => {
    const h = await mount({ rows: 5, live: true });
    type("a word");
    rename(h);
    await h.settled();
    const sent = h.requests.length;
    fireEvent.keyDown(input(), { key: "Escape" });
    await h.settled();
    expect(h.api.getCellValue("real", "name")).toBe("Item 1");
    expect(h.requests.length - sent).toBe(1);
  });

  // The read waits for the mark of the save, and the mark for a value that only the read brings.
  const answers: Record<string, (row: Item) => Item | undefined> = {
    "the row under its new id": (row) => row,
    "the row under its old id": (row) => ({ ...row, id: "r1" }),
    "no row": () => undefined,
  };
  for (const [name, answer] of Object.entries(answers)) {
    for (const isTold of [true, false]) {
      if (!isTold && name !== "the row under its new id") continue;
      it(`a save answered with ${name}${isTold ? "" : ", which nobody told before"}: the row has its new id after it`, async () => {
        const h = await mount({ rows: 5, live: true });
        type("a word");
        if (isTold) rename(h);
        await h.settled();
        fireEvent.keyDown(input(), { key: "Enter" });
        const row = { ...h.server.rows[1]!, id: "real", name: "a word" };
        h.server.rows[1] = row;
        await act(async () => h.saves[0]!.answer(answer(row)));
        for (let i = 0; i < 5; i += 1) await h.settled();
        expect(h.api.getSnapshot().rowIdByIndex).toContain("real");
        expect(h.api.getCellValue("real", "name")).toBe("a word");
      });
    }
  }
});
