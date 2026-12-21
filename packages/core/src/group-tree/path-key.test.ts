import { describe, expect, it } from "vitest";
import {
  ancestorOrSelfKeys,
  decodePathKey,
  encodePathKey,
  isAncestorKey,
  parentPathKey,
  pathKeyDepth,
  ROOT_PATH_KEY,
  type GroupPath,
} from "./path-key";

const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime());
  if (typeof a === "object" && a !== null) return JSON.stringify(a) === JSON.stringify(b);
  return Object.is(a, b);
};

const samePath = (a: GroupPath, b: GroupPath): boolean =>
  a.length === b.length &&
  a.every((part, i) => part.field === b[i]?.field && sameValue(part.value, b[i]?.value));

const values: readonly unknown[] = [
  null,
  undefined,
  "",
  "null",
  "undefined",
  "NaN",
  Number.NaN,
  0,
  -0,
  "0",
  1,
  "1",
  1.5,
  Number.POSITIVE_INFINITY,
  true,
  false,
  "true",
  "false",
  10n,
  "10",
  new Date("2026-12-21T10:00:00.000Z"),
  "2026-12-21T10:00:00.000Z",
  new Date(Number.NaN),
  EMPTY_GUID,
  "a/b",
  "a=b",
  "a\\b",
  "\\/",
  { x: 1 },
  ["a", null],
];

describe("path-key", () => {
  it('T-GT-13 null/""/"null"/Guid distinct', () => {
    const keys = values.map((value) => encodePathKey([{ field: "f", value }]));
    expect(new Set(keys).size).toBe(values.length);

    const key = (value: unknown) => encodePathKey([{ field: "currency", value }]);
    expect(key(null)).not.toBe(key(""));
    expect(key(null)).not.toBe(key("null"));
    expect(key("")).not.toBe(key("null"));
    expect(key(Number.NaN)).not.toBe(key("NaN"));
    expect(key(EMPTY_GUID)).not.toBe(key(null));
    expect(key(EMPTY_GUID)).not.toBe(key(""));
    expect(key(1)).not.toBe(key("1"));
    expect(key(true)).not.toBe(key("true"));
  });

  it("round-trips every value kind, alone and nested", () => {
    for (const value of values) {
      const path: GroupPath = [{ field: "f", value }];
      expect(samePath(decodePathKey(encodePathKey(path)), path)).toBe(true);
    }
    const nested: GroupPath = values.map((value, i) => ({ field: `f/${i}=\\`, value }));
    expect(samePath(decodePathKey(encodePathKey(nested)), nested)).toBe(true);
    expect(decodePathKey(ROOT_PATH_KEY)).toEqual([]);
  });

  it("is injective across level boundaries (escaping)", () => {
    const a = encodePathKey([{ field: "a", value: "x/b=sy" }]);
    const b = encodePathKey([
      { field: "a", value: "x" },
      { field: "b", value: "y" },
    ]);
    expect(a).not.toBe(b);
  });

  it("ancestry is a prefix relation on whole levels", () => {
    const gbp = encodePathKey([{ field: "cur", value: "GBP" }]);
    const gbpx = encodePathKey([{ field: "cur", value: "GBPX" }]);
    const gbpA = encodePathKey([
      { field: "cur", value: "GBP" },
      { field: "side", value: "A" },
    ]);
    expect(isAncestorKey(gbp, gbpA)).toBe(true);
    expect(isAncestorKey(gbp, gbp)).toBe(false);
    expect(isAncestorKey(gbp, gbpx)).toBe(false);
    expect(isAncestorKey(ROOT_PATH_KEY, gbp)).toBe(true);
    expect(ancestorOrSelfKeys(gbpA)).toEqual([gbpA, gbp, ROOT_PATH_KEY]);
    expect(parentPathKey(gbpA)).toBe(gbp);
    expect(parentPathKey(ROOT_PATH_KEY)).toBeUndefined();
    expect(pathKeyDepth(gbpA)).toBe(2);

    const escaped = encodePathKey([
      { field: "a/", value: "x/" },
      { field: "b", value: 1 },
    ]);
    expect(ancestorOrSelfKeys(escaped)).toHaveLength(3);
  });

  it("rejects malformed keys", () => {
    expect(() => decodePathKey("f=s" as never)).toThrow();
    expect(() => decodePathKey("f/" as never)).toThrow();
    expect(() => decodePathKey("f=?/" as never)).toThrow();
  });
});
