/** @vitest-environment happy-dom */
/** The drag of a cell range at the edge of the viewport (R-PRO-04, §8.13.1, E-159). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CellRef } from "@bmesh/core";
import { createRangeDrag } from "./range-drag";

const ROW = 32;
const at = (rowId: string, columnId = "a"): CellRef => ({ rowId, columnId });
const pointer = (type: string, clientX: number, clientY: number): PointerEvent =>
  new MouseEvent(type, { clientX, clientY, bubbles: true }) as PointerEvent;

/** A viewport of 600 by 320 px at (100, 100) with rows of 32 px; the cell under a point is told by its row. */
const setup = () => {
  const grid = document.createElement("div");
  const scroller = document.createElement("div");
  grid.append(scroller);
  document.body.append(grid);
  Object.defineProperty(scroller, "clientWidth", { value: 600 });
  Object.defineProperty(scroller, "clientHeight", { value: 320 });
  scroller.getBoundingClientRect = () => ({ left: 100, top: 100 }) as DOMRect;
  const hits: [number, number][] = [];
  document.elementFromPoint = (x, y) => {
    hits.push([x, y]);
    const cell = document.createElement("i");
    cell.dataset.at = `r${Math.floor((y - 100 + scroller.scrollTop) / ROW)}`;
    return cell;
  };
  const extended: string[] = [];
  const released: string[] = [];
  const ended = vi.fn();
  const beforeScrollX = vi.fn();
  const drag = createRangeDrag({
    grid: () => grid,
    scroller: () => scroller,
    rowHeight: () => ROW,
    cellOf: (element) => {
      const row = (element as HTMLElement | null)?.dataset.at;
      return row === undefined ? undefined : at(row);
    },
    extend: (_, cell) => extended.push(cell.rowId),
    beforeScrollX,
    ended,
    release: (anchor, end) => released.push(`${anchor.rowId} ${end.rowId}`),
  });
  const to = (x: number, y: number) => {
    document.dispatchEvent(pointer("pointermove", x, y));
    vi.advanceTimersByTime(17);
  };
  return { grid, scroller, drag, extended, released, ended, beforeScrollX, hits, to };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("a drag at the edge", () => {
  it("T-EX-09 past the edge the rows go by at 20 a second and no faster, and the range grows", () => {
    const g = setup();
    g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
    g.to(300, 700);
    const from = g.scroller.scrollTop;
    vi.advanceTimersByTime(2000);
    const rows = (g.scroller.scrollTop - from) / ROW;
    expect(rows).toBeLessThanOrEqual(40);
    expect(rows).toBeGreaterThan(38);
    expect(Number(g.extended.at(-1)!.slice(1))).toBeGreaterThan(45);
    // Outside of the grid the cell at its edge counts.
    expect(g.hits.every(([x, y]) => x === 300 && y < 420)).toBe(true);
  });

  it("T-EX-09 slower inside of the 24 px, not at all before them, and it stops when the pointer goes back", () => {
    const g = setup();
    g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
    g.to(300, 395);
    vi.advanceTimersByTime(1000);
    expect(g.scroller.scrollTop).toBe(0);
    g.to(300, 402);
    vi.advanceTimersByTime(1000);
    const slow = g.scroller.scrollTop;
    expect(slow).toBeGreaterThan(4.5 * ROW); // 5 rows: parts of a pixel are not lost
    expect(slow).toBeLessThan(10 * ROW);
    g.to(300, 300);
    const rested = g.scroller.scrollTop;
    vi.advanceTimersByTime(1000);
    expect(g.scroller.scrollTop).toBe(rested);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-EX-09 a grid that the window cuts off scrolls at the edge of the window", () => {
    const g = setup();
    const { documentElement } = document;
    Object.defineProperty(documentElement, "clientHeight", { value: 300, configurable: true });
    try {
      g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
      g.to(300, 299);
      vi.advanceTimersByTime(500);
      expect(g.scroller.scrollTop).toBeGreaterThan(8 * ROW);
      expect(g.hits.every(([, y]) => y < 300)).toBe(true);
    } finally {
      delete (documentElement as { clientHeight?: number }).clientHeight;
    }
  });

  it("PF-DRAG moves are told once per frame, the last one; a release does not wait for the frame", () => {
    const g = setup();
    g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
    for (const y of [200, 240, 280]) document.dispatchEvent(pointer("pointermove", 300, y));
    expect(g.extended).toEqual([]);
    vi.advanceTimersByTime(17);
    expect(g.extended).toEqual(["r5"]);
    document.dispatchEvent(pointer("pointermove", 300, 320));
    document.dispatchEvent(pointer("pointerup", 300, 320));
    expect(g.extended).toEqual(["r5", "r6"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-EX-09 a long frame does not jump", () => {
    const g = setup();
    g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
    g.to(300, 700);
    const before = g.scroller.scrollTop;
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 60_000);
    vi.advanceTimersByTime(17);
    expect(g.scroller.scrollTop - before).toBeLessThanOrEqual(2 * ROW);
    vi.restoreAllMocks();
  });

  it("T-EX-09 a drag along the last row does not scroll", () => {
    const g = setup();
    g.drag.start(at("r9"), pointer("pointerdown", 300, 415));
    g.to(400, 417);
    vi.advanceTimersByTime(1000);
    expect(g.scroller.scrollTop).toBe(0);
    expect(g.extended).toEqual(["r9"]);
  });

  it("T-EX-09 sideways, with the focus kept; in rtl offsets are negative and nothing else differs", () => {
    for (const began of [500, -500]) {
      const g = setup();
      g.scroller.scrollLeft = began;
      g.drag.start(at("r2"), pointer("pointerdown", 400, 200));
      g.to(110, 200);
      vi.advanceTimersByTime(300);
      expect(g.scroller.scrollLeft).toBeLessThan(began);
      expect(g.beforeScrollX).toHaveBeenCalled();
      const left = g.scroller.scrollLeft;
      g.to(695, 200);
      vi.advanceTimersByTime(300);
      expect(g.scroller.scrollLeft).toBeGreaterThan(left);
      expect(g.scroller.scrollTop).toBe(0);
      g.drag.stop();
    }
  });
});

describe("the end of a drag", () => {
  const dragging = () => {
    const g = setup();
    g.drag.start(at("r2"), pointer("pointerdown", 300, 180));
    g.to(300, 700);
    vi.advanceTimersByTime(200);
    return g;
  };
  const isOver = (g: ReturnType<typeof setup>): void => {
    const { scrollTop } = g.scroller;
    const { length } = g.extended;
    g.to(300, 710);
    vi.advanceTimersByTime(1000);
    expect(g.scroller.scrollTop).toBe(scrollTop);
    expect(g.extended).toHaveLength(length);
    expect(vi.getTimerCount()).toBe(0);
    expect(g.drag.isActive()).toBe(false);
    expect(g.ended).toHaveBeenCalledTimes(1);
  };

  it("T-EX-09 released outside of the grid: it ends at the last cell", () => {
    const g = dragging();
    document.dispatchEvent(pointer("pointerup", 300, 900));
    expect(g.released).toEqual([`r2 ${g.extended.at(-1)}`]);
    isOver(g);
  });

  it.each<[string, () => unknown]>([
    ["Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["blur", () => window.dispatchEvent(new Event("blur"))],
    ["a cancelled pointer", () => document.dispatchEvent(pointer("pointercancel", 0, 0))],
  ])("T-EX-09 %s ends it, and nothing is released", (_, end) => {
    const g = dragging();
    end();
    document.dispatchEvent(pointer("pointerup", 300, 900));
    expect(g.released).toEqual([]);
    isOver(g);
  });

  it("T-EX-09 another key does not", () => {
    const g = dragging();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(g.drag.isActive()).toBe(true);
    g.drag.stop();
  });
});
