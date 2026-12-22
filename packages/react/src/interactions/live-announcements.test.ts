import { afterEach, describe, expect, it, vi } from "vitest";
import { Sel, defaultMessages, type Selection } from "@bmesh/core";
import {
  blockedCopyAnnouncement,
  createDebouncedAnnouncer,
  emptyCopyAnnouncement,
  formatLiveAnnouncement,
  formatLoadedRowsAnnouncement,
  formatLoadingAnnouncement,
  getSelectedRowCount,
  rangeCellCount,
} from "./live-announcements";

interface Row {
  id: string;
  amount: number;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("formatLiveAnnouncement", () => {
  it("formats default live announcement strings", () => {
    expect(formatLiveAnnouncement({ kind: "loading" })).toBe("Loading rows");
    expect(formatLiveAnnouncement({ kind: "loadedRows", rowCount: 42 })).toBe("42 rows loaded");
    expect(
      formatLiveAnnouncement<Row>({
        kind: "sortChanged",
        sort: [{ field: "amount", direction: "asc" }],
      }),
    ).toBe("Sorted by amount ascending");
    expect(formatLiveAnnouncement({ kind: "selectedRows", rowCount: 3 })).toBe("3 rows selected");
    expect(formatLiveAnnouncement({ kind: "rangeSelected", cellCount: 6 })).toBe(
      "6 cells selected",
    );
    expect(formatLiveAnnouncement({ kind: "copiedCells", cellCount: 6 })).toBe("Copied 6 cells");
    expect(formatLiveAnnouncement({ kind: "copyEmpty" })).toBe(emptyCopyAnnouncement);
    expect(formatLiveAnnouncement({ kind: "copyBlocked" })).toBe(blockedCopyAnnouncement);
  });

  it("formats sort clearing", () => {
    expect(formatLiveAnnouncement<Row>({ kind: "sortChanged", sort: [] })).toBe("Sort cleared");
  });

  it("sources the copy announcement constants from the core catalog (no drift)", () => {
    expect(blockedCopyAnnouncement).toBe(defaultMessages["grid.copyBlocked"]);
    expect(emptyCopyAnnouncement).toBe(defaultMessages["grid.copyEmpty"]);
  });

  it("uses override templates from the messages map", () => {
    const messages = {
      "grid.loading": "Fetching records",
      "grid.loadedRows": "Loaded {rowCount} records",
      "grid.sortChanged": "{field} sorted {direction}",
      "grid.sortCleared": "Sorting removed",
      "grid.selectedRows": "Selection has {rowCount} rows",
      "grid.allMatchingSelected": "All rows matching this view are selected",
      "grid.rangeSelected": "Range has {cellCount} cells",
      "grid.copiedCells": "{cellCount} cells copied to clipboard",
      "grid.copiedCellsWithSkipped": "{cellCount} copied and {skippedRowCount} skipped",
      "grid.copyEmpty": "Select a cell or range before copying",
      "grid.copyBlocked": "Load the full range before copying",
    };

    expect(formatLiveAnnouncement({ kind: "loading" }, { messages })).toBe("Fetching records");
    expect(formatLiveAnnouncement({ kind: "loadedRows", rowCount: 7 }, { messages })).toBe(
      "Loaded 7 records",
    );
    expect(
      formatLiveAnnouncement<Row>(
        { kind: "sortChanged", sort: [{ field: "amount", direction: "desc" }] },
        { messages },
      ),
    ).toBe("amount sorted descending");
    expect(formatLiveAnnouncement<Row>({ kind: "sortChanged", sort: [] }, { messages })).toBe(
      "Sorting removed",
    );
    expect(formatLiveAnnouncement({ kind: "selectedRows", rowCount: 2 }, { messages })).toBe(
      "Selection has 2 rows",
    );
    expect(formatLiveAnnouncement({ kind: "rangeSelected", cellCount: 4 }, { messages })).toBe(
      "Range has 4 cells",
    );
    expect(formatLiveAnnouncement({ kind: "copiedCells", cellCount: 4 }, { messages })).toBe(
      "4 cells copied to clipboard",
    );
    expect(
      formatLiveAnnouncement(
        { kind: "copiedCells", cellCount: 4, skippedRowCount: 1 },
        {
          messages,
        },
      ),
    ).toBe("4 copied and 1 skipped");
    expect(formatLiveAnnouncement({ kind: "copyEmpty" }, { messages })).toBe(
      "Select a cell or range before copying",
    );
    expect(formatLiveAnnouncement({ kind: "copyBlocked" }, { messages })).toBe(
      "Load the full range before copying",
    );
  });

  it("formats a bulk-action announcement with the action label and row count", () => {
    expect(
      formatLiveAnnouncement(
        { kind: "bulkActionRun", label: "Write off", rowCount: 3 },
        { messages: { "grid.bulkActionRun": "{label} applied to {rowCount} rows" } },
      ),
    ).toBe("Write off applied to 3 rows");
  });
});

describe("catalog-sourced fallbacks", () => {
  it("uses the catalog singular default for one loaded row", () => {
    expect(formatLoadedRowsAnnouncement(1)).toBe("1 row loaded");
  });

  it("uses the catalog plural default for many loaded rows", () => {
    expect(formatLoadedRowsAnnouncement(5)).toBe("5 rows loaded");
  });

  it("falls back to the catalog default when no messages override is supplied", () => {
    expect(formatLoadingAnnouncement()).toBe(defaultMessages["grid.loading"]);
  });
});

describe("getSelectedRowCount", () => {
  it("counts explicit selected rows", () => {
    const selection: Selection<Row> = Sel.fromIds(["r1", "r2"]);

    expect(getSelectedRowCount(selection, 10)).toBe(2);
  });

  it("counts all-matching selected rows from totalCount minus exclusions", () => {
    const selection: Selection<Row> = Sel.setIds(
      Sel.selectAll(Sel.empty({}, [])),
      ["r3", "r4"].map((id) => ({ id, parent: null })),
      false,
    );

    expect(getSelectedRowCount(selection, 10)).toBe(8);
  });

  it("returns undefined for all-matching selection without a known total count", () => {
    const selection: Selection<Row> = Sel.setIds(
      Sel.selectAll(Sel.empty({}, [])),
      ["r3", "r4"].map((id) => ({ id, parent: null })),
      false,
    );

    expect(getSelectedRowCount(selection)).toBeUndefined();
    expect(
      formatLiveAnnouncement({ kind: "selectedRows", rowCount: undefined, allMatching: true }),
    ).toBe("All matching rows selected");
  });
});

describe("rangeCellCount", () => {
  it("counts rectangular ranges regardless of drag direction", () => {
    expect(
      rangeCellCount(
        {
          anchor: { rowId: "r3", columnId: "c3" },
          focus: { rowId: "r1", columnId: "c1" },
        },
        ["r1", "r2", "r3"],
        ["c1", "c2", "c3"],
      ),
    ).toBe(9);
  });
});

describe("createDebouncedAnnouncer", () => {
  it("emits only the final message after the debounce delay", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const announcer = createDebouncedAnnouncer(250, emit);

    announcer.announce("first");
    vi.advanceTimersByTime(100);
    announcer.announce("second");
    vi.advanceTimersByTime(249);

    expect(emit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("second");
  });

  it("can flush and cancel pending announcements", () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const announcer = createDebouncedAnnouncer(250, emit);

    announcer.announce("flush me");
    announcer.flush();
    expect(emit).toHaveBeenCalledWith("flush me");

    announcer.announce("cancel me");
    announcer.cancel();
    vi.advanceTimersByTime(250);
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
