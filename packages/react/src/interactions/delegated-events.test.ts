import type { GridApi } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import { attachDelegatedEvents } from "./delegated-events";
import { createGridInteractions } from "./use-grid-interactions";

describe("delegated events (Grid element)", () => {
  it("attaches one listener per event type and detaches all of them (INV-13)", () => {
    const grid = document.createElement("div");
    const add = vi.spyOn(grid, "addEventListener");
    const remove = vi.spyOn(grid, "removeEventListener");
    const noop = () => {};
    const detach = attachDelegatedEvents(grid, {
      pointerdown: noop,
      click: noop,
      dblclick: noop,
      contextmenu: noop,
      keydown: noop,
      copy: noop,
      paste: noop,
      focusin: noop,
      focusout: noop,
    });
    expect(add).toHaveBeenCalledTimes(9);
    detach();
    expect(remove).toHaveBeenCalledTimes(9);
  });

  it("the executor unsubscribes from the api and detaches the Grid element on unmount", () => {
    const unsubscribe = vi.fn();
    const api = {
      subscribe: vi.fn(() => unsubscribe),
      events: {
        groupExpansionChange: { subscribe: () => unsubscribe },
        cellRangesChange: { subscribe: () => unsubscribe },
      },
      getSnapshot: () => ({
        rows: [],
        rowIdByIndex: [],
        columnLayout: { visibleStart: [], visibleMain: [], visibleEnd: [] },
      }),
    } as unknown as GridApi<unknown>;
    const interactions = createGridInteractions(api, { current: {} });
    const grid = document.createElement("div");
    const remove = vi.spyOn(grid, "removeEventListener");
    interactions.attachGrid(grid);
    expect(api.subscribe).toHaveBeenCalledTimes(1);
    interactions.attachGrid(null);
    expect(unsubscribe).toHaveBeenCalledTimes(3);
    expect(remove.mock.calls.length).toBeGreaterThan(0);
    expect(interactions.focus.grid()).toBeNull();
  });
});
