import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type CursorRange,
  type OffsetRange,
} from "@hbfs-grid/core";

interface CursorPayload {
  offset: number;
}

/** Encode an offset into an opaque base64 cursor token. */
export const encodeOffsetCursor = (offset: number): string =>
  btoa(JSON.stringify({ offset } satisfies CursorPayload));

/** Decode an offset cursor produced by {@link encodeOffsetCursor}. */
export const decodeOffsetCursor = (cursor: string): AdapterResult<number> => {
  try {
    const parsed = JSON.parse(atob(cursor)) as Partial<CursorPayload>;
    const { offset } = parsed;
    if (offset === undefined || !Number.isInteger(offset) || offset < 0) {
      return err(gridError("adapter", "Malformed cursor."));
    }
    return ok(offset);
  } catch (cause) {
    return err(gridError("adapter", "Malformed cursor.", cause));
  }
};

/** Resolve an offset range into a `{ skip, take }` window. */
export const resolveOffsetWindow = (range: OffsetRange): { skip: number; take: number } => ({
  skip: range.offset,
  take: range.limit,
});

/**
 * Resolve a cursor range into a `{ skip, take, basis }` window using a decode
 * function (defaulting a missing cursor to offset 0). A `next` page starts at the
 * decoded basis; a `prev` page walks back by the limit, clamped to zero.
 */
export const resolveCursorWindow = (
  range: CursorRange,
  decode: (cursor: string) => AdapterResult<number>,
): AdapterResult<{ skip: number; take: number; basis: number }> => {
  const basisResult = range.cursor ? decode(range.cursor) : ok(0);
  if (!basisResult.ok) {
    return basisResult;
  }
  const basis = basisResult.value;
  const skip = range.direction === "next" ? basis : Math.max(0, basis - range.limit);
  return ok({ skip, take: range.limit, basis });
};
