import { describe, expect, it } from "vitest";
import { HBFS_GRID_MESSAGE_KEYS, defaultMessages } from "./messages";

describe("message catalog", () => {
  it("HBFS_GRID_MESSAGE_KEYS lists exactly the keys of defaultMessages", () => {
    expect([...HBFS_GRID_MESSAGE_KEYS].sort()).toEqual(Object.keys(defaultMessages).sort());
  });

  it("includes the live-announcement keys", () => {
    expect(defaultMessages["grid.loading"]).toBe("Loading rows");
    expect(defaultMessages["grid.sortCleared"]).toBe("Sort cleared");
  });

  it("includes filter, toolbar, column, and column-menu keys", () => {
    expect(defaultMessages["filter.clearAll"]).toBe("Clear all filters");
    expect(defaultMessages["toolbar.label"]).toBe("Grid toolbar");
    expect(defaultMessages["column.groupBy"]).toBe("Group by {label}");
    expect(defaultMessages["hbfs-grid.columnMenu.open"]).toBe("Column menu");
  });

  it("includes the selection-banner and bulk-action keys consumers resolve", () => {
    expect(defaultMessages["grid.selectAllExact"]).toBe("Select all {count}");
    expect(defaultMessages["grid.selectAllApproximate"]).toBe("Select all ~{count}");
    expect(defaultMessages["grid.selectAllMatching"]).toBe("Select all matching rows");
    expect(defaultMessages["grid.bulkActionRunNoCount"]).toBe("{label} applied to selected rows");
  });

  it("ships CLDR variant records for count-bearing keys with an `other` category", () => {
    const loaded = defaultMessages["grid.loadedRows"];
    expect(typeof loaded).toBe("object");
    expect((loaded as { other: string }).other).toBe("{rowCount} rows loaded");
    const one = (loaded as { one?: string }).one;
    expect(one).toBe("{rowCount} row loaded");
  });
});
