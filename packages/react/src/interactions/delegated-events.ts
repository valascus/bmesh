/**
 * Delegated listeners on the Grid element (master plan §6.3, §8.20, D-5): one set per grid for
 * pointer, click, dblclick, contextmenu, keydown, copy, paste and focusin/out, shared by the
 * header and body. What follows a press is in `range-drag.ts`: that listens to the document.
 */

import { listen } from "./listen";

export interface DelegatedHandlers {
  readonly pointerdown?: (event: PointerEvent) => void;
  readonly click?: (event: MouseEvent) => void;
  readonly dblclick?: (event: MouseEvent) => void;
  readonly contextmenu?: (event: MouseEvent) => void;
  readonly keydown?: (event: KeyboardEvent) => void;
  readonly copy?: (event: ClipboardEvent) => void;
  readonly paste?: (event: ClipboardEvent) => void;
  readonly focusin?: (event: FocusEvent) => void;
  readonly focusout?: (event: FocusEvent) => void;
}

export interface FrameClock {
  request(cb: () => void): number;
  cancel(handle: number): void;
}

/** Animation frames, or a timer where there are none. */
export const frameClock: FrameClock = {
  request: (cb) =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(cb)
      : (setTimeout(cb, 16) as unknown as number),
  cancel: (handle) =>
    typeof cancelAnimationFrame === "function"
      ? cancelAnimationFrame(handle)
      : clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
};

/** Coalesces calls to one per frame with the latest argument; `flush` runs a pending call now. */
export const coalescePerFrame = <T>(
  fn: (value: T) => void,
  clock: FrameClock = frameClock,
): { (value: T): void; flush(): void; cancel(): void } => {
  let pending: { value: T } | undefined;
  let handle: number | undefined;
  const run = (): void => {
    handle = undefined;
    const next = pending;
    pending = undefined;
    if (next !== undefined) fn(next.value);
  };
  const call = (value: T): void => {
    pending = { value };
    if (handle === undefined) handle = clock.request(run);
  };
  call.flush = (): void => {
    if (handle !== undefined) clock.cancel(handle);
    run();
  };
  call.cancel = (): void => {
    if (handle !== undefined) clock.cancel(handle);
    handle = undefined;
    pending = undefined;
  };
  return call;
};

/** Attaches the listeners; returns the detach. */
export const attachDelegatedEvents = (
  grid: HTMLElement,
  handlers: DelegatedHandlers,
): (() => void) => listen(grid, Object.entries(handlers));
