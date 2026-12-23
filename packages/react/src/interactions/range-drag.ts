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
  let anchor: CellRef | undefined;
  /** The last cell that the range was dragged to; undefined for a click. */
  let end: CellRef | undefined;
  let began: PointerEvent;
  let last: PointerEvent;
  let queryKey: string | undefined;
  let frame: number | undefined;
  let unlisten: () => void;

  const queryKeyNow = (): string | undefined =>
    (api.getSnapshot().queryState as { readonly viewQueryKey?: string }).viewQueryKey;

  const stop = (): void => {
    if (!anchor) return;
    anchor = undefined;
    frameClock.cancel(frame!);
    unlisten();
    ended();
  };
  const extendTo = (cell: CellRef): void => {
    // The rows under the pointer became other ones, or the range was cleared: it is not made again.
    if (queryKeyNow() !== queryKey || (end && !api.getSnapshot().cellRanges?.length)) stop();
    else api.setCellRanges([{ anchor: anchor!, focus: (end = cell) }]);
  };
  const step = (): void => {
    frameClock.cancel(frame!); // a release does not wait for it
    frame = undefined;
    const { clientX, clientY } = last;
    if (!end && Math.hypot(clientX - began.clientX, clientY - began.clientY) <= THRESHOLD_PX)
      return;
    const at = api._dragAt?.(began, last) ?? last;
    const cell = cellAt(at.target as EventTarget | null);
    if (cell) extendTo(cell);
    if (anchor && "isScrolling" in at) frame = frameClock.request(step);
  };

  return {
    isActive: (): boolean => anchor !== undefined,
    stop,
    /** A press on `cell`; a click there makes a range from `from` to it. */
    start(from: CellRef, cell: CellRef, press: PointerEvent): void {
      stop();
      anchor = from;
      end = undefined;
      began = last = press;
      queryKey = queryKeyNow();
      api._dragAt?.(press, press); // while the cell is in the document: it finds its viewport
      /** Another finger, or a pen, has nothing to do with it. */
      const own =
        (run: (event: PointerEvent) => void) =>
        (event: PointerEvent): void => {
          if (event.pointerId === press.pointerId) run(event);
        };
      unlisten = listen(press.view ?? window, [
        [
          "pointermove",
          own((event) => {
            // Released where nobody saw it.
            if (press.buttons && !event.buttons) return stop();
            last = event;
            frame ??= frameClock.request(step);
          }),
        ],
        [
          "pointerup",
          own((event) => {
            // What is under the pointer now: the wheel may have moved the rows.
            last = event;
            step();
            if (anchor && !end) extendTo(cell);
            const to = anchor && end;
            stop();
            if (to) focus.moveTo({ kind: "cell", ...to }, { scroll: false });
          }),
        ],
        ["pointercancel", own(stop)],
        ["blur", stop],
        // The grid gets the key as well, and clears the range when its `escape` option says so.
        ["keydown", (event: KeyboardEvent) => void (event.key === "Escape" && stop()), true],
      ]);
    },
  };
};
