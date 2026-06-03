import { describe, expect, it, vi } from "vitest";
import type { GridApi, Selection } from "@hbfs-grid/core";
import {
  handleCellContextMenu,
  handleHeaderContextMenu,
  handleRowContextMenu,
} from "./context-menu-events";

interface Row {
  id: string;
}

const makeApi = (selection: Selection<Row>, notify: ReturnType<typeof vi.fn>) =>
  ({
    getSnapshot: () => ({ selection }),
    setSelection: vi.fn(),
    _notifyContextMenu: notify,
  }) as unknown as GridApi<Row>;

const rect = { x: 5, y: 7, width: 10, height: 12 };
const event = (preventDefault: () => void, stopPropagation: () => void = () => {}) =>
  ({
    clientX: 5,
    clientY: 7,
    currentTarget: { getBoundingClientRect: () => rect },
    preventDefault,
    stopPropagation,
  }) as unknown as React.MouseEvent<HTMLElement>;

describe("handleRowContextMenu", () => {
  it("selects an unselected row before emitting and calls preventDefault when a listener handled it", () => {
    const notify = vi.fn(() => true);
    const api = makeApi({ kind: "explicit", rowIds: new Set() }, notify);
    const preventDefault = vi.fn();
    handleRowContextMenu(api, "a", event(preventDefault));
    expect(api.setSelection).toHaveBeenCalledWith({
      kind: "explicit",
      rowIds: new Set(["a"]),
      rowAnchorId: "a",
    });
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
    const api = makeApi({ kind: "explicit", rowIds: new Set(["a"]) }, notify);
    handleRowContextMenu(
      api,
      "a",
      event(() => {}),
    );
    expect(api.setSelection).not.toHaveBeenCalled();
  });

  it("does not demote an all-matching selection that already includes the row", () => {
    const notify = vi.fn(() => false);
    const api = makeApi({ kind: "all-matching", scope: {}, excludedRowIds: new Set() }, notify);
    handleRowContextMenu(
      api,
      "a",
      event(() => {}),
    );
    expect(api.setSelection).not.toHaveBeenCalled();
  });
});

describe("handleCellContextMenu", () => {
  it("emits a cell payload, selects the unselected row, preventDefaults, and stops propagation", () => {
    const notify = vi.fn(() => true);
    const api = makeApi({ kind: "explicit", rowIds: new Set() }, notify);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    handleCellContextMenu(api, "a", "col1", event(preventDefault, stopPropagation));

    expect(api.setSelection).toHaveBeenCalledWith({
      kind: "explicit",
      rowIds: new Set(["a"]),
      rowAnchorId: "a",
    });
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
    const api = makeApi({ kind: "explicit", rowIds: new Set(["a"]) }, notify);
    handleCellContextMenu(
      api,
      "a",
      "col1",
      event(() => {}),
    );
    expect(api.setSelection).not.toHaveBeenCalled();
  });

  it("does not preventDefault when no listener handled the cell event but still stops propagation", () => {
    const notify = vi.fn(() => false);
    const api = makeApi({ kind: "explicit", rowIds: new Set(["a"]) }, notify);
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
    const api = makeApi({ kind: "explicit", rowIds: new Set() }, notify);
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
    expect(api.setSelection).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalled();
  });

  it("does not preventDefault when no listener handled the header event", () => {
    const notify = vi.fn(() => false);
    const api = makeApi({ kind: "explicit", rowIds: new Set() }, notify);
    const preventDefault = vi.fn();
    handleHeaderContextMenu(api, "col1", event(preventDefault));
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
