/** What stops the timer of a composed signal. */
const timers = new WeakMap<AbortSignal, () => void>();

/**
 * Compose any number of caller signals with an optional per-request timeout into
 * a single {@link AbortSignal} via `AbortSignal.any`. Returns the lone signal
 * verbatim when no composition is needed, and `undefined` when there is nothing
 * to abort on.
 *
 * The timeout is backed by a `setTimeout` (not `AbortSignal.timeout`) so that it can
 * be stopped: when a caller signal aborts first, and by {@link releaseSignal}. The
 * signal cannot know that the request was answered: call `releaseSignal(signal)` then,
 * or the timer keeps a Node event loop alive until its time is up.
 */
export const composeSignals = (
  signals: readonly (AbortSignal | undefined)[],
  timeoutMs?: number,
): AbortSignal | undefined => {
  const present: AbortSignal[] = signals.filter((s): s is AbortSignal => s !== undefined);

  const hasTimeout = typeof timeoutMs === "number" && timeoutMs > 0;
  if (!hasTimeout) {
    if (present.length === 0) {
      return undefined;
    }
    if (present.length === 1) {
      return present[0];
    }
    return AbortSignal.any(present);
  }

  if (present.some((signal) => signal.aborted)) return AbortSignal.any(present);

  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException("The operation timed out.", "TimeoutError"));
  }, timeoutMs);

  const composed = AbortSignal.any([...present, timeoutController.signal]);
  const stop = (): void => clearTimeout(timer);
  // Once anything aborts (a caller signal or the timeout itself) the timer is moot.
  composed.addEventListener("abort", stop, { once: true });
  timers.set(composed, stop);
  return composed;
};

/**
 * The request of a signal from {@link composeSignals} is over, with its body read or with an error: its
 * timeout ends no more (INV-13). Nothing happens for a signal without a timeout.
 */
export const releaseSignal = (signal: AbortSignal | undefined): void => {
  if (signal !== undefined) timers.get(signal)?.();
};
