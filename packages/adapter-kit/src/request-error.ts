import { gridError, type GridError } from "@bmesh/core";

export interface RequestErrorContext {
  /** The signal that the grid gave with the query. */
  readonly caller?: AbortSignal | undefined;
  /** The signal of the request: the caller's and the timeout, see `composeSignals`. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * The error of a request that ended without an answer: `aborted` when the caller ended it, `timeout` when its
 * time was up, else `network`. The last two can be retried (INV-14).
 */
export const mapRequestError = (
  cause: unknown,
  { caller, signal }: RequestErrorContext = {},
): GridError => {
  if (caller?.aborted) return gridError("aborted", "The query was aborted.");
  // The transport below may have a timeout of its own: that is in no signal of ours.
  const isTimeout =
    signal?.aborted || (cause as { name?: unknown } | undefined)?.name === "TimeoutError";
  const error = isTimeout
    ? gridError("timeout", "The request timed out.", cause)
    : gridError("network", "The request failed.", cause);
  return { ...error, retryable: true };
};
