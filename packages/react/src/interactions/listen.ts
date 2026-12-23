type Listener = readonly [
  type: string,
  listener: ((event: never) => void) | undefined,
  options?: boolean | AddEventListenerOptions,
];

/** Adds the listeners that are given; the returned function removes them again. */
export const listen = (target: EventTarget, listeners: readonly Listener[]): (() => void) => {
  const each = (method: "addEventListener" | "removeEventListener"): void => {
    for (const [type, listener, options] of listeners) {
      if (listener !== undefined) target[method](type, listener as EventListener, options);
    }
  };
  each("addEventListener");
  return () => each("removeEventListener");
};

/** Sees events before the elements inside the grid do. */
export const CAPTURE_PASSIVE = { capture: true, passive: true } as const;
