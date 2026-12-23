import { Sel } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import type { GridApi, InteractionOptions, Selection } from "@bmesh/core";
import { initGridOptions } from "../hooks/grid-options";
import {
  handleCellContextMenu,
  handleHeaderContextMenu,
  handleRowContextMenu,
} from "./context-menu-events";

interface Row {
  id: string;
}

const rect = { x: 5, y: 7, width: 10, height: 12 };
const event = (preventDefault: () => void, stopPropagation: () => void = () => {}) =>
  ({
    clientX: 5,
    clientY: 7,
    currentTarget: { getBoundingClientRect: () => rect },
    preventDefault,
    stopPropagation,
  }) as unknown as React.MouseEvent<HTMLElement>;

const makeApi = (
  selection: Selection<Row>,
  notify: ReturnType<typeof vi.fn>,
  interaction?: InteractionOptions<Row>,
) => {
  const api = {
    isRowSelected: (rowId: string) => Sel.isSelected(selection, rowId, null),
    selectRows: vi.fn(),
    getRow: (id: string) => ({ id }),
    _notifyContextMenu: notify,
  } as unknown as GridApi<Row>;
  if (interaction) initGridOptions(api, { interaction } as never);
  return api;
};
const selecting = { contextMenuSelection: "select-if-unselected" } as const;

describe("contextMenuSelection", () => {
  const press = {
    row: (api: GridApi<Row>) =>
      handleRowContextMenu(
        api,
        "a",
        event(() => {}),
      ),
    cell: (api: GridApi<Row>) =>
      handleCellContextMenu(
        api,
        "a",
        "col1",
        event(() => {}),
      ),
  };
  for (const [name, handle] of Object.entries(press)) {
    it(`D-22 a right-click on a ${name} keeps the selection, unless the option says otherwise`, () => {
      for (const interaction of [undefined, {}, { contextMenuSelection: "preserve" } as const]) {
        const notify = vi.fn(() => true);
        const api = makeApi(Sel.fromIds(["b", "c"]), notify, interaction);
        handle(api);
        expect(api.selectRows).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledTimes(1);
      }
    });

    it(`does not select a ${name} that the app locks out`, () => {
      const isRowSelectable = (row: Row) => row.id !== "a";
      const api = makeApi(Sel.fromIds([]), vi.fn(), { ...selecting, isRowSelectable });
      handle(api);
      expect(api.selectRows).not.toHaveBeenCalled();
    });
  }
});

describe("handleRowContextMenu", () => {
  it("with `select-if-unselected` selects an unselected row before emitting, and calls preventDefault when a listener handled it", () => {
    const notify = vi.fn(() => true);
    const api = makeApi(Sel.fromIds([]), notify, selecting);
    const preventDefault = vi.fn();
    handleRowContextMenu(api, "a", event(preventDefault));
    expect(api.selectRows).toHaveBeenCalledWith(["a"], { replace: true });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "row",
        rowId: "a",
        anchor: expect.objectContaining({ x: 5 }),
      }),
    );
    expect(preventDefault).toHaveBeenCalled();
  });

  it("does not re-select a row already in an explicit selection", () => {
    const notify = vi.fn(() => false);
    const api = makeApi(Sel.fromIds(["a"]), notify, selecting);
    handleRowContextMenu(
      api,
      "a",
      event(() => {}),
    );
    expect(api.selectRows).not.toHaveBeenCalled();
  });

  it("does not demote an all-matching selection that already includes the row", () => {
    const notify = vi.fn(() => false);
    const api = makeApi(Sel.selectAll(Sel.empty({}, [])), notify, selecting);
    handleRowContextMenu(
      api,
      "a",
      event(() => {}),
    );
    expect(api.selectRows).not.toHaveBeenCalled();
  });
});

describe("handleCellContextMenu", () => {
  it("with `select-if-unselected` emits a cell payload, selects the unselected row, preventDefaults, and stops propagation", () => {
    const notify = vi.fn(() => true);
    const api = makeApi(Sel.fromIds([]), notify, selecting);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    handleCellContextMenu(api, "a", "col1", event(preventDefault, stopPropagation));

    expect(api.selectRows).toHaveBeenCalledWith(["a"], { replace: true });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "cell",
        rowId: "a",
        columnId: "col1",
        anchor: expect.objectContaining({ x: 5, y: 7, width: 10, height: 12 }),
      }),
    );
    expect(preventDefault).toHaveBeenCalled();
    // A cell target always stops propagation so the row handler does not also fire.
    expect(stopPropagation).toHaveBeenCalled();
  });

  it("does not re-select a row already in the explicit selection", () => {
    const notify = vi.fn(() => false);
    const api = makeApi(Sel.fromIds(["a"]), notify, selecting);
    handleCellContextMenu(
      api,
      "a",
      "col1",
      event(() => {}),
    );
    expect(api.selectRows).not.toHaveBeenCalled();
  });

  it("does not preventDefault when no listener handled the cell event but still stops propagation", () => {
    const notify = vi.fn(() => false);
    const api = makeApi(Sel.fromIds(["a"]), notify, selecting);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    handleCellContextMenu(api, "a", "col1", event(preventDefault, stopPropagation));
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalled();
  });
});

describe("handleHeaderContextMenu", () => {
  it("emits a header payload with the anchor and preventDefaults when handled", () => {
    const notify = vi.fn(() => true);
    const api = makeApi(Sel.fromIds([]), notify);
    const preventDefault = vi.fn();
    handleHeaderContextMenu(api, "col1", event(preventDefault));

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "header",
        columnId: "col1",
        anchor: expect.objectContaining({ x: 5, y: 7, width: 10, height: 12 }),
      }),
    );
    // A header context menu never mutates selection.
    expect(api.selectRows).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalled();
  });

  it("does not preventDefault when no listener handled the header event", () => {
    const notify = vi.fn(() => false);
    const api = makeApi(Sel.fromIds([]), notify);
    const preventDefault = vi.fn();
    handleHeaderContextMenu(api, "col1", event(preventDefault));
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
