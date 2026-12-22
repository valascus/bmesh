/** A place between two rows, and when it was there: the adapter follows it through later changes. */
export interface CursorPayload {
  readonly offset: number;
  /** Version of the data. */
  readonly version: number;
  /** How many inserts, deletes and moves came before it; -1 when they are not about its rows. */
  readonly step: number;
}

export const encodeCursor = (cursor: CursorPayload): string => btoa(JSON.stringify(cursor));

/** `undefined` when it is malformed. */
export const decodeCursor = (cursor: string): CursorPayload | undefined => {
  try {
    const parsed = JSON.parse(atob(cursor)) as CursorPayload;
    return Number.isInteger(parsed.offset) && parsed.offset >= 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
};
