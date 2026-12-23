import { gridError, type GridError } from "@bmesh/core";

export interface RequestErrorContext {
  /** The signal that the grid gave with the query. */
  readonly caller?: AbortSignal | undefined;
  /** The signal of the request: the caller's and the timeout, see `composeSignals`. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * The error of a request that ended without an answer: `aborted` when the caller ended it, `timeout` when its
 * time was up, `adapter` when there was an answer that is no JSON, else `network`. A `timeout` and `network`
 * can be retried (INV-14).
 */
export const mapRequestError = (
  cause: unknown,
  { caller, signal }: RequestErrorContext = {},
): GridError => {
  if (caller?.aborted) return gridError("aborted", "The query was aborted.");
  // `response.json()` of a page that is no JSON, such as a login: another try brings the same.
  if (!signal?.aborted && (cause as { name?: unknown } | undefined)?.name === "SyntaxError") {
    return { ...gridError("adapter", "The answer is no valid JSON.", cause), retryable: false };
  }
  // The transport below may have a timeout of its own: that is in no signal of ours.
  const isTimeout =
    signal?.aborted || (cause as { name?: unknown } | undefined)?.name === "TimeoutError";
  const error = isTimeout
    ? gridError("timeout", "The request timed out.", cause)
    : gridError("network", "The request failed.", cause);
  return { ...error, retryable: true };
};
