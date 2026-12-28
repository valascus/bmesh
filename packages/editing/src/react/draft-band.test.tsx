// @vitest-environment happy-dom
/** The draft rows on a real `<BMesh>`; what needs a layout is in `bmesh-editing-create.spec.ts`. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Profiler, StrictMode, type ReactElement } from "react";
import { gridError } from "@bmesh/core";
import { BMesh, columnGroups } from "@bmesh/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createEditSession } from "../cell/cell-session";
import { createEditChannel } from "../cell/edit-channel";
import {
  mountDrafts,
  thingColumns,
  type Thing,
  type ThingHarness,
  type ThingOptions,
} from "../draft/draft.harness";
import { CellEditing } from "./cell-editing";
import { DraftBand } from "./draft-band";

afterEach(cleanup);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterAll(() => vi.unstubAllGlobals());

const frame = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  });
const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[data-bmesh-draft-id]"),
];
const field = (row: number, column: string): HTMLInputElement =>
  rows()[row]!.querySelector<HTMLInputElement>(`[data-bmesh-draft-field="${column}"]`)!;
const type = (row: number, column: string, value: string): void => {
  fireEvent.change(field(row, column), { target: { value } });
};
const said = (): string => document.querySelector(".bmesh-edit-status")!.textContent ?? "";
const focusedAt = (): string => {
  const { activeElement } = document;
  const row = activeElement?.closest<HTMLElement>("[data-bmesh-draft-id]");
  if (row) return `${rows().indexOf(row)}.${activeElement!.getAttribute("data-bmesh-draft-field")}`;
  const cell = activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
  return cell ? `grid ${cell}` : (activeElement?.tagName ?? "none");
};

const mount = async (
  options: ThingOptions = {},
  wrap: (grid: ReactElement) => ReactElement = (grid) => grid,
): Promise<ThingHarness & { settled(): Promise<void>; unmount(): void; again(): void }> => {
  const t = await mountDrafts({ ...options, attach: false });
  const ui = (): ReactElement =>
    wrap(<BMesh api={t.api} aria-label="Things" overlay={<DraftBand session={t.session} />} />);
  const { unmount, rerender } = render(ui());
  const settled = async (): Promise<void> => {
    await act(() => t.settle());
    await frame();
  };
  await settled();
  return { ...t, settled, unmount, again: () => rerender(ui()) };
};
const add = (t: ThingHarness, count = 1): void => {
  for (let i = 0; i < count; i += 1) act(() => void t.session.addDraft());
};
const paste = (row: number, column: string, text: string, type = ""): boolean =>
  fireEvent.paste(field(row, column), {
    clipboardData: { getData: (kind: string) => (kind === "text/plain" ? text : type && "1") },
  });

describe("creating items next to cell editing", () => {
  const both = async (live = false) => {
    const channel = createEditChannel<Thing>();
    const t = await mountDrafts({
      attach: false,
      live,
      connect: (adapter) => channel.connect(adapter),
      columns: thingColumns.map((column) => ({ ...column, editable: column.id === "name" })),
    });
    const saves: { rowId: string; value: unknown; done(row?: Thing): void }[] = [];
    const cells = createEditSession<Thing>({
      api: t.api,
      channel,
      mode: "cell",
      onCellEdit: ({ rowId, value }) =>
        new Promise((done) => void saves.push({ rowId, value, done })),
    });
    render(
      <BMesh
        api={t.api}
        aria-label="Things"
        overlay={
          <>
            <CellEditing session={cells} />
            <DraftBand session={t.session} />
          </>
        }
      />,
    );
    const settled = async (): Promise<void> => {
      await act(() => t.settle());
      await frame();
    };
    await settled();
    return { ...t, cells, saves, settled };
  };
  const cell = (rowId: string): HTMLElement =>
    document.querySelector<HTMLElement>(
      `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="name"]`,
    )!;

  it("T-CR-17 a created item on top is edited and saved like any other row", async () => {
    const t = await both();
    add(t);
    type(0, "name", "Rent");
    act(() => void t.session.create());
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    act(() => void t.cells.beginEdit("new1", { columnId: "name" }));
    act(() => t.cells.setText("Rent, May"));
    await act(async () => void (await t.cells.commit("enter")));
    expect(t.saves.map(({ rowId, value }) => [rowId, value])).toEqual([["new1", "Rent, May"]]);
    const row = { ...t.api.getRow("new1")!, title: "Rent, May" };
    await act(async () => t.saves[0]!.done(row));
    await t.settled();
    expect(cell("new1").textContent).toBe("Rent, May");
    expect(t.api.getKeepOnTopIds!()).toEqual(["new1"]);
    expect(t.cells.getEditing()).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it("T-CR-17 a new item while a cell is edited: its text stays as a draft of the cell", async () => {
    const t = await both();
    act(() => void t.cells.beginEdit("t1", { columnId: "name" }));
    act(() => t.cells.setText("Half"));
    add(t);
    expect(focusedAt()).toBe("0.name");
    await t.settled();
    expect(t.saves).toEqual([]);
    expect(t.cells.getEditing()).toMatchObject([{ rowId: "t1", phase: "draft" }]);
    type(0, "name", "Rent");
    expect(field(0, "name").value).toBe("Rent");
    expect(focusedAt()).toBe("0.name");
  });
});

describe("the draft rows", () => {
  it("T-CR-01 a new item is above the list and has the focus in its first field", async () => {
    const t = await mount();
    expect(rows()).toHaveLength(0);
    add(t);
    expect(focusedAt()).toBe("0.name");
    expect(said()).toBe("New item 1");
    const band = document.querySelector(".bmesh-drafts")!;
    expect(band.previousElementSibling!.className).toContain("bmesh-header");
    expect(band.nextElementSibling!.className).toContain("bmesh-viewport");
    expect(field(0, "amount").getAttribute("aria-label")).toBe("Amount, new item 1");
    expect(field(0, "name").getAttribute("aria-required")).toBe("true");
    add(t);
    expect(focusedAt()).toBe("1.name");
  });

  it("T-CR-02 the drafts come after the header in the numbers of the rows", async () => {
    const t = await mount({ rows: 5 });
    const numbers = (selector: string): (string | null)[] =>
      [...document.querySelectorAll(selector)].map((row) => row.getAttribute("aria-rowindex"));
    const grid = document.querySelector("[data-bmesh-root]")!;
    const before = Number(grid.getAttribute("aria-rowcount"));
    add(t, 2);
    await t.settled();
    expect(numbers("[data-bmesh-draft-id]")).toEqual(["2", "3"]);
    expect(numbers("[data-bmesh-row-id]").slice(0, 2)).toEqual(["4", "5"]);
    expect(grid.getAttribute("aria-rowcount")).toBe(String(before + 2));
    type(0, "name", "Rent");
    act(() => void t.session.create());
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    // The place of the created row in the list was not read: nobody knows how many rows there are.
    expect(grid.getAttribute("aria-rowcount")).toBe("-1");
    expect(numbers('[data-bmesh-row-id="new1"]')).toEqual(["3"]);
    act(() => void t.api.refresh());
    await t.settled();
    expect(grid.getAttribute("aria-rowcount")).toBe(String(before + 2));
  });

  it("the drafts come after both header rows when columns have groups (ADR-0029)", async () => {
    const t = await mount({
      rows: 5,
      grid: { columnGroups: columnGroups([{ id: "all", columns: ["name"] }]) },
    });
    const numbers = (selector: string): (string | null)[] =>
      [...document.querySelectorAll(selector)].map((row) => row.getAttribute("aria-rowindex"));
    add(t, 2);
    await t.settled();
    expect(numbers(".bmesh-header [role='row']")).toEqual(["1", "2"]);
    expect(numbers("[data-bmesh-draft-id]")).toEqual(["3", "4"]);
    expect(numbers("[data-bmesh-row-id]").slice(0, 2)).toEqual(["5", "6"]);
    // The draft rows stand between the header and the list, as without groups.
    const band = document.querySelector(".bmesh-drafts")!;
    expect(band.previousElementSibling!.className).toBe("bmesh-header");
    // Without a column of a group in view there is one header row again.
    act(() => void t.api.setColumnVisibility("name", false));
    await t.settled();
    const isShown = document.querySelector(".bmesh-header-groups") !== null;
    expect(numbers("[data-bmesh-draft-id]")).toEqual(isShown ? ["3", "4"] : ["2", "3"]);
  });

  it("PF-TYPE a keystroke renders its own field: no commit of the grid, no other field", async () => {
    const t = await mountDrafts({ attach: false });
    const inner = vi.fn();
    render(
      <BMesh
        api={t.api}
        aria-label="Things"
        overlay={
          <Profiler id="drafts" onRender={inner}>
            <DraftBand session={t.session} />
          </Profiler>
        }
      />,
    );
    await act(() => t.settle());
    add(t, 3);
    await act(() => t.settle());
    const other = field(1, "name").outerHTML;
    const publications = vi.fn();
    t.api.subscribe(publications);
    inner.mockClear();
    for (const text of ["R", "Re", "Ren"]) type(0, "name", text);
    expect(inner).toHaveBeenCalledTimes(3);
    expect(publications).not.toHaveBeenCalled();
    expect(field(1, "name").outerHTML).toBe(other);
    expect(field(0, "name").value).toBe("Ren");
  });

  it("T-CR-14, E-95 StrictMode: one band, and the items and their text are still there", async () => {
    const t = await mount({}, (grid) => <StrictMode>{grid}</StrictMode>);
    add(t);
    type(0, "amount", "12x");
    expect(document.querySelectorAll(".bmesh-drafts")).toHaveLength(1);
    t.unmount();
    expect(document.querySelectorAll(".bmesh-drafts")).toHaveLength(0);
    expect(t.api.getSnapshot().drafts).toBeUndefined();
    render(
      <StrictMode>
        <BMesh api={t.api} aria-label="Things" overlay={<DraftBand session={t.session} />} />
      </StrictMode>,
    );
    await act(() => t.settle());
    expect(field(0, "amount").value).toBe("12x");
    expect(rows()).toHaveLength(1);
  });

  it("T-CR-15, E-153 the first item of an empty grid is above the words of the empty state", async () => {
    const t = await mount({ rows: 0 });
    expect(document.querySelector("[data-bmesh-state='empty']")).not.toBeNull();
    add(t);
    const band = document.querySelector(".bmesh-drafts")!;
    const state = document.querySelector("[data-bmesh-state='empty']")!;
    expect(band.compareDocumentPosition(state) & 4).toBe(4); // the state follows
    type(0, "name", "First");
    act(() => void t.session.create());
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    expect(document.querySelector("[data-bmesh-state='empty']")).toBeNull();
    expect(document.querySelector('[data-bmesh-row-id="new1"]')).not.toBeNull();
  });

  it("T-CR-04 the focus goes to the next item when one is removed, and never to the page", async () => {
    const t = await mount();
    add(t, 3);
    act(() => field(1, "amount").focus());
    fireEvent.keyDown(field(1, "amount"), { key: "Backspace", altKey: true, shiftKey: true });
    expect(rows()).toHaveLength(2);
    expect(focusedAt()).toBe("1.amount");
    expect(said()).toBe("New item removed");
    act(() => t.session.removeDraft(t.session.getView().draftIds[1]!));
    expect(focusedAt()).toBe("0.amount");
    fireEvent.keyDown(field(0, "amount"), { key: "Enter", altKey: true, shiftKey: true });
    expect([rows().length, focusedAt()]).toEqual([2, "1.name"]);
    await act(async () => void (await t.session.discard()));
    await t.settled();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.querySelector("[data-bmesh-root]")!.contains(document.activeElement)).toBe(
      true,
    );
  });

  it("T-CR-08 after a create the focus is on the created item", async () => {
    const t = await mount();
    add(t);
    type(0, "name", "Rent");
    fireEvent.keyDown(field(0, "name"), { key: "Enter", ctrlKey: true });
    expect(field(0, "name").readOnly).toBe(true);
    expect(focusedAt()).toBe("0.name"); // read-only fields keep it
    expect(rows()[0]!.getAttribute("aria-busy")).toBe("true");
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    await t.settled();
    expect(focusedAt()).toBe("grid new1");
    expect(said()).toBe("1 item created");
  });

  it("T-CR-08 the focus stays where the user put it, also on nothing", async () => {
    const t = await mount();
    add(t, 2);
    type(0, "name", "Rent");
    act(() => void t.session.create());
    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await act(() => t.creates[0]!.answer(t.creates[0]!.store()));
    await t.settled();
    expect(rows()).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
  });

  it("T-CR-09, T-CR-10 errors are on their fields, and the first has the focus", async () => {
    const t = await mount();
    add(t, 2);
    type(0, "name", "Rent");
    type(1, "amount", "many");
    act(() => field(0, "name").focus());
    act(() => void t.session.create());
    expect(focusedAt()).toBe("1.name");
    const name = field(1, "name");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const text = document.getElementById(name.getAttribute("aria-describedby")!)!.textContent;
    expect(text).toBe("Enter a value");
    await frame();
    expect(document.querySelector(".bmesh-edit-message")!.textContent).toBe("Enter a value");
    type(1, "name", "Gas");
    expect(field(1, "name").hasAttribute("aria-invalid")).toBe(false);
    await frame();
    expect(document.querySelector(".bmesh-edit-message")!.hasAttribute("data-visible")).toBe(false);
    type(1, "amount", "5");
    act(() => void t.session.create());
    await act(() => t.creates[0]!.fail(gridError("validation", "Closed.")));
    expect(rows()[0]!.textContent).toContain("Could not create: Closed.");
  });

  it("T-PX-15 Enter goes down, Escape puts the field back and then goes to the grid", async () => {
    const t = await mount();
    add(t, 2);
    type(0, "amount", "5");
    act(() => field(0, "amount").focus());
    type(0, "amount", "57x");
    fireEvent.keyDown(field(0, "amount"), { key: "Enter" });
    expect(focusedAt()).toBe("1.amount");
    fireEvent.keyDown(field(1, "amount"), { key: "Enter" });
    expect(focusedAt()).toBe("1.amount"); // the last one
    act(() => field(0, "amount").focus());
    type(0, "amount", "58");
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside);
    fireEvent.keyDown(field(0, "amount"), { key: "Escape" });
    expect([field(0, "amount").value, focusedAt()]).toEqual(["57x", "0.amount"]);
    fireEvent.keyDown(field(0, "amount"), { key: "Escape" });
    document.body.removeEventListener("keydown", outside);
    expect(document.activeElement!.getAttribute("role")).toMatch(/cell|columnheader/);
    expect(rows()).toHaveLength(2);
    fireEvent.keyDown(field(0, "name"), { key: "Enter", isComposing: true, keyCode: 229 });
  });

  it("T-CR-05 the text of a sheet is spread; one value goes in where the caret is", async () => {
    const t = await mount();
    add(t);
    expect(paste(0, "name", "Rent\t5\nGas\t6\n")).toBe(false); // handled here
    expect(rows()).toHaveLength(2);
    expect([field(1, "name").value, field(1, "amount").value]).toEqual(["Gas", "6"]);
    expect(said()).toBe("2 rows pasted");
    expect(paste(0, "note", "one word\n")).toBe(true); // the browser does it
    expect(paste(0, "amount", "7.50", "application/x-bmesh-cells")).toBe(false);
    expect(field(0, "amount").value).toBe("7.50");
    paste(0, "name", "Rent\t5\t\tgone");
    const select = field(0, "status") as unknown as HTMLSelectElement;
    expect(select.selectedOptions[0]!.textContent).toBe("gone");
    fireEvent.change(select, { target: { value: "" } });
    expect(select.getAttribute("aria-invalid")).toBeNull();
  });

  it("T-CR-02 live rows, a refresh and a sort leave the focus and the text in the draft", async () => {
    const t = await mount({ live: true });
    add(t);
    type(0, "name", "Ren");
    const input = field(0, "name");
    act(() => input.focus());
    act(() => {
      t.emit([
        { kind: "row-delete", rowId: "t0", row: t.server.rows[0]!, index: 0 },
        { kind: "cell-update", rowId: "t2", field: "title", value: "New", previousValue: "x" },
      ]);
    });
    await t.settled();
    act(() => void t.api.refresh());
    await t.settled();
    act(() => void t.api.setSort([{ field: "title", direction: "desc" }]));
    await t.settled();
    expect(document.activeElement).toBe(input);
    expect([field(0, "name"), input.value, input.tabIndex]).toEqual([input, "Ren", 0]);
  });

  it("T-CR-03 the words follow the locale of the grid", async () => {
    const t = await mount();
    add(t);
    type(0, "amount", "1.5");
    act(() => {
      t.api.setMessages({ "editing.draftLabel": "{header}, neu {number}" });
      t.api.setLocale("de-DE");
    });
    expect(field(0, "amount").getAttribute("aria-label")).toBe("Amount, neu 1");
    expect(field(0, "amount").value).toBe("1,5");
  });
});
