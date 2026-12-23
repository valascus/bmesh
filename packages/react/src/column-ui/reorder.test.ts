import { describe, expect, it } from "vitest";
import { getColumnReorderDrop, placeColumn } from "./reorder";

const order = ["select", "id", "name", "secret", "amount", "status", "actions"];

const targets = [
  { columnId: "select", zone: "visibleStart", left: 0, right: 40 },
  { columnId: "id", zone: "visibleStart", left: 40, right: 120 },
  { columnId: "name", zone: "visibleMain", left: 120, right: 240 },
  { columnId: "amount", zone: "visibleMain", left: 240, right: 360 },
  { columnId: "status", zone: "visibleMain", left: 360, right: 480 },
  { columnId: "actions", zone: "visibleEnd", left: 480, right: 560 },
] as const;

describe("column reorder helpers", () => {
  it("plans pointer drops before or after targets in the current zone", () => {
    expect(
      getColumnReorderDrop({
        draggedZone: "visibleMain",
        pointerClientX: 125,
        targets,
      }),
    ).toEqual({ columnId: "name", placement: "before" });
    expect(
      getColumnReorderDrop({
        draggedZone: "visibleMain",
        pointerClientX: 470,
        targets,
      }),
    ).toEqual({ columnId: "status", placement: "after" });
  });

  it("T-CP-14 places the column in the full order; a hidden column keeps its place", () => {
    expect(placeColumn(order, "amount", "name", "before")).toEqual([
      "select",
      "id",
      "amount",
      "name",
      "secret",
      "status",
      "actions",
    ]);
    expect(placeColumn(order, "id", "select", "before")).toEqual([
      "id",
      "select",
      "name",
      "secret",
      "amount",
      "status",
      "actions",
    ]);
    expect(placeColumn(order, "actions", "actions", "after")).toEqual(order);
  });

  it("refuses a drop in another zone and outside of the header", () => {
    for (const pointerClientX of [500, 100, -1, 9999]) {
      expect(
        getColumnReorderDrop({ draggedZone: "visibleMain", pointerClientX, targets }),
      ).toBeUndefined();
    }
  });
});
