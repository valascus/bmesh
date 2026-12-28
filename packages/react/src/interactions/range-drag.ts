/**
 * Dragging out a cell range (R-PRO-04, §8.13.1, E-159). A press on a cell starts it; from then on the
 * window is listened to, so that the release ends it wherever the pointer is. Once per frame. Scrolling at
 * the edge of the grid comes with `cellCopy()` (`edge-scroll.ts`): without it a range that is longer than
 * the drawn rows cannot be copied.
 */
import type { CellRef } from "@bmesh/core";
import { rootsOf, type InternalGridApi } from "@bmesh/core/internal";
import { coalescePerFrame } from "./delegated-events";
import type { FocusControllerRuntime } from "./focus-controller";
import { listen } from "./listen";

/** The pointer has to move this far before a press is a drag. */
const THRESHOLD_PX = 3;

export const createRangeDrag = <TRow>(
  api: InternalGridApi<TRow>,
  focus: FocusControllerRuntime,
  /** The cell of an element of this grid; undefined when its row is not loaded. */
  cellAt: (target: EventTarget | null) => CellRef | undefined,
  /** The drag is over, however it ended. */
  ended: () => void,
) => {
  let press: PointerEvent | undefined;
  let anchor: CellRef;
  let end: CellRef;
  let isDragged: boolean;
  let unlisten: () => void;

  const stop = (): void => {
    if (!press) return;
    press = undefined;
    api._dragRange?.(false);
    follow.cancel();
    unlisten();
    ended();
  };
  /** Moves the end of the range to the pointer. */
  const follow = coalescePerFrame<PointerEvent>((last) => {
    const { clientX, clientY } = last;
    isDragged ||= Math.hypot(clientX - press!.clientX, clientY - press!.clientY) > THRESHOLD_PX;
    if (!isDragged) return;
    const at = api._dragAt?.(press, last) ?? last;
    const [root] = rootsOf(focus.grid()!);
    // The window hears everything in a shadow root as its host.
    const isHidden = at === last && "host" in root;
    const cell = cellAt(
      isHidden ? root.elementFromPoint(clientX, clientY) : (at.target as EventTarget | null),
    );
    // A query change took the range away: the rows under the pointer are other ones.
    if (!api.getSnapshot().cellRanges?.length) return stop();
    if (cell) api.setCellRanges([{ anchor, focus: (end = cell) }]);
    if ("isScrolling" in at) follow(last);
  });
  const hear = (event: PointerEvent): void => {
    // Another finger, or a pen, has nothing to do with it.
    if (event.pointerId !== press!.pointerId) return;
    if (event.type === "pointerup") {
      // What is under the pointer now: the wheel may have moved the rows.
      follow(event);
      follow.flush();
      const isOver = !press;
      stop();
      if (!isOver) focus.moveTo({ kind: "cell", ...end }, { scroll: false });
    } else if (event.type === "pointermove" && event.buttons) follow(event);
    // Cancelled, or released where nobody saw it.
    else stop();
  };

  return {
    isActive: (): boolean => press !== undefined,
    stop,
    /** A press: the range from `from` to `cell`. */
    start(from: CellRef, cell: CellRef, event: PointerEvent): void {
      stop();
      press = event;
      api._dragRange?.(true);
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
