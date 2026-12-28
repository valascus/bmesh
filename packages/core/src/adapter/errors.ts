export type GridErrorKind =
  | "network"
  | "adapter"
  | "validation"
  | "aborted"
  | "unknown"
  | "lifecycle"
  // D-28 additions (master plan §5 D-28, §7.17).
  | "timeout"
  | "auth"
  | "forbidden"
  | "not-found";

export interface GridError {
  kind: GridErrorKind;
  message: string;
  cause?: unknown;
  /** Transport/HTTP status when one exists (master plan §5 D-28). */
  status?: number;
  /** Stable machine-readable error code, e.g. a backend error code (master plan §5 D-28). */
  code?: string;
  /** Whether retrying the same request may succeed; retries happen only in the transport (master plan §5 D-28). */
  retryable?: boolean;
  /** How long the server asked to wait before the next try, in ms (`Retry-After`). */
  retryAfterMs?: number;
}

export const gridError = (kind: GridErrorKind, message: string, cause?: unknown): GridError => {
  // exactOptionalPropertyTypes keeps an explicit undefined cause out of serialized errors.
  if (cause === undefined) {
    return { kind, message };
  }

  return { kind, message, cause };
};

export type AdapterResult<T> = { ok: true; value: T } | { ok: false; error: GridError };

export const ok = <T>(value: T): AdapterResult<T> => ({ ok: true, value });

export const err = <T = never>(error: GridError): AdapterResult<T> => ({ ok: false, error });

/** The answer to a call that asks for something the grid cannot do. */
export const invalid = (message: string): AdapterResult<never> =>
  err(gridError("validation", message));

/** The answer of a grid that was destroyed. */
export const destroyedErr = (): AdapterResult<never> =>
  err(gridError("lifecycle", "Grid has been destroyed."));

/** The answer of an adapter in memory to a request that was aborted. */
export const abortedErr = (): AdapterResult<never> =>
  err(gridError("aborted", "The query was aborted."));
