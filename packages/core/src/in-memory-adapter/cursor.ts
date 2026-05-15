import { err, ok, type AdapterResult } from "../adapter/errors";

interface CursorPayload {
  offset: number;
}

const encodeBase64 = (value: string): string => btoa(value);

const decodeBase64 = (value: string): string => atob(value);

export const encodeCursor = (offset: number): string =>
  encodeBase64(JSON.stringify({ offset } satisfies CursorPayload));

export const decodeCursor = (cursor: string): AdapterResult<number> => {
  try {
    const parsed = JSON.parse(decodeBase64(cursor)) as Partial<CursorPayload>;
    const offset = parsed.offset;
    if (!Number.isInteger(offset) || offset === undefined || offset < 0) {
      return err({ kind: "adapter", message: "Malformed cursor." });
    }
    return ok(offset);
  } catch (cause) {
    return err({ kind: "adapter", message: "Malformed cursor.", cause });
  }
};
