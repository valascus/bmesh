import { describe, expect, it } from "vitest";
import type { ActionContext, AllMatchingScope, BulkAction, GridState, RowAction } from "../index";
import { Operator, deserializeSelection, serializeSelection } from "../index";
import type { Selection } from "../index";
import { getSelectedRowCount, isRowSelected } from "../index";

interface Row {
  id: string;
  status: "break" | "matched";
  amount: number;
}

const scope: AllMatchingScope<Row> = {
  filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
};

describe("selection and grid state types", () => {
  it("serializes and deserializes explicit selections", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set(["a", "b"]),
      ranges: [
        { anchor: { rowId: "a", columnId: "amount" }, focus: { rowId: "b", columnId: "amount" } },
      ],
    };

    const serialized = serializeSelection(selection);
    const restored = deserializeSelection(serialized);

    expect(serialized).toEqual({
      kind: "explicit",
      rowIds: ["a", "b"],
      ranges: [
        { anchor: { rowId: "a", columnId: "amount" }, focus: { rowId: "b", columnId: "amount" } },
      ],
    });
    expect(restored.kind).toBe("explicit");
    if (restored.kind === "explicit") {
      expect([...restored.rowIds]).toEqual(["a", "b"]);
    }
  });

  it("round-trips range selections for the row-actions column id", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set(["a", "b"]),
      ranges: [
        {
          anchor: { rowId: "a", columnId: "row-actions" },
          focus: { rowId: "b", columnId: "row-actions" },
        },
      ],
    };

    const serialized = serializeSelection(selection);
    const restored = deserializeSelection(serialized);

    expect(serialized).toEqual({
      kind: "explicit",
      rowIds: ["a", "b"],
      ranges: [
        {
          anchor: { rowId: "a", columnId: "row-actions" },
          focus: { rowId: "b", columnId: "row-actions" },
        },
      ],
    });
    expect(restored.kind).toBe("explicit");
    if (restored.kind === "explicit") {
      expect(restored.ranges).toEqual(selection.ranges);
    }
  });

  it("serializes all-matching selections with their scope", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope,
      excludedRowIds: new Set(["c"]),
    };

    expect(serializeSelection(selection)).toEqual({
      kind: "all-matching",
      scope,
      excludedRowIds: ["c"],
    });
    const restored = deserializeSelection(serializeSelection(selection));
    expect(restored.kind).toBe("all-matching");
    if (restored.kind === "all-matching") {
      expect(restored.scope).toEqual(scope);
      expect([...restored.excludedRowIds]).toEqual(["c"]);
    }
  });

  it("serializes an all-matching selection with no filter (select-all, no active filter)", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(),
    };
    expect(serializeSelection(selection)).toEqual({
      kind: "all-matching",
      scope: {},
      excludedRowIds: [],
    });
  });

  it("omits optional range selections when serializing explicit selections without ranges", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set(["a"]),
    };

    expect(serializeSelection(selection)).toEqual({ kind: "explicit", rowIds: ["a"] });
  });

  it("composes grid state and row/bulk action types", () => {
    const state: GridState<Row> = {
      version: 3,
      columns: { order: ["status", "amount"], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "amount", direction: "desc" }],
      filter: scope.filter,
      groupBy: [{ field: "status" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: serializeSelection({ kind: "all-matching", scope, excludedRowIds: new Set() }),
    };

    const rowAction: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: (row) => {
        expect(row.id).toBeDefined();
      },
    };
    const bulkAction: BulkAction<Row> = {
      id: "write-off",
      label: "Write off",
      scope: "bulk",
      onClick: (selection) => {
        expect(selection.kind).toBeDefined();
      },
    };

    expect(state.selection.kind).toBe("all-matching");
    expect(rowAction.scope).toBe("row");
    expect(bulkAction.scope).toBe("bulk");
  });

  it("invokes a row action with a row and an ActionContext", () => {
    let received: { hasApi: boolean; refreshed: boolean } | undefined;
    const action: RowAction<Row> = {
      id: "open",
      label: "Open",
      scope: "row",
      onClick: (row, ctx) => {
        ctx.refresh();
        received = { hasApi: ctx.gridApi !== undefined, refreshed: true };
        expect(row.id).toBeDefined();
      },
    };
    const ctx: ActionContext<Row> = {
      gridApi: {} as never,
      refresh: () => {},
      closeMenu: () => {},
    };
    void action.onClick({ id: "a", status: "break", amount: 1 }, ctx);
    expect(received).toEqual({ hasApi: true, refreshed: true });
  });

  it("invokes a bulk action with a selection and an ActionContext", () => {
    const action: BulkAction<Row> = {
      id: "write-off",
      label: "Write off",
      scope: "bulk",
      visible: (selection, ctx) => selection.kind === "explicit" && ctx.gridApi !== undefined,
      onClick: (selection, ctx) => {
        expect(selection.kind).toBeDefined();
        ctx.closeMenu();
      },
    };
    const ctx: ActionContext<Row> = {
      gridApi: {} as never,
      refresh: () => {},
      closeMenu: () => {},
    };
    expect(action.visible?.({ kind: "explicit", rowIds: new Set() }, ctx)).toBe(true);
    void action.onClick({ kind: "explicit", rowIds: new Set(["a"]) }, ctx);
  });

  it("passes an all-matching selection scope to a bulk action", () => {
    const allMatchingSelection: Selection<Row> = {
      kind: "all-matching",
      scope,
      excludedRowIds: new Set(),
    };
    const bulkAction: BulkAction<Row> = {
      id: "write-off",
      label: "Write off",
      scope: "bulk",
      onClick: (selection) => {
        if (selection.kind !== "all-matching") {
          throw new Error("expected all-matching selection");
        }
        expect(selection.scope).toBe(scope);
      },
    };

    const ctx: ActionContext<Row> = {
      gridApi: {} as never,
      refresh: () => {},
      closeMenu: () => {},
    };
    bulkAction.onClick(allMatchingSelection, ctx);
  });

  it("includes rowAnchorId in explicit selections", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set(["a", "b"]),
      ranges: [
        { anchor: { rowId: "a", columnId: "amount" }, focus: { rowId: "b", columnId: "amount" } },
      ],
      rowAnchorId: "a",
    };

    const serialized = serializeSelection(selection);
    const restored = deserializeSelection(serialized);

    expect(serialized).toEqual({
      kind: "explicit",
      rowIds: ["a", "b"],
      ranges: [
        { anchor: { rowId: "a", columnId: "amount" }, focus: { rowId: "b", columnId: "amount" } },
      ],
      rowAnchorId: "a",
    });
    expect(restored.kind).toBe("explicit");
    if (restored.kind === "explicit") {
      expect(restored.rowAnchorId).toBe("a");
    }
  });

  it("round-trips an explicit empty string rowAnchorId when present", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set([""]),
      rowAnchorId: "",
    };

    const serialized = serializeSelection(selection);
    const restored = deserializeSelection(serialized);

    expect(serialized).toEqual({ kind: "explicit", rowIds: [""], rowAnchorId: "" });
    expect(restored.kind).toBe("explicit");
    if (restored.kind === "explicit") {
      expect(restored.rowAnchorId).toBe("");
    }
  });

  it("omits rowAnchorId when not provided in explicit selections", () => {
    const selection: Selection<Row> = {
      kind: "explicit",
      rowIds: new Set(["a", "b"]),
      ranges: [
        { anchor: { rowId: "a", columnId: "amount" }, focus: { rowId: "b", columnId: "amount" } },
      ],
    };

    const serialized = serializeSelection(selection);

    expect(serialized).not.toHaveProperty("rowAnchorId");
  });

  it("does not include rowAnchorId in all-matching selections", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope,
      excludedRowIds: new Set(["c"]),
    };

    const serialized = serializeSelection(selection);

    expect(serialized).not.toHaveProperty("rowAnchorId");
  });
});

