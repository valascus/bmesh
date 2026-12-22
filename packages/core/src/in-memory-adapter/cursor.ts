import { err, ok, type AdapterResult } from "../adapter/errors";

/** A place between two rows, and when it was there: the adapter follows it through later changes. */
export interface CursorPayload {
  readonly offset: number;
  /** Version of the data. */
  readonly version: number;
  /** The view whose changes are kept, and how many of them came before the cursor. */
  readonly view?: number | undefined;
  readonly steps: number;
}

export const encodeCursor = (cursor: CursorPayload): string => btoa(JSON.stringify(cursor));

export const decodeCursor = (cursor: string): AdapterResult<CursorPayload> => {
  try {
    const parsed = JSON.parse(atob(cursor)) as CursorPayload;
    if (Number.isInteger(parsed.offset) && parsed.offset >= 0) return ok(parsed);
  } catch {
    // Malformed as well.
  }
  return err({ kind: "adapter", message: "Malformed cursor." });
};
