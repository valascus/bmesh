/** The development check of the contract of structural patches (T-LV-36). */
import { describe, expect, it } from "vitest";
import type { Patch } from "./patch";
import { contradicts } from "./patch-check";

interface Row {
  id: string;
}
const list = Array.from({ length: 20 }, (_, i): Row => ({ id: `r${i}` }));
/** Every row is loaded, in blocks of ten; `off` is how far the grid is behind the server. */
const placeOf =
  (off = 0) =>
  (id: string) => {
    const place = list.findIndex((row) => row.id === id);
    return place < 0 ? undefined : { place: place + off, block: Math.floor(place / 10) };
  };
const insert = (id: string, index: number): Patch<Row> => ({
  kind: "row-insert",
  rowId: id,
  row: { id },
  index,
});
const remove = (id: string, index: number): Patch<Row> => ({
  kind: "row-delete",
  rowId: id,
  row: { id },
  index,
});
const move = (id: string, fromIndex: number, toIndex: number): Patch<Row> => ({
  kind: "row-move",
  rowId: id,
  fromIndex,
  toIndex,
});

describe("contradicts", () => {
  it("T-LV-36 accepts successive steps", () => {
    expect(contradicts([insert("a", 0), remove("r3", 4), remove("r4", 4)], placeOf())).toBe(false);
    expect(contradicts([move("r2", 2, 7), remove("r5", 4), insert("b", 0)], placeOf())).toBe(false);
    expect(contradicts([remove("r19", 19), remove("r1", 1), move("r0", 0, 5)], placeOf())).toBe(
      false,
    );
  });

  it("T-LV-36 finds indices of the old list, and rows that only shift sent as moves", () => {
    expect(contradicts([insert("a", 0), remove("r3", 3), remove("r4", 4)], placeOf())).toBe(true);
    expect(contradicts([remove("r1", 1), remove("r3", 3)], placeOf())).toBe(true);
    expect(contradicts([insert("a", 0), move("r0", 0, 1), move("r1", 1, 2)], placeOf())).toBe(true);
  });

  it("T-LV-36 says nothing about blocks that are all off by the same number, or unknown rows", () => {
    expect(contradicts([remove("r3", 3), remove("r5", 4)], placeOf(2))).toBe(false);
    expect(contradicts([remove("x", 3), remove("y", 99)], placeOf())).toBe(false);
  });
});
