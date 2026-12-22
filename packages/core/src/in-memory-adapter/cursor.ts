import { err, ok, type AdapterResult } from "../adapter/errors";

interface CursorPayload {
  offset: number;
  /** The id of the row before that offset: the page follows it, also when rows before it changed. */
  after?: string | undefined;
}

const encodeBase64 = (value: string): string => btoa(value);

const decodeBase64 = (value: string): string => atob(value);

export const encodeCursor = (offset: number, after?: string): string =>
  encodeBase64(encodeURIComponent(JSON.stringify({ offset, after } satisfies CursorPayload)));

export const decodeCursor = (cursor: string): AdapterResult<CursorPayload> => {
  try {
    const parsed = JSON.parse(decodeURIComponent(decodeBase64(cursor))) as Partial<CursorPayload>;
    const offset = parsed.offset;
    if (!Number.isInteger(offset) || offset === undefined || offset < 0) {
      return err({ kind: "adapter", message: "Malformed cursor." });
    }
    return ok({ offset, after: parsed.after });
  } catch (cause) {
    return err({ kind: "adapter", message: "Malformed cursor.", cause });
  }
};
