import { describe, expect, it } from "vitest";
import { buildMatchIndex, createMatchSet } from "./match-set";

describe("createMatchSet / buildMatchIndex", () => {
  const matchSet = createMatchSet([
    { leftIds: ["L1"], rightIds: ["R1", "R2"] }, // 1:N
    { leftIds: ["L2", "L3"], rightIds: ["R3"] }, // N:1
  ]);

  it("createMatchSet preserves matches", () => {
    expect(matchSet.matches).toHaveLength(2);
  });

  it("partnersOf resolves left -> right partners", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("left", "L1")).toEqual([
      { gridName: "right", rowId: "R1" },
      { gridName: "right", rowId: "R2" },
    ]);
  });

  it("partnersOf resolves right -> left partners across multiple matches", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("right", "R3")).toEqual([
      { gridName: "left", rowId: "L2" },
      { gridName: "left", rowId: "L3" },
    ]);
  });

  it("returns an empty list for an unmatched row", () => {
    const index = buildMatchIndex(matchSet, ["left", "right"]);
    expect(index.partnersOf("left", "L9")).toEqual([]);
  });

  it("does not collide when a space-containing gridName/rowId could merge keys", () => {
    // Left grid "a", right grid "a b". A SPACE key separator composes both of the match's
    // index entries to the same string "a b c": ("a", "b c") and ("a b", "c"). They would
    // collapse into one bucket; the NUL ("\u0000") separator keeps them distinct.
    const collision = createMatchSet([{ leftIds: ["b c"], rightIds: ["c"] }]);
    const index = buildMatchIndex(collision, ["a", "a b"]);

    expect(index.partnersOf("a", "b c")).toEqual([{ gridName: "a b", rowId: "c" }]);
    expect(index.partnersOf("a b", "c")).toEqual([{ gridName: "a", rowId: "b c" }]);
  });
});
