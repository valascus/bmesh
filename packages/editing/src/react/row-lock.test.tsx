// @vitest-environment happy-dom
/** `interaction.isRowLocked` of the grid, said once: the cells of `useCellEditing` ask it. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { interactionOf, ok, type GridApi, type LivePatch, type PatchObserver } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import { StrictMode, useState, type ReactElement } from "react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { EditSession } from "../cell/cell-session";
import { itemAdapter, makeItems, type Item } from "../cell/cell.harness";
import { createEditChannel } from "../cell/edit-channel";
import { CellEditing } from "./cell-editing";
import { useCellEditing } from "./use-cell-editing";

afterEach(cleanup);
beforeAll(() => {
  // happy-dom does not parse escaped attribute selectors.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
});
afterAll(() => vi.unstubAllGlobals());

type Lock = (row: Item) => boolean;

const cell = (rowId: string, columnId = "amount"): HTMLElement =>
  document.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const editor = () => document.querySelector<HTMLInputElement>(".bmesh-edit-host .bmesh-edit-input");
const settle = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
  });
const press = (rowId: string, key: string): void => {
  act(() => cell(rowId).focus());
  fireEvent.keyDown(cell(rowId), { key });
};

const mount = async (grid: Lock | undefined, own?: Lock, wrap = (app: ReactElement) => app) => {
  const items = makeItems(6);
  const seen = {
    requests: 0,
    draws: 0,
    reasons: [] as string[],
    apis: new Set<GridApi<Item>>(),
    sessions: new Set<EditSession<Item>>(),
  };
  const save = vi.fn(async () => {});
  let observer: PatchObserver<Item> | undefined;
  const server = itemAdapter(
    async () => {
      seen.requests += 1;
      return ok({ kind: "flat" as const, rows: items, totalCount: items.length });
    },
    undefined,
    (next) => {
      observer = next;
      return () => {};
    },
  );
  const columns = [{ id: "id", renderCell: () => ((seen.draws += 1), "id") }];
  const App = ({ grid, own }: { grid: Lock | undefined; own: Lock | undefined }) => {
    const [channel] = useState(() => createEditChannel<Item>());
    const [adapter] = useState(() => channel.connect(server));
    const api = useGridApi<Item>({
      adapter,
      getRowId: ({ id }) => id,
      columns,
      deferUntilSized: false,
      ...(grid ? { interaction: { isRowLocked: (row: Item) => grid(row) } } : {}),
    });
    const session = useCellEditing<Item>({
      api,
      channel,
      onCellEdit: save,
      editTriggers: ["type", "delete"],
      ...(own ? { isRowLocked: own } : {}),
    });
    seen.apis.add(api);
    seen.sessions.add(session);
    return <BMesh api={api} aria-label="Items" overlay={<CellEditing<Item> session={session} />} />;
  };
  const { rerender } = render(wrap(<App grid={grid} own={own} />));
  const [api] = seen.apis;
  act(() => void api!.setViewport({ containerHeight: 400, containerWidth: 900 }));
  await settle();
  interactionOf(api!).events.editRejected.subscribe(({ reason }) => seen.reasons.push(reason));
  return {
    seen,
    save,
    api: api!,
    session: [...seen.sessions][0]!,
    again: (next: Lock | undefined, nextOwn = own) =>
      rerender(wrap(<App grid={next} own={nextOwn} />)),
    lock: async (rowId: string) => {
      const previousRow = items.find(({ id }) => id === rowId)!;
      const row = { ...previousRow, locked: true };
      const patch: LivePatch<Item> = { kind: "row-update", rowId, row, previousRow };
      act(() => observer!.onPatches?.([patch]));
      await settle();
    },
  };
};

it("T-ED-03 said once, on the grid: F2 and a double click are refused with `row-locked`", async () => {
  const h = await mount(({ id }) => id === "r1");
  press("r1", "F2");
  fireEvent.dblClick(cell("r1"));
  expect(h.session.beginEdit("r1", { columnId: "amount" }).ok).toBe(false);
  expect(h.seen.reasons).toEqual(["row-locked", "row-locked", "row-locked"]);
  expect(editor()).toBeNull();
  expect(cell("r1").getAttribute("aria-readonly")).toBe("true");
  press("r2", "F2");
  expect(editor()).not.toBeNull();
});

it("T-ED-03 with both options a row is locked when one of them says so", async () => {
  const h = await mount(
    ({ id }) => id === "r1",
    ({ id }) => id === "r2",
  );
  for (const id of ["r1", "r2"]) press(id, "F2");
  expect(h.seen.reasons).toEqual(["row-locked", "row-locked"]);
  expect(editor()).toBeNull();
});

it("T-ED-03 the option of the session alone works as before", async () => {
  const h = await mount(undefined, ({ id }) => id === "r2");
  press("r2", "F2");
  expect(h.seen.reasons).toEqual(["row-locked"]);
  press("r1", "F2");
  expect(editor()).not.toBeNull();
});

it("T-ED-14 a live patch that locks the row closes its editor, saves nothing and keeps the text", async () => {
  const h = await mount(({ locked }) => locked);
  press("r1", "F2");
  fireEvent.input(editor()!, { target: { value: "5" } });
  await h.lock("r1");
  expect(editor()).toBeNull();
  expect(h.save).not.toHaveBeenCalled();
  expect(h.session.isDirty("r1")).toBe(true);
  expect(document.querySelector(".bmesh-edit-status")!.textContent).toBe(
    "This item can no longer be edited",
  );
});

it("T-ED-14 a predicate that changes its mind is asked again before the save", async () => {
  const h = await mount(() => false);
  press("r1", "F2");
  fireEvent.input(editor()!, { target: { value: "5" } });
  h.again(() => true);
  expect(editor()).not.toBeNull(); // no row changed: nothing told the grid to look
  fireEvent.keyDown(editor()!, { key: "Enter" });
  await settle();
  expect(h.save).not.toHaveBeenCalled();
});

it("T-FD-13 a new function on each render: no request, no new grid or session, no cell drawn again", async () => {
  const h = await mount(() => false);
  const { requests, draws } = h.seen;
  for (let i = 0; i < 5; i++) h.again(({ id }) => id === "r1" && i === 4);
  await settle();
  expect(h.seen.requests).toBe(requests);
  expect(h.seen.draws).toBe(draws);
  expect(h.seen.apis.size).toBe(1);
  expect(h.seen.sessions.size).toBe(1);
  // The newest one is asked.
  press("r1", "F2");
  expect(h.seen.reasons).toEqual(["row-locked"]);
});

it("T-ED-03 paste, cut, Delete, typing and undo change nothing in a locked cell, and do in a free one", async () => {
  const h = await mount(({ id }) => id === "r1");
  const text = cell("r1").textContent;
  act(() => cell("r1").focus());
  for (const type of ["paste", "cut"]) fireEvent(cell("r1"), new Event(type, { bubbles: true }));
  for (const key of ["Delete", "Backspace", "7"]) fireEvent.keyDown(cell("r1"), { key });
  for (const key of ["v", "x", "z"]) {
    fireEvent.keyDown(cell("r1"), { key, ctrlKey: true });
    fireEvent.keyDown(cell("r1"), { key, metaKey: true });
  }
  await settle();
  expect(editor()).toBeNull();
  expect(h.save).not.toHaveBeenCalled();
  expect(h.session.isDirty("r1")).toBe(false);
  expect(cell("r1").textContent).toBe(text);
  press("r2", "7");
  expect(editor()!.value).toBe("7");
});

it("T-ED-03 a function that throws locks the row, and F2 says so", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const h = await mount(() => {
    throw new Error("of the app");
  });
  press("r1", "F2");
  expect(h.seen.reasons).toEqual(["row-locked"]);
  expect(editor()).toBeNull();
  expect(error).toHaveBeenCalledTimes(1);
  error.mockRestore();
});

it("T-ED-03 the lock holds under StrictMode, with the newest function", async () => {
  const strict = (app: ReactElement) => <StrictMode>{app}</StrictMode>;
  const h = await mount(({ id }) => id === "r1", undefined, strict);
  press("r1", "F2");
  expect(editor()).toBeNull();
  expect(cell("r1").getAttribute("aria-readonly")).toBe("true");
  h.again(({ id }) => id === "r2");
  press("r1", "F2");
  expect(editor()).not.toBeNull();
});
