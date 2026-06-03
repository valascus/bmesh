import type { CellRef, Selection } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import {
  clearRangeSelection,
  clearSelectionWithEscape,
  createRangeMembershipPredicate,
  extendRangeSelection,
  extendRowSelection,
  replaceRowSelection,
  startRangeSelection,
  toggleRowSelection,
} from "./selection-reducer";

interface Row {
  id: string;
}

const explicit = (overrides: Partial<Extract<Selection<Row>, { kind: "explicit" }>> = {}) => ({
  kind: "explicit" as const,
  rowIds: new Set<string>(),
  ...overrides,
});

const cell = (rowId: string, columnId = "amount"): CellRef => ({ rowId, columnId });

describe("selection reducer helpers", () => {
  it("replaces row selection from a row click and preserves cell ranges", () => {
    const range = { anchor: cell("r1"), focus: cell("r2") };
    const selection = replaceRowSelection(
      explicit({
        rowIds: new Set(["r1", "r2"]),
        ranges: [range],
        rowAnchorId: "r1",
      }),
      "r3",
    );

    expect([...selection.rowIds]).toEqual(["r3"]);
    expect(selection.rowAnchorId).toBe("r3");
    expect(selection.ranges).toEqual([range]);
    expect(selection.rowIds).toBeInstanceOf(Set);
  });

  it("toggles row selection for ctrl or meta click and keeps an explicit Set", () => {
    const added = toggleRowSelection(explicit({ rowIds: new Set(["r1"]) }), "r2");
    const removed = toggleRowSelection(added, "r1");

    expect(added.kind).toBe("explicit");
    expect(removed.kind).toBe("explicit");
    if (added.kind !== "explicit" || removed.kind !== "explicit") return;
    expect([...added.rowIds]).toEqual(["r1", "r2"]);
    expect(added.rowAnchorId).toBe("r2");
    expect(added.rowIds).toBeInstanceOf(Set);
    expect([...removed.rowIds]).toEqual(["r2"]);
    expect(removed.rowAnchorId).toBe("r1");
  });

  it("extends row selection from selection.rowAnchorId for shift-click ranges", () => {
    const selection = extendRowSelection(
      explicit({
        rowIds: new Set(["r4"]),
        rowAnchorId: "r2",
      }),
      "r5",
      ["r1", "r2", "r3", "r4", "r5", "r6"],
    );

    expect([...selection.rowIds]).toEqual(["r2", "r3", "r4", "r5"]);
    expect(selection.rowAnchorId).toBe("r2");
  });

  it("falls back to replacing the row when a shift-click anchor is unavailable", () => {
    const selection = extendRowSelection(
      explicit({
        rowIds: new Set(["r1"]),
        rowAnchorId: "missing",
      }),
      "r3",
      ["r1", "r2", "r3"],
    );

    expect([...selection.rowIds]).toEqual(["r3"]);
    expect(selection.rowAnchorId).toBe("r3");
  });

  it("starts, extends, and clears a cell range without changing row selection", () => {
    const initial = explicit({ rowIds: new Set(["r2"]), rowAnchorId: "r2" });
    const started = startRangeSelection(initial, cell("r2", "name"));
    const extended = extendRangeSelection(started, cell("r4", "amount"));
    const cleared = clearRangeSelection(extended);

    expect([...started.rowIds]).toEqual(["r2"]);
    expect(started.ranges).toEqual([{ anchor: cell("r2", "name"), focus: cell("r2", "name") }]);
    expect([...extended.rowIds]).toEqual(["r2"]);
    expect(extended.ranges).toEqual([{ anchor: cell("r2", "name"), focus: cell("r4", "amount") }]);
    expect([...cleared.rowIds]).toEqual(["r2"]);
    expect(cleared.ranges).toBeUndefined();
  });

  it("extends a range from an explicit anchor when no range exists", () => {
    const selection = extendRangeSelection(
      explicit({ rowIds: new Set(["r1"]) }),
      cell("r3", "amount"),
      cell("r1", "name"),
    );

    expect(selection.ranges).toEqual([{ anchor: cell("r1", "name"), focus: cell("r3", "amount") }]);
    expect([...selection.rowIds]).toEqual(["r1"]);
  });

  it("handles Esc by clearing ranges first and rows second", () => {
    const withRange = explicit({
      rowIds: new Set(["r1", "r2"]),
      ranges: [{ anchor: cell("r1"), focus: cell("r2") }],
      rowAnchorId: "r1",
    });
    const rangeCleared = clearSelectionWithEscape(withRange);
    const rowsCleared = clearSelectionWithEscape(rangeCleared);

    expect([...rangeCleared.rowIds]).toEqual(["r1", "r2"]);
    expect(rangeCleared.ranges).toBeUndefined();
    expect([...rowsCleared.rowIds]).toEqual([]);
    expect(rowsCleared.rowAnchorId).toBeUndefined();
  });

  it("Ctrl/Cmd-click on an all-matching selection excludes the row (stays all-matching)", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set<string>(),
    };
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.excludedRowIds]).toEqual(["5"]);
  });

  it("Ctrl/Cmd-click on an already-excluded row re-includes it", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set<string>(["5"]),
    };
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.excludedRowIds]).toEqual([]);
  });

  it("creates a range membership predicate with precomputed bounds", () => {
    const isInRange = createRangeMembershipPredicate(
      { anchor: cell("r3", "amount"), focus: cell("r1", "name") },
      ["r1", "r2", "r3"],
      ["name", "amount", "status"],
    );

    expect(isInRange(cell("r1", "name"))).toBe(true);
    expect(isInRange(cell("r2", "amount"))).toBe(true);
    expect(isInRange(cell("r3", "status"))).toBe(false);
    expect(isInRange(cell("r4", "amount"))).toBe(false);
  });
});
