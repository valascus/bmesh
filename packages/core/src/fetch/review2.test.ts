/** REVIEW2 reproductions: each test fails on the reviewed code and names one defect. */
import { describe, expect, it } from "vitest";
import { open, type Item } from "./review2-soak.harness";

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("REVIEW2", () => {
  it("REVIEW2-01 a grouped view that matches nothing asks once, not for ever", async () => {
    const g = await open(
      many(40, (i) => ({ region: `R${i % 4}` })),
      { groupBy: ["region"] },
    );
    g.log.length = 0;
    g.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 999 } });
    await g.clock.run(5000);
    expect(g.shown()).toEqual([]);
    expect(g.log.length).toBeLessThanOrEqual(2);
  });

  it("REVIEW2-02 a live delete does not freeze the window of a cursor view", async () => {
    const g = await open(many(60), { pagination: "cursor" });
    const row = g.server.rows[3]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 3 }]);
    await g.clock.run(1000);
    await g.scroll(30);
    expect(g.problems()).toEqual([]);
  });

  it("REVIEW2-03 a cell update that overtakes the answer with that row is not lost", async () => {
    const g = await open(many(300), { blockSize: 50 }, { enabled: false });
    g.grid.start();
    await g.clock.run(60); // read by the server, still on its way
    const row = g.server.rows[2]!;
    g.server.rows[2] = { ...row, v: 7 };
    g.server.emit([{ kind: "cell-update", rowId: "r2", field: "v", value: 7, previousValue: 0 }]);
    await g.clock.run(2000);
    expect(g.problems()).toEqual([]);
  });

  it("REVIEW2-04 a delete that overtakes the page of a cursor view is not lost", async () => {
    const g = await open(many(60), { pagination: "cursor" }, { enabled: false });
    g.grid.start();
    await g.clock.run(60);
    const row = g.server.rows[2]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 2 }]);
    await g.clock.run(2000);
    expect(g.problems()).toEqual([]);
  });

  it("REVIEW2-05 the first answer is not evicted and asked again when it holds more than maxBlocks", async () => {
    // maxBlocks 40, pageSize 10: the first request (500 rows) brings 50 blocks, more than are kept.
    const g = await open(many(1000), { blockSize: 10 });
    expect(g.problems()).toEqual([]);
    expect(g.log.map((r) => r.range)).toHaveLength(1);
  });

  it("REVIEW2-06 inline children: a refresh far below the group header asks for something", async () => {
    // One region with 30 accounts of 20 rows; the window sits between two accounts.
    const g = await open(
      many(600, (i) => ({
        region: "R0",
        account: `A${String(Math.floor(i / 20)).padStart(2, "0")}`,
      })),
      { groupBy: ["region", "account"], inline: true, native: false },
    );
    g.grid.expandAllGroups();
    await g.clock.run(1000);
    await g.scroll(300);
    expect(g.problems()).toEqual([]);
    g.server.rows = g.server.rows.map((r) => ({ ...r, v: 1 }));
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.log.length).toBeGreaterThan(0);
    expect(g.problems()).toEqual([]);
  });

  it("REVIEW2-07 a live delete does not freeze the window of a view without a count", async () => {
    const g = await open(many(60), { count: "none" });
    const row = g.server.rows[3]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 3 }]);
    await g.clock.run(1000);
    await g.scroll(20);
    await g.scroll(40);
    expect(g.problems()).toEqual([]);
  });

  for (const kind of ["row-insert", "row-delete"] as const) {
    it(`REVIEW2-08 a ${kind} in the first page of a cursor view with two pages keeps the rows`, async () => {
      const g = await open(many(150), { pagination: "cursor" }, { maxRowsPerRequest: 100 });
      await g.scroll(80); // the second page
      expect(g.grid.getLoadedRowIds()).toHaveLength(150);
      await g.scroll(0);
      const row =
        kind === "row-insert" ? { ...g.server.rows[5]!, id: "new", pos: 4.5 } : g.server.rows[5]!;
      if (kind === "row-insert") g.server.rows.splice(5, 0, row);
      else g.server.rows.splice(5, 1);
      g.server.emit([{ kind, rowId: row.id, row, index: 5 }]);
      await g.clock.run(2000);
      expect(g.problems()).toEqual([]);
    });
  }

  it("REVIEW2-09 a refresh of a cursor group reads its pages with new cursors", async () => {
    const g = await open(many(100), { groupBy: ["region"], pagination: "cursor", native: false });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    for (const at of [20, 40, 60, 89]) await g.scroll(at);
    expect(g.problems()).toEqual([]);
    g.server.rows.unshift({ ...g.server.rows[0]!, id: "new", pos: -1 });
    g.grid.refresh();
    await g.clock.run(5000);
    expect(g.problems()).toEqual([]);
  });

  for (const groupBy of [[], ["region"]]) {
    const view = groupBy.length === 0 ? "flat" : "grouped";
    it(`REVIEW2-10 ${view}: a row that moves between two answers leaves no hole, every time`, async () => {
      // One block per request (maxPageSize = pageSize). Nobody scrolls: a wall display.
      const g = await open(many(200), { groupBy, maxPage: 10 });
      if (groupBy.length > 0) g.grid.toggleGroup(g.shown()[0]!);
      await g.clock.run(1000);
      expect(g.problems()).toEqual([]);
      for (let round = 0; round < 3; round += 1) {
        // The answers are read one after the other, and a row is inserted between the first two.
        g.net.late = true;
        let nth = 0;
        Object.defineProperty(g.net, "ms", { get: () => 50 + 20 * (nth += 1), configurable: true });
        const reads = g.log.length;
        g.grid.invalidate("server push");
        while (!g.log.slice(reads).some((r) => r.range.kind === "offset" && !r.open)) {
          await g.clock.run(5);
        }
        g.server.rows.unshift({ ...g.server.rows[0]!, id: `new${round}`, pos: -1 - round });
        await g.clock.run(3000);
        const holes = g.grid.getSnapshot().rows.filter((r) => r.kind === "placeholder");
        expect(
          holes.map((r) => r.rowId),
          `round ${round}`,
        ).toEqual([]);
        expect(new Set(g.shown()).size).toBe(g.shown().length);
      }
    });
  }

  it("REVIEW2-15 rows that came inline are freed when their group's block is evicted", async () => {
    // 500 groups of 10 rows, at most 14 blocks of 10 kept.
    const g = await open(
      many(5000, (i) => ({ region: `R${String(Math.floor(i / 10)).padStart(3, "0")}` })),
      { groupBy: ["region"], inline: true, maxBlocks: 14 },
    );
    const groups = new Set<string>();
    for (let at = 0; at < 500; at += 12) {
      await g.scroll(at);
      for (const id of g.shown()) groups.add(id);
    }
    expect(groups.size).toBe(500);
    let held = 0;
    for (const id of groups) {
      const row = g.grid.getRenderRow(id);
      const children = row?.kind === "group" ? row.group.children : undefined;
      if (children?.kind === "rows") held += children.rows.length;
    }
    expect(held).toBeLessThanOrEqual(1000);
  });

  it("REVIEW2-16 expand-all over estimated counts comes to rest", async () => {
    // 30 regions of exactly 10 accounts (one full block) with one row each; the server estimates 11.
    const pad = (n: number): string => String(n).padStart(3, "0");
    const g = await open(
      many(300, (i) => ({ region: `R${pad(Math.floor(i / 10))}`, account: `A${pad(i % 10)}` })),
      { groupBy: ["region", "account"], count: "approximate", maxBlocks: 60 },
      { prefetchRows: 50 },
    );
    g.grid.expandAllGroups();
    await g.clock.run(500);
    await g.scroll(138);
    await g.clock.run(9000);
    g.log.length = 0;
    await g.clock.run(5000); // nobody touches the grid
    expect(g.log.length).toBe(0);
  });

  it("REVIEW2-18 an older answer does not take back the count of a newer one", async () => {
    const g = await open(many(300), { maxPage: 10 });
    await g.clock.run(300);
    // The blocks above the visible rows (asked last) are slow; all are read before the insert.
    let nth = 0;
    Object.defineProperty(g.net, "ms", { get: () => ([2, 3].includes(nth++) ? 600 : 100) });
    g.grid.setViewport({ scrollTop: 288 * 32 });
    await g.clock.run(60);
    const row = { ...g.server.rows[0]!, id: "new", pos: 294.5 };
    g.server.rows.splice(295, 0, row);
    g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 295 }]);
    await g.clock.run(3000);
    await g.scroll(289);
    expect(g.shown().at(-1)).toBe("r299");
    expect(g.problems()).toEqual([]);
  });

  for (const view of [{ pagination: "cursor" }, { count: "none" }] as const) {
    it(`REVIEW2-19 a row appended to a loaded view shows (${Object.values(view)[0]})`, async () => {
      const g = await open(many(8), view);
      const row = { ...g.server.rows[0]!, id: "new", pos: 1000 };
      g.server.rows.push(row);
      g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 8 }]);
      await g.clock.run(3000);
      expect(g.shown().at(-1)).toBe("new");
    });
  }
});
