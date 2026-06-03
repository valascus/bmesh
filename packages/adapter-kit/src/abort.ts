/**
 * Compose any number of caller signals with an optional per-request timeout into
 * a single {@link AbortSignal} via `AbortSignal.any`. Returns the lone signal
 * verbatim when no composition is needed, and `undefined` when there is nothing
 * to abort on.
 *
 * The timeout is backed by a `setTimeout` (not `AbortSignal.timeout`) so the
 * pending timer is cleared the moment the composed signal settles — e.g. when a
 * caller signal aborts first — avoiding a dangling timer that would otherwise
 * fire (and keep a Node event loop alive) long after the request resolved.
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

  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException("The operation timed out.", "TimeoutError"));
  }, timeoutMs);

  const composed = AbortSignal.any([...present, timeoutController.signal]);
  // Once anything aborts (a caller signal or the timeout itself) the timer is
  // moot — clear it so it never lingers.
  composed.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return composed;
};
