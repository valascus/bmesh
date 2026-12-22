// @vitest-environment happy-dom
/** Second adversarial review of P12 cell mode, in the DOM. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { BMesh } from "@bmesh/react";
import { gridError } from "@bmesh/core";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { itemColumns, mountCells, type HarnessOptions, type Item } from "../cell/cell.harness";
import { CellEditing } from "./cell-editing";

afterEach(cleanup);
beforeAll(() => {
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
const mount = async (options: HarnessOptions = {}, columns?: unknown) => {
  const h = await mountCells({ ...options, attach: false });
  if (columns) h.api.setColumns?.(columns as never);
  render(
    <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
  );
  const settled = async (): Promise<void> => {
    await act(() => h.settle());
    await frame();
    await frame();
  };
  await settled();
  return Object.assign(h, { settled });
};
/** What the grid itself wrote into the cell, without the mark. */
const ownText = (rowId: string, columnId: string): string => {
  const copy = cell(rowId, columnId).cloneNode(true) as HTMLElement;
  for (const each of copy.querySelectorAll(".bmesh-edit-mark")) each.remove();
  return copy.textContent ?? "";
};

it("R2-20 Ctrl+C repeated before a timer runs (a busy page, R2-30 in Chromium) leaves the grid's formatter as it was", async () => {
  const h = await mount();
  h.edit("r0", "amount", "99");
  await act(async () => void (await h.session.commit("enter")));
  await act(async () => h.saves[0]!.fail(gridError("validation", "no")));
  await h.settled();
  const target = cell("r0", "amount");
  act(() => target.focus());
  fireEvent.keyDown(target, { key: "c", ctrlKey: true });
  fireEvent.keyDown(target, { key: "c", ctrlKey: true, repeat: true });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(h.api.getFormattedCellValue("r0", "amount")).toContain("1.00");
});

it("R2-21 after a copy and a redraw, a discarded value is not on screen without a mark", async () => {
  const h = await mount({ live: true });
  h.edit("r0", "amount", "99");
  await act(async () => void (await h.session.commit("enter")));
  await act(async () => h.saves[0]!.fail(gridError("validation", "no")));
  await h.settled();
  const target = cell("r0", "amount");
  act(() => target.focus());
  fireEvent.keyDown(target, { key: "c", ctrlKey: true });
  fireEvent.keyDown(target, { key: "c", ctrlKey: true, repeat: true });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  // Another field of the row changes: the grid writes the cells of the row again.
  const before = h.server.rows[0]!;
  const row = { ...before, name: "Other", due: "2027-01-01" };
  h.server.rows[0] = row;
  await act(async () => h.emit([{ kind: "row-update", rowId: "r0", row, previousRow: before }]));
  await h.settled();
  act(() => cell("r0", "amount").focus());
  fireEvent.keyDown(cell("r0", "amount"), { key: "Escape" });
  await h.settled();
  expect(document.querySelectorAll(".bmesh-edit-mark").length).toBe(0);
  expect(ownText("r0", "amount")).toContain("1.00");
});

it("R2-22 setValue of a custom editor that has closed does not write into the next editor", async () => {
  const setters = new Map<string, (value: unknown) => void>();
  const channelColumns = itemColumns;
  const h = await mountCells({ columns: channelColumns, attach: false });
  const overlays = ["name", "due"].map((id) => ({
    id,
    renderEditor: ({ rowId, setValue, ref, fieldProps }: never) => {
      const ctx = { rowId, setValue, ref, fieldProps } as {
        rowId: string;
        setValue: (value: unknown) => void;
        ref: React.Ref<HTMLInputElement>;
        fieldProps: { id: string };
      };
      setters.set(`${ctx.rowId}.${id}`, ctx.setValue);
      return <input {...ctx.fieldProps} ref={ctx.ref} className="bmesh-edit-input" />;
    },
  }));
  h.api.setColumnOverlays(overlays as never);
  render(
    <BMesh api={h.api} aria-label="Items" overlay={<CellEditing<Item> session={h.session} />} />,
  );
  await act(() => h.settle());
  await frame();
  await frame();
  fireEvent.dblClick(cell("r0", "name"));
  expect(input()).not.toBeNull();
  fireEvent.keyDown(input(), { key: "Escape" });
  fireEvent.dblClick(cell("r1", "due"));
  expect(h.session.getView().editor?.rowId).toBe("r1");
  act(() => setters.get("r0.name")!("late answer of a lookup")); // a debounced picker
  fireEvent.keyDown(input(), { key: "Enter" });
  await act(() => h.settle());
  expect(h.saves.map(({ request }) => [request.rowId, request.columnId, request.value])).toEqual(
    [],
  );
});

it("R2-23 discarding the last unsaved change of the list keeps the focus on the page's grid", async () => {
  const h = await mount();
  h.edit("r0", "amount", "99");
  act(() => h.session.park());
  await act(async () => void h.api.setColumnVisibility("amount", false));
  await h.settled();
  const button = document.querySelector<HTMLButtonElement>(".bmesh-edit-notice button")!;
  act(() => button.focus());
  act(() => button.click());
  await h.settled();
  expect(document.activeElement).not.toBe(document.body);
});

it("R2-24 (suspicion: needs a pointerup that never comes) a press inside the editor is not a press elsewhere", async () => {
  // The menu of a right click swallows the pointerup on some systems.
  const h = await mount();
  fireEvent.dblClick(cell("r0", "name"));
  fireEvent.input(input(), { target: { value: "half" } });
  fireEvent.pointerDown(input(), { button: 2 });
  fireEvent.mouseDown(input(), { button: 2 });
  const other = document.createElement("input");
  document.body.append(other);
  await act(async () => other.focus()); // the app opens a dialog
  await h.settled();
  other.remove();
  expect(h.saves.length).toBe(0);
});
