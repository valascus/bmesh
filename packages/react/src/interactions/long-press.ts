/**
 * Long-press context menu for coarse pointers (R-NFR-09, T-CP-10): a touch or pen press held for
 * 500 ms on the Grid dispatches a synthetic `contextmenu` on the target; the context-menu handler
 * (stream (c)) opens the menu exactly as for a right-click. A press that moves, lifts early or is
 * cancelled does nothing; a native `contextmenu` (Android) cancels the synthetic one so the menu
 * never opens twice. The click that ends a long press is swallowed.
 */
import { useEffect, type RefObject } from "react";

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
  let start: { x: number; y: number; target: Element } | undefined;
  let nativeContextMenu = false;
  let swallowClickUntil = 0;
  const win = grid.ownerDocument.defaultView;

  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    start = undefined;
  };

  const onDown = (event: Event): void => {
    const e = event as PointerEvent;
    if (e.pointerType === "mouse" || !(e.target instanceof Element)) return;
    cancel();
    nativeContextMenu = false;
    const origin = { x: e.clientX, y: e.clientY, target: e.target };
    start = origin;
    timer = setTimeout(() => {
      timer = undefined;
      start = undefined;
      if (nativeContextMenu || !origin.target.isConnected) return;
      swallowClickUntil = Date.now() + 700;
      origin.target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 2,
          clientX: origin.x,
          clientY: origin.y,
          ...(win !== null ? { view: win } : {}),
        }),
      );
    }, delayMs);
  };
  const onMove = (event: Event): void => {
    if (start === undefined) return;
    const e = event as PointerEvent;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_TOLERANCE_PX) cancel();
  };
  const onNativeContextMenu = (event: Event): void => {
    if (event.isTrusted) nativeContextMenu = true;
  };
  const onClick = (event: Event): void => {
    if (Date.now() > swallowClickUntil) return;
    swallowClickUntil = 0;
    event.stopPropagation();
    event.preventDefault();
  };

  grid.addEventListener("pointerdown", onDown, true);
  grid.addEventListener("pointermove", onMove, true);
  grid.addEventListener("pointerup", cancel, true);
  grid.addEventListener("pointercancel", cancel, true);
  grid.addEventListener("scroll", cancel, { capture: true, passive: true });
  grid.addEventListener("contextmenu", onNativeContextMenu, true);
  grid.addEventListener("click", onClick, true);
  return () => {
    cancel();
    grid.removeEventListener("pointerdown", onDown, true);
    grid.removeEventListener("pointermove", onMove, true);
    grid.removeEventListener("pointerup", cancel, true);
    grid.removeEventListener("pointercancel", cancel, true);
    grid.removeEventListener("scroll", cancel, true);
    grid.removeEventListener("contextmenu", onNativeContextMenu, true);
    grid.removeEventListener("click", onClick, true);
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
