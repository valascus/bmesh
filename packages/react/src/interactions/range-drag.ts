/**
 * Dragging out a cell range (R-PRO-04, §8.13.1, E-159). A press on a cell starts it; from then on the
 * window is listened to, so that a pointer outside of the grid still moves the range and its release
 * ends it. Near an edge of the viewport the rows and columns scroll by, at most 20 rows a second: slow
 * enough for the grid to read them as for any other scroll (reason `window`). Once per frame.
 */
import type { CellRef } from "@bmesh/core";
import { frameClock } from "./delegated-events";
import { listen } from "./listen";

/** This near to an edge the view scrolls; the nearer, the faster. */
const EDGE_PX = 24;
const MAX_ROWS_PER_SECOND = 20;
/** The pointer has to move this far before a press is a drag. */
const THRESHOLD_PX = 3;
/** After a frame that took longer the view does not jump. */
const MAX_FRAME_MS = 100;

/** The pointer, and the element under it. */
type Point = Pick<MouseEvent, "clientX" | "clientY"> & { readonly target: EventTarget | null };

export interface RangeDragDeps {
  grid(): HTMLElement | null;
  scroller(): HTMLElement | null | undefined;
  rowHeight(): number;
  /** The cell that an element of the grid belongs to; undefined when its row is not loaded. */
  cellOf(element: EventTarget | null): CellRef | undefined;
  /** The range ends at this cell now. */
  extend(anchor: CellRef, cell: CellRef): void;
  /** Before the columns scroll: the focused cell may leave the document. */
  beforeScrollX(): void;
  /** The drag is over, however it ended. */
  ended(): void;
  /** The pointer was released, anywhere: the range that it leaves. */
  release(anchor: CellRef, end: CellRef): void;
}

/** From -1 to 1: how fast to scroll towards the edge that `at` is near to, or past. */
const pull = (at: number, began: number, from: number, to: number): number => {
  // Only towards an edge that the pointer went to: a drag along the last row does not scroll.
  if (at < began - THRESHOLD_PX) return -Math.min(1, Math.max(0, (from - at) / EDGE_PX + 1));
  if (at > began + THRESHOLD_PX) return Math.min(1, Math.max(0, (at - to) / EDGE_PX + 1));
  return 0;
};
const within = (at: number, from: number, to: number): number =>
  Math.max(from + 1, Math.min(at, to - 2));

export const createRangeDrag = (deps: RangeDragDeps) => {
  let press:
    | {
        readonly anchor: CellRef;
        /** The last cell that the range was dragged to; undefined for a click. */
        end?: CellRef;
      }
    | undefined;
  let clicked: CellRef;
  let began: Point;
  let last: Point;
  /** The cell of `last`, when the caller knows it: a portal of a cell is outside of the grid. */
  let over: CellRef | undefined;
  let frame: number | undefined;
  let frameAt = 0;
  /** Parts of a pixel: some browsers scroll by whole ones. */
  const rest = { scrollLeft: 0, scrollTop: 0 };
  let unlisten: (() => void) | undefined;

  const stop = (): void => {
    if (!press) return;
    press = undefined;
    if (frame !== undefined) frameClock.cancel(frame);
    frame = undefined;
    unlisten?.();
    unlisten = undefined;
    deps.ended();
  };

  /** Moves the end of the range to the pointer; near to an edge again in the next frame. */
  const step = (): void => {
    frame = undefined;
    const now = performance.now();
    const isMoved = Math.hypot(last.clientX - began.clientX, last.clientY - began.clientY);
    if (!press || (!press.end && isMoved <= THRESHOLD_PX)) return;
    const { target } = last;
    let cell =
      over ?? (deps.grid()?.contains(target as Node | null) ? deps.cellOf(target) : undefined);
    const scroller = deps.scroller();
    if (scroller) {
      // The page can cut the grid off: then the edge of the window is the one the pointer gets to.
      const { ownerDocument } = scroller;
      const { clientWidth, clientHeight } = ownerDocument.documentElement;
      const box = scroller.getBoundingClientRect();
      const [left, top] = [Math.max(0, box.left), Math.max(0, box.top)];
      const right = Math.min(clientWidth || Infinity, box.left + scroller.clientWidth);
      const bottom = Math.min(clientHeight || Infinity, box.top + scroller.clientHeight);
      const x = pull(last.clientX, began.clientX, left, right);
      const y = pull(last.clientY, began.clientY, top, bottom);
      if (x || y) {
        const pixels =
          (Math.min(MAX_FRAME_MS, now - frameAt) / 1000) * MAX_ROWS_PER_SECOND * deps.rowHeight();
        const scroll = (side: "scrollLeft" | "scrollTop", by: number): void => {
          rest[side] += by * pixels;
          const whole = Math.trunc(rest[side]);
          rest[side] -= whole;
          if (whole) scroller[side] += whole;
        };
        if (x) deps.beforeScrollX();
        scroll("scrollLeft", x);
        scroll("scrollTop", y);
        cell = undefined; // the pointer may be still, and other cells come under it
        frame = frameClock.request(step);
      }
      // Next to the pointer, when that is outside.
      cell ??= deps.cellOf(
        ownerDocument.elementFromPoint?.(
          within(last.clientX, left, right),
          within(last.clientY, top, bottom),
        ) ?? null,
      );
    }
    frameAt = now;
    if (!cell) return;
    press.end = cell;
    deps.extend(press.anchor, cell);
  };

  const move = (event: Point, cell?: CellRef): void => {
    if (event === last) return; // the window hears what a portal has told already
    last = event;
    over = cell;
    if (!press || frame !== undefined) return;
    frameAt = performance.now();
    frame = frameClock.request(step);
  };
  const up = (): void => {
    if (frame !== undefined) {
      frameClock.cancel(frame);
      step();
    }
    const released = press;
    stop();
    if (released) deps.release(released.anchor, released.end ?? clicked);
  };

  return {
    isActive: (): boolean => press !== undefined,
    /** `end`: where the range ends when it is only a click. */
    start(anchor: CellRef, event: Point, end = anchor): void {
      stop();
      press = { anchor };
      clicked = end;
      began = last = event;
      const page = deps.grid()?.ownerDocument.defaultView;
      if (!page) return;
      unlisten = listen(page, [
        ["pointermove", (event: PointerEvent) => move(event)],
        ["pointerup", up],
        ["pointercancel", stop],
        ["blur", stop],
        // The grid gets the key as well, and clears the range when its `escape` option says so.
        ["keydown", (event: KeyboardEvent) => void (event.key === "Escape" && stop()), true],
      ]);
    },
    move,
    up,
    stop,
  };
};
