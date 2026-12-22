import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachedEditSeamsOf,
  createGrid,
  editSeamsOf,
  InMemoryAdapter,
  interactionOf,
  type EditController,
  type GridApi,
} from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal } from "../hooks/test-adapters";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  name: string;
  amount: number;
}
const getRowId = (item: Item): string => item.id;

beforeEach(() => {
  // happy-dom has no layout: a window of rows needs a viewport with a size.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A mounted grid with an editable and a read-only column, and what happened in it. */
const mount = async () => {
  const adapter = new InMemoryAdapter<Item>({
    rows: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, name: `Item ${i}`, amount: i })),
    columns: [
      { id: "name", field: "name", type: "string", editable: true },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId,
  });
  const api = createGrid<Item>({ adapter, getRowId, enabled: false });
  const log: string[] = [];
  const { events } = interactionOf(api);
  events.openRow.subscribe((e) => log.push(`open ${e.rowId}`));
  events.rowDoubleClick.subscribe((e) => log.push(`double-click ${e.rowId}/${e.columnId}`));
  events.editRejected.subscribe((e) => log.push(`rejected ${e.reason}`));
  render(<BMesh api={api} aria-label="Items" />);
  await act(async () => {
    api.start();
    await settleReal();
  });
  return { api, log };
};

const attach = (api: GridApi<Item>, log: string[]) => {
  const controller: EditController<Item> = {
    canEdit: () => true,
    activate: (rowId, columnId, trigger) => {
      log.push(`edit ${rowId}/${columnId} ${trigger}`);
      return true;
    },
    bind: () => {
      throw new Error("not used");
    },
  };
  const attached = editSeamsOf(api).attachEditController(controller);
  if (!attached.ok) throw new Error(attached.error.message);
  return attached.value;
};

const cell = (rowId: string, columnId: string): HTMLElement =>
  document.querySelector<HTMLElement>(
    `.bmesh-viewport [data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`,
  )!;
const press = async (rowId: string, columnId: string, key: string): Promise<void> => {
  await act(async () => {
    cell(rowId, columnId).focus();
    await settleReal(20);
  });
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key, bubbles: true, cancelable: true });
  });
};
const doubleClick = (rowId: string, columnId: string) =>
  act(async () => {
    fireEvent.doubleClick(cell(rowId, columnId));
  });

describe("editing from the grid (§7.16)", () => {
  it("without an editing package Enter and double-click open the row, and nothing is attached", async () => {
    const { api, log } = await mount();
    await press("r1", "name", "F2");
    await press("r1", "name", "Enter");
    await doubleClick("r2", "name");
    expect(log).toEqual(["open r1", "double-click r2/name"]);
    expect(attachedEditSeamsOf(api)).toBeUndefined();
  });

  it("a controller attached after the grid is on screen gets Enter, F2 and double-click", async () => {
    const { api, log } = await mount();
    const detach = attach(api, log);
    await press("r1", "name", "Enter");
    await press("r1", "name", "F2");
    await doubleClick("r2", "name");
    await doubleClick("r2", "amount"); // read-only
    expect(log).toEqual([
      "edit r1/name enter",
      "edit r1/name f2",
      "edit r2/name dblclick",
      "double-click r2/amount",
    ]);

    log.length = 0;
    detach();
    await press("r1", "name", "Enter");
    expect(log).toEqual(["open r1"]);
  });

  it("an open editor keeps the grid's keys to itself", async () => {
    const { api, log } = await mount();
    attach(api, log);
    editSeamsOf(api).setCellEditState("r1", "name", { phase: "editing", token: 1 });
    await press("r1", "name", "Enter");
    await press("r1", "name", "ArrowDown");
    expect(log).toEqual([]);
    expect(api.getSnapshot().focusedCell).toEqual({ rowId: "r1", columnId: "name" });
  });
});
