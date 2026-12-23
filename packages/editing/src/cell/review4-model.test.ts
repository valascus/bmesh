/** Fourth review, part 3: rows that go and come back, while nothing loads (the random test exempts more than it says). */
import { describe, expect, it } from "vitest";
import type { LivePatch } from "@bmesh/core";
import { flush, mountCells, type CellHarness, type Item } from "./cell.harness";

type H = CellHarness;
const phaseOf = (h: H, rowId: string, columnId: string): string | undefined =>
  h.session.getEditing().find((c) => c.rowId === rowId && c.columnId === columnId)?.phase;
const save = (h: H, columnId: string, value: unknown): void => {
  h.edit("r1", columnId, value);
  void h.session.commit("enter");
};
const goAndCome = (h: H, change: Partial<Item>): void => {
  const [row] = h.server.rows.splice(1, 1);
  h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
  const next = { ...row!, ...change };
  h.server.rows.splice(1, 0, next);
  h.emit([{ kind: "row-insert", rowId: "r1", row: next, index: 1 }]);
};
const cellPatch = (field: keyof Item, value: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId: "r1",
  field: field as "name",
  value,
  previousValue: null,
});
const shows = (h: H, field: keyof Item): string => phaseOf(h, "r1", field) ?? h.shown("r1", field);

describe("R4 a row that goes and comes back in one frame", () => {
  it("R4-30 with a new value and a patch behind it", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    goAndCome(h, { name: "Back" });
    h.server.rows[1] = { ...h.server.rows[1]!, name: "Later" };
    h.emit([cellPatch("name", "Later")]);
    await h.settle();
    expect(shows(h, "name")).toBe("Later");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("R4-31 while a query loads: once it has loaded the row is the server's", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "amount", "50");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.holdReads = true;
    h.api.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    goAndCome(h, { name: "Back", amount: "51" });
    await flush();
    h.scheduler.tick();
    await flush();
    const during = { name: shows(h, "name"), amount: shows(h, "amount") };
    h.holdReads = false;
    while (h.reads.length > 0) h.reads[0]!.answer();
    await h.settle();
    expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
    expect(h.session.getEditing()).toEqual([]);
    expect(during, "during the load").toEqual({ name: "unknown", amount: "unknown" }); // marked
  });

  it("R4-32 a save sent before the row went, answered after it is back with another value", async () => {
    for (const echo of [true, false]) {
      const h = await mountCells({ rows: 3, live: true });
      h.server.stream = echo;
      save(h, "amount", "50");
      const row = h.saves[0]!.handle();
      goAndCome(h, { amount: "70" });
      h.saves[0]!.answer(row);
      await h.settle();
      await h.settle();
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
      expect(h.session.getEditing()).toEqual([]);
    }
  });

  it("R4-33 a status that the grouping uses, saved: the row goes to its group with the value", async () => {
    for (const afterEdit of ["hold", "move"] as const) {
      const h = await mountCells({ rows: 4, live: true, afterEdit });
      h.api.setGroupBy([{ field: "status" }] as never);
      h.api.expandAllGroups();
      await h.settle();
      save(h, "status", "matched");
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      await h.settle();
      expect(h.api.getRow("r1")).toEqual(h.server.rows[1]);
      expect(h.session.getEditing()).toEqual([]);
    }
  });
});
