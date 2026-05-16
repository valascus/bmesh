import { describe, expect, it } from "vitest";
import type { GridState } from "../selection/selection";
import type { NormalizedColumn } from "./column-overlay";
import { computeColumnLayout } from "./column-layout";

interface Row {
  amount: number;
  name: string;
  status: string;
}

const normalized: NormalizedColumn<Row>[] = [
  {
    kind: "schema",
    id: "amount",
    copyable: true,
    column: { id: "amount", field: "amount", type: "number" },
  },
  {
    kind: "schema",
    id: "name",
    copyable: true,
    column: { id: "name", field: "name", type: "string" },
  },
  {
    kind: "schema",
    id: "status",
    copyable: true,
    column: { id: "status", field: "status", type: "string" },
    overlay: { id: "status", pinned: "end", width: 80 },
  },
  {
    kind: "view-only",
    id: "row-actions",
    copyable: false,
    overlay: { id: "row-actions", type: "actions", actions: [] },
  },
];

const emptyColumnState: GridState<Row>["columns"] = {
  order: [],
  widths: {},
  hidden: [],
  pinned: {},
};

describe("computeColumnLayout", () => {
  it("uses normalized order when state.order is empty", () => {
    const layout = computeColumnLayout(normalized, emptyColumnState, { defaultWidth: 120 });
    expect(layout.visibleMain.map((c) => c.id)).toEqual(["amount", "name", "row-actions"]);
    expect(layout.visibleEnd.map((c) => c.id)).toEqual(["status"]);
  });

  it("overlay default width seeds widths when state omits a column", () => {
    const layout = computeColumnLayout(normalized, emptyColumnState, { defaultWidth: 120 });
    expect(layout.widths.status).toBe(80);
    expect(layout.widths.amount).toBe(120);
  });

  it("state.widths overrides overlay default", () => {
    const layout = computeColumnLayout(
      normalized,
      { ...emptyColumnState, widths: { status: 200 } },
      { defaultWidth: 120 },
    );
    expect(layout.widths.status).toBe(200);
  });

  it("state.pinned overrides overlay-default pin", () => {
    const layout = computeColumnLayout(
      normalized,
      { ...emptyColumnState, pinned: { status: "start" } },
      { defaultWidth: 120 },
    );
    expect(layout.visibleStart.map((c) => c.id)).toEqual(["status"]);
    expect(layout.visibleEnd).toEqual([]);
  });

  it("state.hidden excludes a column from any visible bucket", () => {
    const layout = computeColumnLayout(
      normalized,
      { ...emptyColumnState, hidden: ["name"] },
      { defaultWidth: 120 },
    );
    expect(layout.visibleMain.map((c) => c.id)).toEqual(["amount", "row-actions"]);
    expect(layout.hidden.map((c) => c.id)).toEqual(["name"]);
  });

  it("state.order reorders columns; unknown ids are appended", () => {
    const layout = computeColumnLayout(
      normalized,
      { ...emptyColumnState, order: ["row-actions", "name"] },
      { defaultWidth: 120 },
    );
    // status pinned end stays in visibleEnd; main respects state.order then unknown amount appended.
    expect(layout.visibleMain.map((c) => c.id)).toEqual(["row-actions", "name", "amount"]);
  });

  it("totalWidth sums visible columns only", () => {
    const layout = computeColumnLayout(normalized, emptyColumnState, { defaultWidth: 100 });
    // amount(100) + name(100) + row-actions(100) + status(80) = 380
    expect(layout.totalWidth).toBe(380);
  });
});
