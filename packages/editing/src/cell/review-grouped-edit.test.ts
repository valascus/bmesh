/**
 * Review of the rule for live changes in grouped views (ADR-0003) where cells are edited: a save that costs no
 * request leaves nothing old on screen, whatever answer lands after it (DV-12-8, DV-12-24).
 */
import { describe, expect, it } from "vitest";
import { mountCells, type CellHarness, type Item } from "./cell.harness";

const start = async (live: boolean): Promise<CellHarness> => {
  const h = await mountCells({ rows: 6, live });
  h.server.stream = false;
  h.server.rows = h.server.rows.map((row, i) => (i > 3 ? { ...row, status: "matched" } : row));
  h.api.setGroupBy([{ field: "status" }] as never);
  h.api.setSort([{ field: "amount", direction: "asc" }] as never);
  h.api.expandAllGroups();
  await h.settle();
  h.grouped.length = 0;
  return h;
};
const commit = (h: CellHarness, columnId: string, draft: unknown): void => {
  h.edit("r0", columnId, draft);
  void h.session.commit("enter");
};
const groups = (h: CellHarness): string[] =>
  h.api
    .getSnapshot()
    .rows.flatMap((r) =>
      r.kind === "group" ? [`${String(r.group.key)}:${r.group.rowCount}`] : [],
    );
/** Long enough for a read that waits for its second. */
const later = async (h: CellHarness): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    h.scheduler.advance(1_100);
    await h.settle();
  }
};

describe("T-RV-30 saves in a grouped view", () => {
  for (const live of [false, true]) {
    it(`a save of an unnamed field during a refresh stays (${live ? "live" : "polled"})`, async () => {
      const h = await start(live);
      commit(h, "name", "new");
      h.api.refresh(); // reads the rows as they are before the save
      await h.settle();
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      await later(h);
      expect(h.api.getRow("r0")?.name).toBe("new");
      expect(h.session.getView().marks).toEqual([]);
    });

    it(`the server changes the group with the save of another field (${live ? "live" : "polled"})`, async () => {
      const h = await start(live);
      commit(h, "name", "new");
      const save = h.saves[0]!;
      const before = h.server.rows[0]!;
      save.handle();
      // A rule of the server: a named item is matched.
      const row: Item = { ...before, name: "new", status: "matched" };
      h.server.rows[0] = row;
      save.answer(row);
      await h.settle();
      await later(h);
      expect(groups(h)).toEqual(["matched:3", "open:3"]);
    });
  }

  it("a colleague's change of the sort, between the save and its answer, moves the row", async () => {
    const h = await start(true);
    commit(h, "name", "new");
    const before = h.server.rows[0]!;
    const theirs = { ...before, amount: "99.00" };
    h.server.rows[0] = theirs;
    h.emit([{ kind: "row-update", rowId: "r0", row: theirs, previousRow: before }]);
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    await later(h);
    expect(h.api.getRow("r0")).toMatchObject({ name: "new", amount: "99.00" });
    const order = h.api.getSnapshot().rows.flatMap((r) => (r.kind === "data" ? [r.rowId] : []));
    expect(order.indexOf("r0")).toBeGreaterThan(order.indexOf("r3"));
  });

  it("a save of the group during a stream: read at once, and right at the end", async () => {
    const h = await start(true);
    const stream = (n: number): void => {
      const before = h.server.rows[1]!;
      const row = { ...before, amount: `${n}.00` };
      h.server.rows[1] = row;
      h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: before }]);
    };
    for (let i = 0; i < 5; i += 1) {
      stream(50 + i);
      await h.settle();
      h.scheduler.advance(100);
    }
    h.grouped.length = 0;
    commit(h, "status", "matched");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.grouped.filter((kind) => kind === "top")).toHaveLength(1);
    expect(groups(h)).toEqual(["matched:3", "open:3"]);
    await later(h);
    expect(h.api.getRow("r1")?.amount).toBe("54.00");
  });
});
