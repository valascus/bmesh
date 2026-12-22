import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type CellRef,
  type SelectionPolicy,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { describe, expect, it } from "vitest";
import {
  createRangeMembershipPredicate,
  extendCellRange,
  extendRowSelection,
  replaceRowSelection,
  toggleRowSelection,
} from "./selection-reducer";

interface Row {
  id: string;
}

const cell = (rowId: string, columnId = "amount"): CellRef => ({ rowId, columnId });

const setup = async (policy: Partial<SelectionPolicy> = {}) => {
  const scheduler = createManualScheduler();
  const getRowId = (row: Row) => row.id;
  const adapter = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 300 }, (_, i) => ({ id: `r${i}` })),
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId,
  });
  const api = createGrid<Row>({ adapter, getRowId, scheduler, selection: scopedSelection(policy) });
  for (let i = 0; i < 6; i += 1) {
    scheduler.tick();
    for (let j = 0; j < 4; j += 1) await Promise.resolve();
  }
  return {
    api,
    ids: () => [...api.getSelection().include.keys()],
    anchor: () => api.getSnapshot().selectionAnchorId,
  };
};

describe("row selection gestures", () => {
  it("replaces the selection on a row click and keeps the cell ranges", async () => {
    const { api, ids, anchor } = await setup();
    const range = { anchor: cell("r1"), focus: cell("r2") };
    api.setCellRanges([range]);
    api.selectRows(["r1", "r2"]);
    replaceRowSelection(api, "r3");
    expect(ids()).toEqual(["r3"]);
    expect(anchor()).toBe("r3");
    expect(api.getSnapshot().cellRanges).toEqual([range]);
  });

  it("toggles one row on ctrl or meta click and anchors it", async () => {
    const { api, ids, anchor } = await setup();
    api.selectRows(["r1"]);
    toggleRowSelection(api, "r2");
    expect(ids()).toEqual(["r1", "r2"]);
    expect(anchor()).toBe("r2");
    toggleRowSelection(api, "r1");
    expect(ids()).toEqual(["r2"]);
    expect(anchor()).toBe("r1");
  });

  it("T-SL-20 replace-layer: extends from the anchor, which stays, across the whole cache", async () => {
    const { api, ids, anchor } = await setup({ rangeMode: "replace-layer" });
    api.selectRows(["r2"]);
    extendRowSelection(api, "r5");
    expect(ids()).toEqual(["r2", "r3", "r4", "r5"]);
    expect(anchor()).toBe("r2");
    extendRowSelection(api, "r253");
    expect(ids()).toHaveLength(252);
    expect(anchor()).toBe("r2");
  });

  it("T-SL-19 toggle-to-target: the row of the last shift-click is the next anchor", async () => {
    const { api, ids, anchor } = await setup();
    api.selectRows(["r2"]);
    expect(extendRowSelection(api, "r5")).toBe(false); // all of it was loaded
    expect(ids()).toEqual(["r2", "r3", "r4", "r5"]);
    expect(anchor()).toBe("r5");
    extendRowSelection(api, "r4");
    expect(ids()).toEqual(["r2", "r3"]);
  });

  it("T-RR-05 selects the row alone when the anchor is not on display", async () => {
    const { api, ids, anchor } = await setup();
    api.selectRows(["missing"]);
    extendRowSelection(api, "r3");
    expect(ids()).toEqual(["missing", "r3"]);
    expect(anchor()).toBe("r3");
  });

  it("Ctrl/Cmd-click under select-all excludes the row, and includes it again", async () => {
    const { api } = await setup();
    api.selectAllMatching();
    toggleRowSelection(api, "r5");
    expect(api.getSelection().base).toBe("all");
    expect([...api.getSelection().exclude.keys()]).toEqual(["r5"]);
    toggleRowSelection(api, "r5");
    expect(api.getSelection().exclude.size).toBe(0);
  });
});

describe("cell ranges", () => {
  it("extends the current range, else from the given anchor", () => {
    const first = extendCellRange(undefined, cell("r3"), cell("r1", "name"));
    expect(first).toEqual([{ anchor: cell("r1", "name"), focus: cell("r3") }]);
    expect(extendCellRange(first, cell("r4"), cell("r9"))).toEqual([
      { anchor: cell("r1", "name"), focus: cell("r4") },
    ]);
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
