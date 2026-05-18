import { describe, expect, it, vi } from "vitest";
import { crossZoneDropAnnouncement, commitColumnReorder, getColumnReorderDrop } from "./reorder";

const layout = {
  visibleStart: ["select", "id"],
  visibleMain: ["name", "amount", "status"],
  visibleEnd: ["actions"],
} as const;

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
        draggedColumnId: "amount",
        draggedZone: "visibleMain",
        pointerClientX: 125,
        targets,
      }),
    ).toEqual({
      kind: "valid",
      zone: "visibleMain",
      targetColumnId: "name",
      placement: "before",
    });
    expect(
      getColumnReorderDrop({
        draggedColumnId: "amount",
        draggedZone: "visibleMain",
        pointerClientX: 470,
        targets,
      }),
    ).toEqual({
      kind: "valid",
      zone: "visibleMain",
      targetColumnId: "status",
      placement: "after",
    });
  });

  it("commits the full column order through the api when dropping inside a zone", () => {
    const api = { setColumnOrder: vi.fn() };
    const drop = getColumnReorderDrop({
      draggedColumnId: "amount",
      draggedZone: "visibleMain",
      pointerClientX: 125,
      targets,
    });

    expect(commitColumnReorder({ api, layout, draggedColumnId: "amount", drop })).toEqual({
      committed: true,
      order: ["select", "id", "amount", "name", "status", "actions"],
    });
    expect(api.setColumnOrder).toHaveBeenCalledWith([
      "select",
      "id",
      "amount",
      "name",
      "status",
      "actions",
    ]);
  });

  it("reorders independently in start and end zones", () => {
    const api = { setColumnOrder: vi.fn() };

    expect(
      commitColumnReorder({
        api,
        layout,
        draggedColumnId: "id",
        drop: {
          kind: "valid",
          zone: "visibleStart",
          targetColumnId: "select",
          placement: "before",
        },
      }),
    ).toMatchObject({
      committed: true,
      order: ["id", "select", "name", "amount", "status", "actions"],
    });
    expect(
      commitColumnReorder({
        api,
        layout,
        draggedColumnId: "actions",
        drop: {
          kind: "valid",
          zone: "visibleEnd",
          targetColumnId: "actions",
          placement: "after",
        },
      }),
    ).toMatchObject({
      committed: true,
      order: ["select", "id", "name", "amount", "status", "actions"],
    });
  });

  it("rejects cross-zone pointer drops with the required announcement", () => {
    const api = { setColumnOrder: vi.fn() };
    const drop = getColumnReorderDrop({
      draggedColumnId: "amount",
      draggedZone: "visibleMain",
      pointerClientX: 500,
      targets,
    });

    expect(drop).toEqual({
      kind: "rejected",
      announcement: crossZoneDropAnnouncement,
    });
    expect(crossZoneDropAnnouncement).toBe(
      "Cannot drop here. Use the column menu to change pinning.",
    );
    expect(commitColumnReorder({ api, layout, draggedColumnId: "amount", drop })).toEqual({
      committed: false,
      announcement: crossZoneDropAnnouncement,
    });
    expect(api.setColumnOrder).not.toHaveBeenCalled();
  });
});
