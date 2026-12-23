import { describe, expect, it } from "vitest";
import { mapRequestError } from "./request-error";

const aborted = (reason?: unknown): AbortSignal => AbortSignal.abort(reason);

describe("INV-14 mapRequestError", () => {
  it("tells an abort of the caller, a timeout and a failure apart", () => {
    const signal = aborted(new DOMException("late", "TimeoutError"));
    expect(mapRequestError(new Error("x"), { caller: aborted(), signal }).kind).toBe("aborted");
    expect(mapRequestError(new Error("x"), { signal })).toMatchObject({
      kind: "timeout",
      retryable: true,
    });
    expect(mapRequestError(new DOMException("late", "TimeoutError")).kind).toBe("timeout");
    const cause = new TypeError("Failed to fetch");
    expect(mapRequestError(cause)).toMatchObject({ kind: "network", retryable: true, cause });
    expect(mapRequestError(undefined).kind).toBe("network");
  });
});
