import { describe, expect, it } from "vitest";
import {
  decodeOffsetCursor,
  encodeOffsetCursor,
  resolveCursorWindow,
  resolveOffsetWindow,
} from "./pagination";

describe("resolveOffsetWindow", () => {
  it("maps an offset range to skip/take", () => {
    expect(resolveOffsetWindow({ kind: "offset", offset: 20, limit: 10 })).toEqual({
      skip: 20,
      take: 10,
    });
  });
});

describe("offset cursor codec", () => {
  it("round-trips an offset", () => {
    const cursor = encodeOffsetCursor(40);
    const decoded = decodeOffsetCursor(cursor);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.value).toBe(40);
  });

  it("rejects a malformed cursor", () => {
    const decoded = decodeOffsetCursor("!!!not-base64!!!");
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("adapter");
  });

  it("rejects a cursor whose payload is not a valid offset", () => {
    const decoded = decodeOffsetCursor(btoa(JSON.stringify({ offset: -1 })));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("adapter");
  });
});

describe("resolveCursorWindow", () => {
  const decode = decodeOffsetCursor;

  it("starts at the decoded offset for a next page", () => {
    const cursor = encodeOffsetCursor(10);
    const result = resolveCursorWindow(
      { kind: "cursor", cursor, direction: "next", limit: 5 },
      decode,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 10, take: 5, basis: 10 });
  });

  it("walks back by limit for a prev page, clamped at zero", () => {
    const cursor = encodeOffsetCursor(3);
    const result = resolveCursorWindow(
      { kind: "cursor", cursor, direction: "prev", limit: 5 },
      decode,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 0, take: 5, basis: 3 });
  });

  it("defaults a missing cursor to offset 0", () => {
    const result = resolveCursorWindow({ kind: "cursor", direction: "next", limit: 5 }, decode);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 0, take: 5, basis: 0 });
  });

  it("propagates a decode failure", () => {
    const result = resolveCursorWindow(
      { kind: "cursor", cursor: "!!!bad!!!", direction: "next", limit: 5 },
      decode,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });
});