describe("isRowSelected", () => {
  it("reports membership for explicit selections by rowId", () => {
    const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a", "b"]) };
    expect(isRowSelected(selection, "a")).toBe(true);
    expect(isRowSelected(selection, "z")).toBe(false);
  });

  it("treats every data row as selected for all-matching except excluded ids", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c"]),
    };
    expect(isRowSelected(selection, "a")).toBe(true);
    expect(isRowSelected(selection, "c")).toBe(false);
  });
});

describe("getSelectedRowCount", () => {
  it("counts explicit selections regardless of precision", () => {
    const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a", "b"]) };
    expect(getSelectedRowCount(selection, 100, "exact")).toEqual({ count: 2, precision: "exact" });
  });

  it("computes exact all-matching count as totalCount minus excluded", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c", "d"]),
    };
    expect(getSelectedRowCount(selection, 50, "exact")).toEqual({ count: 48, precision: "exact" });
  });

  it("reports approximate all-matching count with approximate precision", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["c"]),
    };
    expect(getSelectedRowCount(selection, 1000, "approximate")).toEqual({
      count: 999,
      precision: "approximate",
    });
  });

  it("returns undefined count when precision is none", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(),
    };
    expect(getSelectedRowCount(selection, undefined, "none")).toEqual({
      count: undefined,
      precision: "none",
    });
  });

  it("clamps all-matching count at zero when more are excluded than total", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["a", "b", "c"]),
    };
    expect(getSelectedRowCount(selection, 2, "exact")).toEqual({ count: 0, precision: "exact" });
  });
});
