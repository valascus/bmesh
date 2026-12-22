import { Sel } from "@bmesh/core";
import type { CellRef, Selection } from "@bmesh/core";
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
  kind: "explicit",
  rowIds: new Set<string>(),
  ...overrides,
});

const cell = (rowId: string, columnId = "amount"): CellRef => ({ rowId, columnId });

// Mirrors api.getRowRangeIds: resolves the inclusive id range from a full (cache-wide) ordering,
// independent of any visible window. Returns undefined when either endpoint is missing.
const rangeResolverFor =
  (rowIdsInOrder: readonly string[]) =>
  (anchorId: string, focusId: string): readonly string[] | undefined => {
    const anchorIndex = rowIdsInOrder.indexOf(anchorId);
    const focusIndex = rowIdsInOrder.indexOf(focusId);
    if (anchorIndex === -1 || focusIndex === -1) return undefined;
    const start = Math.min(anchorIndex, focusIndex);
    const end = Math.max(anchorIndex, focusIndex);
    return rowIdsInOrder.slice(start, end + 1);
  };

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

    expect([...selection.include.keys()]).toEqual(["r3"]);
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
    expect([...added.include.keys()]).toEqual(["r1", "r2"]);
    expect(added.rowAnchorId).toBe("r2");
    expect(added.rowIds).toBeInstanceOf(Set);
    expect([...removed.include.keys()]).toEqual(["r2"]);
    expect(removed.rowAnchorId).toBe("r1");
  });

  it("extends row selection from selection.rowAnchorId for shift-click ranges", () => {
    const selection = extendRowSelection(
      explicit({
        rowIds: new Set(["r4"]),
        rowAnchorId: "r2",
      }),
      "r5",
      rangeResolverFor(["r1", "r2", "r3", "r4", "r5", "r6"]),
    );

    expect([...selection.include.keys()]).toEqual(["r2", "r3", "r4", "r5"]);
    expect(selection.rowAnchorId).toBe("r2");
  });

  it("extends across the full cache when the anchor is outside the mounted window", () => {
    // The resolver returns ids the visible window never held, proving the range is cache-derived.
    const selection = extendRowSelection(
      explicit({ rowIds: new Set(["50"]), rowAnchorId: "0" }),
      "253",
      rangeResolverFor(Array.from({ length: 400 }, (_, index) => String(index))),
    );

    const expected = Array.from({ length: 254 }, (_, index) => String(index));
    expect([...selection.include.keys()]).toEqual(expected);
    expect(selection.rowAnchorId).toBe("0");
  });

  it("falls back to replacing the row when a shift-click anchor is unavailable", () => {
    const selection = extendRowSelection(
      explicit({
        rowIds: new Set(["r1"]),
        rowAnchorId: "missing",
      }),
      "r3",
      rangeResolverFor(["r1", "r2", "r3"]),
    );

    expect([...selection.include.keys()]).toEqual(["r3"]);
    expect(selection.rowAnchorId).toBe("r3");
  });

  it("starts, extends, and clears a cell range without changing row selection", () => {
    const initial = explicit({ rowIds: new Set(["r2"]), rowAnchorId: "r2" });
    const started = startRangeSelection(initial, cell("r2", "name"));
    const extended = extendRangeSelection(started, cell("r4", "amount"));
    const cleared = clearRangeSelection(extended);

    expect([...started.include.keys()]).toEqual(["r2"]);
    expect(started.ranges).toEqual([{ anchor: cell("r2", "name"), focus: cell("r2", "name") }]);
    expect([...extended.include.keys()]).toEqual(["r2"]);
    expect(extended.ranges).toEqual([{ anchor: cell("r2", "name"), focus: cell("r4", "amount") }]);
    expect([...cleared.include.keys()]).toEqual(["r2"]);
    expect(cleared.ranges).toBeUndefined();
  });

  it("extends a range from an explicit anchor when no range exists", () => {
    const selection = extendRangeSelection(
      explicit({ rowIds: new Set(["r1"]) }),
      cell("r3", "amount"),
      cell("r1", "name"),
    );

    expect(selection.ranges).toEqual([{ anchor: cell("r1", "name"), focus: cell("r3", "amount") }]);
    expect([...selection.include.keys()]).toEqual(["r1"]);
  });

  it("handles Esc by clearing ranges first and rows second", () => {
    const withRange = explicit({
      rowIds: new Set(["r1", "r2"]),
      ranges: [{ anchor: cell("r1"), focus: cell("r2") }],
      rowAnchorId: "r1",
    });
    const rangeCleared = clearSelectionWithEscape(withRange);
    const rowsCleared = clearSelectionWithEscape(rangeCleared);

    expect([...rangeCleared.include.keys()]).toEqual(["r1", "r2"]);
    expect(rangeCleared.ranges).toBeUndefined();
    expect([...rowsCleared.include.keys()]).toEqual([]);
    expect(rowsCleared.rowAnchorId).toBeUndefined();
  });

  it("Ctrl/Cmd-click on an all-matching selection excludes the row (stays all-matching)", () => {
    const selection: Selection<Row> = Sel.selectAll(Sel.empty({}, []));
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.exclude.keys()]).toEqual(["5"]);
  });

  it("Ctrl/Cmd-click on an already-excluded row re-includes it", () => {
    const selection: Selection<Row> = Sel.setIds(
      Sel.selectAll(Sel.empty({}, [])),
      ["5"].map((id) => ({ id, parent: null })),
      false,
    );
    const next = toggleRowSelection(selection, "5");
    expect(next.kind).toBe("all-matching");
    if (next.kind === "all-matching") expect([...next.exclude.keys()]).toEqual([]);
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
