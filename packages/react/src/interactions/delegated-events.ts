/**
 * Delegated listeners on the Grid element (master plan §6.3, §8.20, D-5): one set per grid for
 * pointer, click, dblclick, contextmenu, keydown, copy, paste and focusin/out, shared by the
 * header and body. Pointermove during a drag is coalesced to one call per frame (PF-DRAG ≤ 1
 * commit/frame).
 */

export interface DelegatedHandlers {
  readonly pointerdown?: (event: PointerEvent) => void;
  /** Coalesced: called at most once per animation frame with the latest event. */
  readonly pointermove?: (event: PointerEvent) => void;
  readonly pointerup?: (event: PointerEvent) => void;
  readonly pointercancel?: (event: PointerEvent) => void;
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

const defaultFrameClock = (): FrameClock => ({
  request: (cb) =>
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(cb)
      : (setTimeout(cb, 16) as unknown as number),
  cancel: (handle) =>
    typeof cancelAnimationFrame === "function"
      ? cancelAnimationFrame(handle)
      : clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
});

/** Coalesces calls to one per frame with the latest argument; `flush` runs a pending call now. */
export const coalescePerFrame = <T>(
  fn: (value: T) => void,
  clock: FrameClock = defaultFrameClock(),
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
  clock?: FrameClock,
): (() => void) => {
  const move = handlers.pointermove
    ? coalescePerFrame<PointerEvent>(handlers.pointermove, clock)
    : undefined;
  const entries: [string, EventListener][] = [];
  const on = <E extends Event>(type: string, listener: ((event: E) => void) | undefined): void => {
    if (listener === undefined) return;
    const wrapped = listener as unknown as EventListener;
    grid.addEventListener(type, wrapped);
    entries.push([type, wrapped]);
  };
  on("pointerdown", handlers.pointerdown);
  on("pointermove", move);
  on<PointerEvent>(
    "pointerup",
    handlers.pointerup &&
      ((event) => {
        move?.flush();
        handlers.pointerup?.(event);
      }),
  );
  on<PointerEvent>(
    "pointercancel",
    handlers.pointercancel &&
      ((event) => {
        move?.cancel();
        handlers.pointercancel?.(event);
      }),
  );
  on("click", handlers.click);
  on("dblclick", handlers.dblclick);
  on("contextmenu", handlers.contextmenu);
  on("keydown", handlers.keydown);
  on("copy", handlers.copy);
  on("paste", handlers.paste);
  on("focusin", handlers.focusin);
  on("focusout", handlers.focusout);
  return () => {
    move?.cancel();
    for (const [type, listener] of entries) grid.removeEventListener(type, listener);
  };
};
