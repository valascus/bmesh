import { describe, expect, it } from "vitest";
import type { BulkAction, GridState, RowAction } from "../index";
import { Operator, deserializeSelection, serializeSelection } from "../index";
import type { Query, Selection } from "../index";

interface Row {
  id: string;
  status: "break" | "matched";
  amount: number;
}

const query: Query<Row> = {
  range: { kind: "offset", offset: 0, limit: 50 },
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

  it("serializes all-matching selections with their query", () => {
    const selection: Selection<Row> = {
      kind: "all-matching",
      query,
      excludedRowIds: new Set(["c"]),
    };

    expect(serializeSelection(selection)).toEqual({
      kind: "all-matching",
      query,
      excludedRowIds: ["c"],
    });
    const restored = deserializeSelection(serializeSelection(selection));
    expect(restored.kind).toBe("all-matching");
    if (restored.kind === "all-matching") {
      expect(restored.query).toBe(query);
      expect([...restored.excludedRowIds]).toEqual(["c"]);
    }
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
      version: 1,
      columns: { order: ["status", "amount"], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "amount", direction: "desc" }],
      filter: query.filter,
      groupBy: [{ field: "status" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: serializeSelection({ kind: "all-matching", query, excludedRowIds: new Set() }),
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

  it("passes an all-matching selection query to a bulk action", () => {
    const allMatchingSelection: Selection<Row> = {
      kind: "all-matching",
      query,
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
        expect(selection.query).toBe(query);
      },
    };

    bulkAction.onClick(allMatchingSelection);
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
      query,
      excludedRowIds: new Set(["c"]),
    };

    const serialized = serializeSelection(selection);

    expect(serialized).not.toHaveProperty("rowAnchorId");
  });
});
