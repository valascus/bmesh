/**
 * Long-press context menu for coarse pointers (R-NFR-09, T-CP-10): a touch or pen press held for
 * 500 ms on the Grid dispatches a synthetic `contextmenu` on the target; the context-menu handler
 * (stream (c)) opens the menu exactly as for a right-click. A press that moves, lifts early or is
 * cancelled does nothing; a native `contextmenu` (Android) cancels the synthetic one so the menu
 * never opens twice. The click that ends a long press is swallowed.
 */
import { useEffect, type RefObject } from "react";
import { CAPTURE_PASSIVE, listen } from "./listen";

export const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;

export interface LongPressOptions {
  readonly delayMs?: number;
}

export const attachLongPress = (
  grid: HTMLElement,
  options: LongPressOptions = {},
): (() => void) => {
  const delayMs = options.delayMs ?? LONG_PRESS_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let press: PointerEvent | undefined;
  let swallowClickUntil = 0;

  const cancel = (): void => {
    clearTimeout(timer);
    press = undefined;
  };

  const onDown = (event: PointerEvent): void => {
    const { clientX, clientY, pointerType, target } = event;
    if (pointerType === "mouse" || !(target instanceof Element)) return;
    cancel();
    press = event;
    timer = setTimeout(() => {
      cancel();
      if (!target.isConnected) return;
      swallowClickUntil = Date.now() + 700;
      target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 2,
          clientX,
          clientY,
          view: grid.ownerDocument.defaultView,
        }),
      );
    }, delayMs);
  };
  const onMove = ({ clientX, clientY }: PointerEvent): void => {
    if (press && Math.hypot(clientX - press.clientX, clientY - press.clientY) > MOVE_TOLERANCE_PX)
      cancel();
  };
  /** The browser opened a menu itself (Android). */
  const onNativeContextMenu = (event: Event): void => {
    if (event.isTrusted) cancel();
  };
  const onClick = (event: Event): void => {
    if (Date.now() > swallowClickUntil) return;
    swallowClickUntil = 0;
    event.stopPropagation();
    event.preventDefault();
  };

  const stopListening = listen(grid, [
    ["pointerdown", onDown, true],
    ["pointermove", onMove, true],
    ["pointerup", cancel, true],
    ["pointercancel", cancel, true],
    ["scroll", cancel, CAPTURE_PASSIVE],
    ["contextmenu", onNativeContextMenu, true],
    ["click", onClick, true],
  ]);
  return () => {
    cancel();
    stopListening();
  };
};

/** Mounts the long-press handler on the Grid element (timers cleaned on unmount, INV-13). */
export const useLongPressContextMenu = (gridRef: RefObject<HTMLElement | null>): void => {
  useEffect(() => {
    const grid = gridRef.current;
    if (grid === null) return undefined;
    return attachLongPress(grid);
  }, [gridRef]);
};
