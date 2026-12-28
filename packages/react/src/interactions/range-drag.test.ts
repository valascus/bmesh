/** @vitest-environment happy-dom */
/** The drag of a cell range at the edge of the viewport (R-PRO-04, §8.13.1, E-159). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CellRef, GridApi, RangeSelection } from "@bmesh/core";
import { edgeScroll } from "./edge-scroll";
import type { FocusControllerRuntime } from "./focus-controller";
import { createRangeDrag } from "./range-drag";
import { internalOf } from "../internal-api";

const ROW = 32;
const at = (rowId: string, columnId = "a"): CellRef => ({ rowId, columnId });
const pointer = (type: string, clientX: number, clientY: number, init: object = {}): PointerEvent =>
  Object.assign(new MouseEvent(type, { clientX, clientY, bubbles: true, ...init }), {
    pointerId: 1,
    buttons: type === "pointerup" ? 0 : 1,
    ...init,
  }) as PointerEvent;

/** A viewport of 600 by 320 px at (100, 100) with rows of 32 px; the cell under a point is told by its row. */
const setup = (withEdge = true) => {
  const grid = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.className = "bmesh-viewport";
  grid.append(scroller);
  document.body.append(grid);
  Object.defineProperty(scroller, "clientWidth", { value: 600 });
  Object.defineProperty(scroller, "clientHeight", { value: 320 });
  scroller.getBoundingClientRect = () => ({ left: 100, top: 100 }) as DOMRect;
  const hits: [number, number][] = [];
  const cellUnder = (y: number): HTMLElement => {
    const cell = document.createElement("i");
    cell.dataset.at = `r${Math.floor((y - 100 + scroller.scrollTop) / ROW)}`;
    scroller.querySelector("i")?.remove();
    scroller.append(cell);
    return cell;
  };
  document.elementFromPoint = (x, y) => {
    hits.push([x, y]);
    return cellUnder(y);
  };
  const extended: string[] = [];
  const focused: string[] = [];
  const ended = vi.fn();
  const snapshot = {
    queryState: { kind: "success", viewQueryKey: "k" },
    viewport: { rowHeight: ROW },
    cellRanges: undefined as unknown,
  };
  const api = {
    getSnapshot: () => snapshot,
    setCellRanges(ranges: readonly RangeSelection[]) {
      snapshot.cellRanges = ranges;
      extended.push(ranges[0]!.focus.rowId);
    },
  } as unknown as GridApi<unknown>;
  if (withEdge) internalOf(api)._dragAt = edgeScroll(api);
  const focus = {
    grid: () => document.body,
    moveTo: ({ rowId }: CellRef) => focused.push(rowId),
  } as unknown as FocusControllerRuntime;
  const cellAt = (target: EventTarget | null): CellRef | undefined => {
    const row = (target as HTMLElement | null)?.dataset?.at;
    return row === undefined ? undefined : at(row);
  };
  const drag = createRangeDrag(internalOf(api), focus, cellAt, ended);
  const press = (rowId: string, x: number, y: number, init: object = {}) => {
    const event = pointer("pointerdown", x, y, init);
    cellUnder(y).dispatchEvent(event); // that is its target
    drag.start(at(rowId), at(rowId), event);
  };
  const send = (type: string, x: number, y: number, init: object = {}) =>
    (y > 100 && y < 420 && x > 100 && x < 700 ? cellUnder(y) : document).dispatchEvent(
      pointer(type, x, y, init),
    );
  const to = (x: number, y: number) => {
    send("pointermove", x, y);
    vi.advanceTimersByTime(17);
  };
  return { api, grid, scroller, drag, extended, focused, ended, hits, to, press, send, snapshot };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("a drag at the edge", () => {
  it("T-EX-30 the grid knows of the drag, however it ends: no change of the rows takes its range", () => {
    const g = setup();
    const told: boolean[] = [];
    internalOf(g.api)._dragRange = (isDragged) => void told.push(isDragged);
    for (const end of ["pointerup", "pointercancel"]) {
      g.press("r2", 300, 180);
      g.send(end, 300, 180);
    }
    expect(told).toEqual([true, false, true, false]);
  });

  it("T-EX-09 past the edge the rows go by at 20 a second and no faster, and the range grows", () => {
    const g = setup();
    g.press("r2", 300, 180);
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
    g.press("r2", 300, 180);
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

  it("T-EX-28 a release says itself where it is: the rows may have moved since the last move", () => {
    const g = setup();
    g.press("r2", 300, 180);
    g.to(300, 240);
    expect(g.extended.at(-1)).toBe("r4");
    g.scroller.scrollTop = 10 * ROW; // the wheel
    g.send("pointerup", 300, 240);
    expect(g.extended.at(-1)).toBe("r14");
    expect(g.focused).toEqual(["r14"]);
  });

  it("T-EX-09 a grid that the window cuts off scrolls at the edge of the window", () => {
    const g = setup();
    const { documentElement } = document;
    Object.defineProperty(documentElement, "clientHeight", { value: 300, configurable: true });
    try {
      g.press("r2", 300, 180);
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
    g.press("r2", 300, 180);
    for (const y of [200, 240, 280]) g.send("pointermove", 300, y);
    expect(g.extended).toEqual(["r2"]); // the press
    vi.advanceTimersByTime(17);
    expect(g.extended).toEqual(["r2", "r5"]);
    g.send("pointermove", 300, 310);
    g.send("pointerup", 300, 320);
    expect(g.extended).toEqual(["r2", "r5", "r6"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("T-EX-09 its upper edge is the one of the window, when the page has scrolled past it", () => {
    const g = setup();
    g.scroller.scrollTop = 100 * ROW;
    g.scroller.getBoundingClientRect = () => ({ left: 100, top: -200 }) as DOMRect;
    g.press("r2", 300, 180);
    g.to(300, 5);
    vi.advanceTimersByTime(500);
    expect(g.scroller.scrollTop).toBeLessThan(93 * ROW);
    expect(g.hits.every(([, y]) => y > 0)).toBe(true);
  });

  it("T-EX-09 a long frame does not jump", () => {
    const g = setup();
    g.press("r2", 300, 180);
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
    g.press("r9", 300, 415);
    g.to(400, 417);
    vi.advanceTimersByTime(1000);
    expect(g.scroller.scrollTop).toBe(0);
    expect(g.extended).toEqual(["r9", "r9"]);
  });

  it("T-EX-09 sideways, with the focus kept; in rtl offsets are negative and nothing else differs", () => {
    for (const began of [500, -500]) {
      const g = setup();
      g.scroller.scrollLeft = began;
      g.press("r2", 400, 200);
      const cell = g.scroller.appendChild(document.createElement("b"));
      cell.tabIndex = g.scroller.tabIndex = -1;
      cell.focus();
      g.to(110, 200);
      vi.advanceTimersByTime(300);
      expect(g.scroller.scrollLeft).toBeLessThan(began);
      expect(document.activeElement).toBe(g.scroller); // the cell of the focus can leave the document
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
    g.press("r2", 300, 180);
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
    expect(g.focused).toEqual([g.extended.at(-1)]);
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
    expect(g.focused).toEqual([]);
    isOver(g);
  });

  it("T-EX-09 another key does not", () => {
    const g = dragging();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    expect(g.drag.isActive()).toBe(true);
    g.drag.stop();
  });
});
