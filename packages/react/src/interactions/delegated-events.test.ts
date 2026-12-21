import type { GridApi } from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";
import { attachDelegatedEvents, coalescePerFrame, type FrameClock } from "./delegated-events";
import { createGridInteractions } from "./use-grid-interactions";

const manualClock = () => {
  const frames = new Map<number, () => void>();
  let next = 1;
  const clock: FrameClock = {
    request: (cb) => {
      frames.set(next, cb);
      return next++;
    },
    cancel: (handle) => void frames.delete(handle),
  };
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb();
  };
  return { clock, flush, pending: () => frames.size };
};

describe("delegated events (Grid element)", () => {
  it("PF-DRAG coalesces pointermove to one call per frame with the latest event", () => {
    const { clock, flush } = manualClock();
    const calls: number[] = [];
    const move = coalescePerFrame<number>((value) => calls.push(value), clock);
    move(1);
    move(2);
    move(3);
    expect(calls).toEqual([]);
    flush();
    expect(calls).toEqual([3]);
    move(4);
    move.flush();
    expect(calls).toEqual([3, 4]);
  });

  it("attaches one listener per event type and detaches all of them (INV-13)", () => {
    const grid = document.createElement("div");
    const add = vi.spyOn(grid, "addEventListener");
    const remove = vi.spyOn(grid, "removeEventListener");
    const { clock, pending } = manualClock();
    const noop = () => {};
    const detach = attachDelegatedEvents(
      grid,
      {
        pointerdown: noop,
        pointermove: noop,
        pointerup: noop,
        pointercancel: noop,
        click: noop,
        dblclick: noop,
        contextmenu: noop,
        keydown: noop,
        copy: noop,
        paste: noop,
        focusin: noop,
        focusout: noop,
      },
      clock,
    );
    expect(add).toHaveBeenCalledTimes(12);
    grid.dispatchEvent(new Event("pointermove"));
    expect(pending()).toBe(1);
    detach();
    expect(remove).toHaveBeenCalledTimes(12);
    expect(pending()).toBe(0);
  });

  it("the executor unsubscribes from the api and detaches the Grid element on unmount", () => {
    const unsubscribe = vi.fn();
    const api = {
      subscribe: vi.fn(() => unsubscribe),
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
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls.length).toBeGreaterThan(0);
    expect(interactions.focus.grid()).toBeNull();
  });
});
