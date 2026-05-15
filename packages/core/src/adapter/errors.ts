export type GridErrorKind =
  | "network"
  | "adapter"
  | "validation"
  | "aborted"
  | "unknown"
  | "lifecycle";

export interface GridError {
  kind: GridErrorKind;
  message: string;
  cause?: unknown;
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
