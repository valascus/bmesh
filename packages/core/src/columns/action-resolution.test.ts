import { describe, expect, it } from "vitest";
import { resolveBulkActionState, resolveRowActionState } from "./action-resolution";
import type { ActionContext, BulkAction, RowAction, Selection } from "../index";

interface Row {
  id: string;
  status: "break" | "matched";
}

const ctx: ActionContext<Row> = { gridApi: {} as never, refresh: () => {}, closeMenu: () => {} };

describe("resolveRowActionState", () => {
  const base: RowAction<Row> = { id: "open", label: "Open", scope: "row", onClick: () => {} };

  it("defaults to visible and enabled", () => {
    expect(resolveRowActionState<Row>(base, { id: "a", status: "break" }, ctx)).toEqual({
      visible: true,
      disabled: false,
    });
  });

  it("honors visible and disabled predicates with the row and ctx", () => {
    const action: RowAction<Row> = {
      ...base,
      visible: (row) => row.status === "break",
      disabled: (row) => row.status === "matched",
    };
    expect(resolveRowActionState<Row>(action, { id: "a", status: "matched" }, ctx)).toEqual({
      visible: false,
      disabled: true,
    });
  });
});

describe("resolveBulkActionState", () => {
  const base: BulkAction<Row> = { id: "x", label: "X", scope: "bulk", onClick: () => {} };
  const selection: Selection<Row> = { kind: "explicit", rowIds: new Set(["a"]) };

  it("defaults to visible and enabled", () => {
    expect(resolveBulkActionState(base, selection, ctx)).toEqual({
      visible: true,
      disabled: false,
    });
  });

  it("disables when the selection is empty by an explicit predicate", () => {
    const action: BulkAction<Row> = {
      ...base,
      disabled: (sel) => sel.kind === "explicit" && sel.rowIds.size === 0,
    };
    const empty: Selection<Row> = { kind: "explicit", rowIds: new Set() };
    expect(resolveBulkActionState(action, empty, ctx)).toEqual({ visible: true, disabled: true });
  });
});
