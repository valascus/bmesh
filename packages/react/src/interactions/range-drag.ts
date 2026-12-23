/**
 * Dragging out a cell range (R-PRO-04, §8.13.1, E-159). A press on a cell starts it; from then on the
 * window is listened to, so that the release ends it wherever the pointer is. Once per frame. Scrolling at
 * the edge of the grid comes with `cellCopy()` (`edge-scroll.ts`): without it a range that is longer than
 * the drawn rows cannot be copied.
 */
import type { CellRef, GridApi } from "@bmesh/core";
import { frameClock } from "./delegated-events";
import type { FocusControllerRuntime } from "./focus-controller";
import { listen } from "./listen";

/** The pointer has to move this far before a press is a drag. */
const THRESHOLD_PX = 3;

export const createRangeDrag = <TRow>(
  api: GridApi<TRow>,
  focus: FocusControllerRuntime,
  /** The cell of an element of this grid; undefined when its row is not loaded. */
  cellAt: (target: EventTarget | null) => CellRef | undefined,
  /** The drag is over, however it ended. */
  ended: () => void,
) => {
  let press: PointerEvent | undefined;
  let last: PointerEvent;
  let anchor: CellRef;
  let end: CellRef;
  let isDragged: boolean;
  let frame: number | undefined;
  let unlisten: () => void;

  const stop = (): void => {
    if (!press) return;
    press = undefined;
    frameClock.cancel(frame!);
    unlisten();
    ended();
  };
  const step = (): void => {
    frameClock.cancel(frame!); // a release does not wait for it
    frame = undefined;
    const { clientX, clientY } = last;
    isDragged ||= Math.hypot(clientX - press!.clientX, clientY - press!.clientY) > THRESHOLD_PX;
    if (!isDragged) return;
    const at = api._dragAt?.(press, last) ?? last;
    const cell = cellAt(at.target as EventTarget | null);
    // A query change took the range away: the rows under the pointer are other ones.
    if (!api.getSnapshot().cellRanges?.length) return stop();
    if (cell) api.setCellRanges([{ anchor, focus: (end = cell) }]);
    if ("isScrolling" in at) frame = frameClock.request(step);
  };
  const hear = (event: PointerEvent): void => {
    // Another finger, or a pen, has nothing to do with it.
    if (event.pointerId !== press!.pointerId) return;
    last = event;
    if (event.type === "pointerup") {
      // What is under the pointer now: the wheel may have moved the rows.
      step();
      const isOver = !press;
      stop();
      if (!isOver) focus.moveTo({ kind: "cell", ...end }, { scroll: false });
    } else if (event.type === "pointermove" && event.buttons) frame ??= frameClock.request(step);
    // Cancelled, or released where nobody saw it.
    else stop();
  };

  return {
    isActive: (): boolean => press !== undefined,
    stop,
    /** A press: the range from `from` to `cell`. */
    start(from: CellRef, cell: CellRef, event: PointerEvent): void {
      stop();
      press = last = event;
      anchor = from;
      end = cell;
      isDragged = false;
      api.setCellRanges([{ anchor, focus: end }]);
      api._dragAt?.(event, event); // while the cell is in the document: it finds its viewport
      unlisten = listen(event.view ?? window, [
        ["pointermove", hear],
        ["pointerup", hear],
        ["pointercancel", hear],
        ["blur", stop],
        // The grid gets the key as well, and clears the range when its `escape` option says so.
        ["keydown", (key: KeyboardEvent) => void (key.key === "Escape" && stop()), true],
      ]);
    },
  };
};
