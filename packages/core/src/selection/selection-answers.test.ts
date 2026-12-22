/** Answers about ids, groups and counts that changed while they were on their way (DV-05-23). */
import { describe, expect, it } from "vitest";
import { toggleGroupSelection } from "./group-selection";
import { materialiseSelection } from "./materialise";
import { Sel } from "./sel";
import { scopedSelection } from "./selection-store";
import { getSelectionSummary } from "./selection-summary";
import { byCcy, ccyKey, groupId, ids, setup } from "./selection-server.harness";

describe("an answer speaks for the moment it was asked at", () => {
  it("T-SL-42 an id selected while other groups are being read gets its group", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    t.grid.selectRows(["r12"]); // GBP too
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "none");
    expect(ids(t.grid)).toEqual([]);
  });

  it("T-SL-43 an unticked id whose group is still being read follows its group afterwards", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectAllMatching();
    t.hold("resolve-paths");
    t.grid.deselectRows(["r8"]);
    await t.drain();
    t.grid.deselectRows(["r12"]); // GBP, not loaded either
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    expect(Sel.triState(t.grid.getSelection(), ccyKey("GBP"))).toBe("all");
    const rows = await materialiseSelection(t.grid, { limit: 1000 });
    expect(rows.status === "ready" && rows.rows.length).toBe(400);
  });

  it("T-SL-44 materialise before the groups of ids are known: the group still shows them", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectRows(["r8"]); // GBP, not loaded
    await materialiseSelection(t.grid, { limit: 10 });
    await t.drain();
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    expect(Sel.triState(t.grid.getSelection(), ccyKey("GBP"))).toBe("partial");
    // One click ticks the whole group: 100 rows, of which r8 is one.
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"));
    expect(t.grid.getSelectionCount().value).toBe(100);
  });

  it("T-SL-45 a late answer about groups does not undo a live move", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    const before = { id: "r8", amount: "8.10", ccy: "GBP", side: "bank" };
    t.change("r8", { ccy: "EUR" });
    t.patch({
      kind: "row-update",
      rowId: "r8",
      previousRow: before,
      row: { ...before, ccy: "EUR" },
    } as never);
    await t.drain();
    t.release("resolve-paths");
    await t.drain(20);
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("EUR"));
  });

  it("T-SL-46 unticking rows of a group without a count lowers an exact count", async () => {
    const groupBy = [{ field: "ccy" as const }, { field: "side" as const }];
    const t = setup({ initialState: { groupBy } as never }, (a) => ({
      ...a,
      // E-67: a server that does not count its groups.
      getRows: async (q, ctx) => {
        const answer = await a.getRows(q, ctx);
        if (!answer.ok || answer.value.kind !== "grouped") return answer;
        const groups = answer.value.groups.map((g) => ({ ...g, rowCount: undefined as never }));
        return { ok: true, value: { ...answer.value, groups } };
      },
    }));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "bank"));
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.refresh();
    await t.drain(20);
    expect(t.grid.getSelectionCount()).toEqual({ value: 100, precision: "exact" });
    for (const id of ["r0", "r4", "r8"]) t.grid.deselectRows([id]);
    const { value, precision } = t.grid.getSelectionCount();
    expect(precision === "exact" ? value : 97).toBe(97);
  });

  it("T-SL-47 unticking a ticked row that moved into a ticked group counts it once", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.selectRows(["r1"]); // EUR
    await t.drain();
    expect(t.grid.getSelectionCount()).toEqual({ value: 101, precision: "exact" });
    const row = (ccy: string) => ({ id: "r1", amount: "1.10", ccy, side: "ledger" });
    t.change("r1", { ccy: "GBP" });
    t.patch({ kind: "row-update", rowId: "r1", previousRow: row("EUR"), row: row("GBP") } as never);
    t.grid.toggleGroup(groupId(t.grid, "EUR"));
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain(20);
    expect(t.grid.getSelectionCount()).toEqual({ value: 101, precision: "exact" });
    t.grid.deselectRows(["r1"]);
    const { value, precision } = t.grid.getSelectionCount();
    expect(precision === "exact" ? value : 100).toBe(100);
  });

  it("T-SL-48 an unticked row that leaves its group and comes back stays unticked", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.toggleGroup(groupId(t.grid, "GBP"));
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.deselectRows(["r0"]);
    expect(t.grid.isRowSelected("r0")).toBe(false);
    const row = (ccy: string) => ({ id: "r0", amount: "0.10", ccy, side: "bank" });
    for (const [from, to] of [
      ["GBP", "EUR"],
      ["EUR", "GBP"],
    ] as const) {
      t.change("r0", { ccy: to });
      t.patch({ kind: "row-update", rowId: "r0", previousRow: row(from), row: row(to) } as never);
      await t.drain();
    }
    expect(t.grid.isRowSelected("r0")).toBe(false);
  });

  it("T-SL-58 no request is sent after stop", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "EUR"), "all");
    t.hold("resolve-paths");
    t.grid.selectRows(["r8"]);
    await t.drain();
    t.log.length = 0;
    t.grid.stop();
    t.release("resolve-paths");
    await t.drain();
    expect(t.log).toEqual([]);
  });

  it("T-SL-61 a failed look-up is asked again on a quiet grid", async () => {
    let failing = true;
    const t = setup({ initialState: { groupBy: byCcy } as never }, (a) => ({
      ...a,
      getRows: async (q, ctx) =>
        failing && ctx?.reason?.kind === "aux"
          ? { ok: false, error: { kind: "network", message: "HTTP 500" } }
          : a.getRows(q, ctx),
    }));
    await t.drain();
    t.grid.selectRows(["r8"]);
    await t.drain();
    expect(t.grid.getSnapshot().selectionResolving).toBe(true);
    failing = false;
    await t.drain(30); // nothing lands and nobody touches the grid
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("GBP"));
  });

  it("T-SL-62 after a refresh, rows that the view does not show are looked up again", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    t.grid.selectRows(["r8"]);
    await t.drain();
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("GBP"));
    t.change("r8", { ccy: "EUR", amount: "9.99" }); // no patch
    t.log.length = 0;
    t.grid.refresh();
    await t.drain(20);
    expect(t.log.filter((op) => op === "resolve-paths")).toHaveLength(1);
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("EUR"));
    expect(t.grid.getSelectedRows().rows.map((r) => r.amount)).toEqual(["9.99"]);
    // A row that is gone is not asked for with every gesture.
    t.grid.selectRows(["gone"]);
    await t.drain(20);
    t.log.length = 0;
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    expect(t.grid.getSnapshot().selectionResolving).toBeUndefined();
    await t.drain(20);
    expect(t.log).not.toContain("resolve-paths");
  });

  it("T-SL-62 a grouping by a copy that a refresh did not confirm is checked", async () => {
    const t = setup({ blockCache: { maxBlocks: 4 } });
    t.grid.setViewport({ height: 200 } as never);
    await t.drain();
    t.grid.selectRows(["r8"]);
    t.grid.setViewport({ scrollTop: 10_000 });
    await t.drain();
    t.change("r8", { ccy: "EUR" }); // no patch
    t.grid.refresh();
    await t.drain(20);
    t.grid.setGroupBy(byCcy);
    await t.drain(20);
    expect(t.grid.getSelection().include.get("r8")).toBe(ccyKey("EUR"));
  });

  it("T-SL-49 a sum that a patch overtook is not exact; one that a landing overtook is", async () => {
    const aggregations = [{ field: "amount" as const, function: "sum" as const, as: "amount" }];
    for (const patched of [true, false]) {
      const t = setup();
      await t.drain();
      t.grid.selectAllMatching();
      t.hold("selection-summary");
      const pending = getSelectionSummary(t.grid, { aggregations });
      await t.drain();
      if (patched) {
        const row = { id: "r1", amount: "1.10", ccy: "EUR", side: "ledger" };
        const next = { ...row, amount: "9.99" };
        t.patch({ kind: "row-update", rowId: "r1", previousRow: row, row: next } as never);
      } else t.grid.setViewport({ scrollTop: 9_000 });
      await t.drain();
      t.release("selection-summary");
      const summary = await pending;
      expect(summary.ok && summary.value.precision).toBe(patched ? "approximate" : "exact");
    }
  });

  it("T-SL-63 a count is not exact after an invalidate that came with a new query", async () => {
    const t = setup({ selection: scopedSelection({ onQueryChange: "follow" }) }, (a) => ({
      ...a,
      countSelection: undefined as never,
    }));
    await t.drain();
    t.grid.selectAllMatching();
    t.grid.setGroupBy(byCcy);
    await t.drain();
    expect(t.grid.getSelectionCount().precision).toBe("exact");
    t.invalidate();
    t.grid.setGroupBy([{ field: "side" }]);
    expect(t.grid.getSelectionCount().precision).not.toBe("exact");
  });
});
