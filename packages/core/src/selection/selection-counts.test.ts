/** Counts that a live patch makes uncertain, views kept in the cache, and ids of lines. */
import { describe, expect, it } from "vitest";
import { ok } from "../adapter/errors";
import { getChildRowId } from "../grid/render-row";
import { open } from "../fetch/soak.harness";
import { childRows } from "../rows/child-rows";
import { materialiseSelection } from "./materialise";
import { byCcy, eq, groupId, ids, makeRows, setup, type Row } from "./selection-server.harness";
import { selectRange } from "./range-resolver";
import { toggleGroupSelection } from "./group-selection";
import { scopedSelection } from "./selection-store";

type Server = ReturnType<typeof setup>;
/** The row gets another value on the server, and a patch says so. */
const update = (
  t: Server,
  id: string,
  values: Partial<Row>,
  kind: "row-update" | "cell-update",
) => {
  const before = t.rows().find((r) => r.id === id)!;
  t.change(id, values);
  if (kind === "row-update") {
    t.patch({ kind, rowId: id, row: { ...before, ...values }, previousRow: before });
    return;
  }
  for (const [field, value] of Object.entries(values)) {
    t.patch({
      kind,
      rowId: id,
      field: field as "ccy",
      value,
      previousValue: before[field as keyof Row],
    });
  }
};
const read = async (t: Server) => {
  const pending = materialiseSelection(t.grid, { limit: 5000 });
  await t.drain();
  const result = await pending;
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result.rows;
};

for (const kind of ["cell-update", "row-update"] as const) {
  describe(`a ${kind} of the field that the filter names`, () => {
    it("T-SL-77 in the view: a count said to be exact is what the action gets", async () => {
      const t = setup({}, undefined, makeRows(40));
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      t.grid.selectAllMatching();
      update(t, "r1", { ccy: "GBP" }, kind);
      await t.drain();
      const { value, precision } = t.grid.getSelectionCount();
      const rows = await read(t);
      expect(precision === "exact" ? value : rows.length).toBe(rows.length);
    });

    it("T-SL-77 a count that the server gave is asked again after the next patch", async () => {
      const t = setup({}, undefined, makeRows(40));
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      t.grid.selectAllMatching();
      for (const [id, count] of [
        ["r1", 9],
        ["r5", 8],
      ] as const) {
        update(t, id, { ccy: "GBP" }, kind);
        expect(t.grid.getSelectionCount().precision).toBe("approximate");
        await t.drain();
        expect(t.grid.getSelectionCount()).toEqual({ value: count, precision: "exact" });
      }
      // A value that the filter does not name changes no count, and asks nothing.
      const sent = t.log.length;
      update(t, "r9", { amount: "5" }, kind);
      expect(t.grid.getSelectionCount().precision).toBe("exact");
      await t.drain();
      expect(t.log.length).toBe(sent);
    });

    it("T-SL-77 while another filter is on: the kept view does not count the row", async () => {
      const t = setup({}, undefined, makeRows(40));
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      t.grid.setFilter(undefined);
      await t.drain();
      update(t, "r1", { ccy: "GBP" }, kind);
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      const shown = t.grid.getSnapshot().rows.map((r) => r.rowId);
      t.grid.selectAllMatching();
      await t.drain();
      const { value, precision } = t.grid.getSelectionCount();
      const rows = await read(t);
      expect({ shown: shown.includes("r1"), count: precision === "exact" ? value : 9 }).toEqual({
        shown: false,
        count: rows.length,
      });
    });
  });
}

describe("a query change that is undone before its answer", () => {
  for (const kind of ["cell-update", "row-update"] as const) {
    it(`T-SL-77 a ${kind} meanwhile: a count said to be exact is what the action gets`, async () => {
      const t = setup({}, undefined, makeRows(40));
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      t.hold("rows");
      t.grid.setFilter(undefined);
      await t.drain();
      update(t, "r1", { ccy: "GBP" }, kind);
      await t.drain();
      t.grid.setFilter(eq("ccy", "EUR"));
      await t.drain();
      t.release("rows");
      await t.drain();
      t.grid.selectAllMatching();
      await t.drain();
      const { value, precision } = t.grid.getSelectionCount();
      const rows = await read(t);
      expect(precision === "exact" ? value : rows.length).toBe(rows.length);
    });
  }
});

describe("rows that come and go", () => {
  it.each([false, true])(
    "T-SL-77 a count is in doubt as soon as the patch is there, not with the next frame, grouped: %s",
    async (grouped) => {
      const t = setup({}, undefined, makeRows(40));
      if (grouped) t.grid.setGroupBy(byCcy);
      await t.drain();
      t.grid.selectAllMatching();
      expect(t.grid.getSelectionCount()).toEqual({ value: 40, precision: "exact" });
      const row = t.rows()[7]!;
      t.set(t.rows().filter((r) => r !== row));
      t.patch({ kind: "row-delete", rowId: row.id, row, index: 7 });
      expect(t.grid.getSelectionCount().precision).toBe("approximate");
      await t.drain();
      expect(t.grid.getSelectionCount()).toEqual({ value: 39, precision: "exact" });
    },
  );
});

