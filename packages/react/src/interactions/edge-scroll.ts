/**
 * A drag of a cell range near an edge of the grid, or outside of it (R-PRO-04, §8.13.1, E-159): the rows
 * and columns scroll by, at most 20 rows a second, slow enough for the grid to read them as for any other
 * scroll (reason `window`). Part of `cellCopy()`.
 */
import type { GridApi } from "@bmesh/core";
import { activeElementOf, rootsOf } from "@bmesh/core/internal";
import type { InternalGridApi } from "@bmesh/core/internal";

/** This near to an edge the view scrolls; the nearer, the faster. */
const EDGE_PX = 24;
const MAX_ROWS_PER_SECOND = 20;
/** Only towards an edge that the pointer went to: a drag along the last row does not scroll. */
const TOWARDS_PX = 3;
/** After a frame that took longer the view does not jump. */
const MAX_FRAME_MS = 100;

/** From -1 to 1: how fast to scroll towards the edge that `at` is near to, or past. */
const pull = (at: number, began: number, from: number, to: number): number => {
  if (at < began - TOWARDS_PX) return -Math.min(1, Math.max(0, (from - at) / EDGE_PX + 1));
  if (at > began + TOWARDS_PX) return Math.min(1, Math.max(0, (at - to) / EDGE_PX + 1));
  return 0;
};
const within = (at: number, from: number, to: number): number =>
  Math.max(from + 1, Math.min(at, to - 2));

type Point = Pick<PointerEvent, "clientX" | "clientY" | "target">;

/** `InternalGridApi._dragAt`: asked in each frame of a drag; scrolls, and tells what is at the pointer. */
export const edgeScroll = <TRow>(
  api: Pick<GridApi<TRow>, "getSnapshot">,
): NonNullable<InternalGridApi<TRow>["_dragAt"]> => {
  /** The press of the drag, and the viewport that it was in. */
  let press: unknown;
  let scroller: HTMLElement | null | undefined;
  /** When the view was scrolled last; undefined while it rests. */
  let scrolledAt: number | undefined;
  /** Parts of a pixel: some browsers scroll by whole ones. */
  const rest = { scrollLeft: 0, scrollTop: 0 };

  return (began, last) => {
    const from = began as Point;
    const at = last as Point;
    if (press !== began) {
      press = began;
      // At the press: its row may leave the document later.
      scroller = (from.target as Element | null)?.closest<HTMLElement>(".bmesh-viewport");
      scrolledAt = undefined;
    }
    if (!scroller) return undefined;
    const { clientWidth, clientHeight } = scroller.ownerDocument.documentElement;
    const box = scroller.getBoundingClientRect();
    // The page can cut the grid off: then the edge of the window is the one the pointer gets to.
    const [left, top] = [Math.max(0, box.left), Math.max(0, box.top)];
    const right = Math.min(clientWidth || Infinity, box.left + scroller.clientWidth);
    const bottom = Math.min(clientHeight || Infinity, box.top + scroller.clientHeight);
    const x = pull(at.clientX, from.clientX, left, right);
    const y = pull(at.clientY, from.clientY, top, bottom);
    const isScrolling = x !== 0 || y !== 0;
    const now = performance.now();
    if (isScrolling) {
      const seconds = Math.min(MAX_FRAME_MS, now - (scrolledAt ?? now)) / 1000;
      const pixels = seconds * MAX_ROWS_PER_SECOND * api.getSnapshot().viewport.rowHeight;
      for (const [side, by] of [
        ["scrollLeft", x],
        ["scrollTop", y],
      ] as const) {
        const all = rest[side] + by * pixels;
        const whole = Math.trunc(all);
        rest[side] = all - whole;
        // The focused cell can leave the column window: the scroller keeps the keys in the grid.
        if (side === "scrollLeft" && by && scroller.contains(activeElementOf(scroller)))
          scroller.focus({ preventScroll: true });
        if (whole) scroller[side] += whole;
      }
    }
    scrolledAt = isScrolling ? now : undefined;
    const isOver = !isScrolling && scroller.contains(at.target as Node | null);
    return {
      // Next to the pointer when that is outside; and it may be still while other cells come under it.
      target: isOver
        ? at.target
        : rootsOf(scroller)[0].elementFromPoint?.(
            within(at.clientX, left, right),
            within(at.clientY, top, bottom),
          ),
      ...(isScrolling && { isScrolling }),
    };
  };
};
