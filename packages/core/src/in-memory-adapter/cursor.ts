import { err, ok, type AdapterResult } from "../adapter/errors";

interface CursorPayload {
  offset: number;
}

export const encodeCursor = (offset: number): string => Buffer.from(JSON.stringify({ offset } satisfies CursorPayload)).toString("base64url");

export const decodeCursor = (cursor: string): AdapterResult<number> => {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<CursorPayload>;
    if (!Number.isInteger(parsed.offset) || parsed.offset < 0) {
      return err({ kind: "adapter", message: "Malformed cursor." });
    }
    return ok(parsed.offset);
  } catch (cause) {
    return err({ kind: "adapter", message: "Malformed cursor.", cause });
  }
};