describe("a row that was unticked under a select-all", () => {
  // Selection seed 910159: it was taken off the count once more, and that was said to be exact.
  it.each([true, false])(
    "T-SL-77 leaves the filter, and the list is read again, the server counts: %s",
    async (counts) => {
      const t = await open(
        Array.from({ length: 30 }, () => ({})),
        { pagination: "cursor", select: {}, counts },
        { selection: scopedSelection() },
      );
      const count = () => t.grid.getSelectionCount();
      t.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 10 } });
      await t.clock.run(1000);
      t.grid.selectAllMatching();
      t.grid.deselectRows(["r15", "r16"]);
      expect(count()).toEqual({ value: 18, precision: "exact" });
      const [gone, row] = ["r20", "r15"].map((id) => t.server.rows.find((r) => r.id === id)!);
      t.server.rows = t.server.rows.map((r) => (r === row ? { ...row, n: 1 } : r));
      t.server.emit([
        { kind: "cell-update", rowId: "r15", field: "n", value: 1, previousValue: 15 },
      ]);
      t.grid.deselectRows(["r17"]); // while nobody knows whether it is still in the list
      expect(count().precision).toBe("approximate");
      // A cursor list is read again for this one.
      t.server.rows = t.server.rows.filter((r) => r !== gone);
      t.server.emit([{ kind: "row-delete", rowId: "r20", row: gone!, index: 10 }]);
      await t.clock.run(2000);
      const { value, precision } = count();
      // r10 to r29 without the three and the deleted one.
      expect(counts || precision === "exact" ? value : 16).toBe(16);
      if (counts) expect(precision).toBe("exact");
    },
  );
});

describe("a group", () => {
  it("T-SL-77 ticked in the moment a row of it is deleted has no exact count yet", async () => {
    const t = setup({}, undefined, makeRows(40));
    t.grid.setGroupBy(byCcy);
    await t.drain();
    const row = t.rows()[1]!; // EUR
    t.set(t.rows().filter((r) => r !== row));
    t.patch({ kind: "row-delete", rowId: row.id, row, index: 1 });
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"), "all");
    expect(t.grid.getSelectionCount().precision).not.toBe("exact");
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 9, precision: "exact" });
  });
});

describe("lines", () => {
  const withLines = async () => {
    const t = setup(
      { childRows: childRows() },
      (a) => ({
        ...a,
        childCount: () => 1,
        getChildren: async (id) => ok([{ ...makeRows(1)[0]!, id: `line-${id}` }]),
      }),
      makeRows(8),
    );
    await t.drain();
    return t;
  };
  it("T-SL-78 the id of a line that is not on display is no row either (DV-05-22)", async () => {
    const t = await withLines();
    t.grid.selectRows(["r1", getChildRowId("r0", "line-r0")]);
    expect(t.grid.getSelectionCount()).toEqual({ value: 1, precision: "exact" });
  });
  it("T-RR-11 a range over open lines takes the rows only", async () => {
    const t = await withLines();
    t.grid.toggleChildren("r1");
    t.grid.toggleChildren("r3");
    await t.drain();
    t.grid.selectRows(["r0"]);
    void selectRange(t.grid, "r5");
    await t.drain();
    expect(ids(t.grid)).toEqual(["r0", "r1", "r2", "r3", "r4", "r5"]);
  });
  it("T-SL-78 a right click on a line keeps the select-all", async () => {
    const t = await withLines();
    t.grid.toggleChildren("r1");
    await t.drain();
    t.grid.selectAllMatching();
    // What `handleCellContextMenu` does on a row that is not selected.
    const line = getChildRowId("r1", "line-r1");
    if (!t.grid.isRowSelected(line)) t.grid.selectRows([line], { replace: true });
    expect(t.grid.getSelectionCount().value).toBe(8);
  });
});

describe("two in a row", () => {
  it("T-SL-79 groups ticked, a row unticked, a range over it, a move and a deletion: action = marks = count", async () => {
    const t = setup(
      { prefetchRows: 0, selection: scopedSelection({ onQueryChange: "follow" }) },
      undefined,
      makeRows(80),
    );
    await t.drain();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    t.grid.expandAllGroups();
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"));
    const eur = t.grid
      .getSnapshot()
      .rows.filter((r) => r.kind === "data")
      .map((r) => r.rowId);
    t.grid.deselectRows([eur[1]!]);
    void selectRange(t.grid, eur[4]!);
    await t.drain();
    update(t, eur[2]!, { ccy: "JPY" }, "row-update");
    await t.drain();
    const rows = (await read(t)).map((r) => r.id).sort();
    const marked = t
      .rows()
      .map((r) => r.id)
      .filter((id) => t.grid.isRowSelected(id))
      .sort();
    expect(rows).toEqual(marked);
    const { value, precision } = t.grid.getSelectionCount();
    if (precision === "exact") expect(value).toBe(rows.length);
  });
});
