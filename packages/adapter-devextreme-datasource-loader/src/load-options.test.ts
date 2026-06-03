import { describe, expect, it } from "vitest";
import { isGroupItem, type GroupItem, type LoadResultObject } from "./load-options";

describe("load-options contracts", () => {
  it("identifies grouped result items", () => {
    const group: GroupItem = { key: "break", count: 2, items: null };
    const result: LoadResultObject = {
      data: [group],
      totalCount: 3,
      groupCount: 2,
    };
    expect(result.data.every(isGroupItem)).toBe(true);
    expect(isGroupItem({ id: "1" })).toBe(false);
    expect(isGroupItem(null)).toBe(false);
    expect(isGroupItem("nope")).toBe(false);
  });
});
