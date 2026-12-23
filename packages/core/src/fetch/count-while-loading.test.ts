/**
 * DV-12-45: the total of a flat list after an insert or a delete that comes while the query loads.
 * It fails on fa5f52cd too: it is a bug of the core, not of the rows on top.
 */
import { describe, expect, it } from "vitest";
import { open, type Item } from "./soak.harness";

const count = (t: Awaited<ReturnType<typeof open>>) => t.grid.getSnapshot().totalCount;

const start = async (rows = 100) =>
  open(
    Array.from({ length: rows }, () => ({})),
    { blockSize: 10 },
    { prefetchRows: 0, overscanRows: 0 },
  );
const insertLast = (t: Awaited<ReturnType<typeof open>>, id: string): void => {
  const row: Item = { ...t.server.rows[0]!, id, n: 1e6, pos: 1e6 };
  t.server.rows.push(row);
  t.server.emit([{ kind: "row-insert", rowId: id, row, index: t.server.rows.length - 1 }]);
};

describe("DV-12-45 the count of a list whose query loads", () => {
  it("an insert below the rows that are being read counts", async () => {
    const t = await start();
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    await t.clock.run(50); // the server has read its 100 rows, the answer is on its way
    insertLast(t, "x");
    await t.clock.run(5000);
    expect(count(t)).toBe(101);
  });

  it("a delete below the rows that are being read counts", async () => {
    const t = await start();
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    await t.clock.run(50);
    const row = t.server.rows.pop()!;
    t.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 99 }]);
    await t.clock.run(5000);
    expect(count(t)).toBe(99);
  });

  it("holds: the same insert once the first rows are there", async () => {
    const t = await start();
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    await t.clock.run(5000);
    insertLast(t, "x");
    await t.clock.run(5000);
    expect(count(t)).toBe(101);
  });

  it("holds: an insert into the rows that are being read", async () => {
    const t = await start();
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    await t.clock.run(50);
    const row: Item = { ...t.server.rows[0]!, id: "x", n: -1, pos: -1 };
    t.server.rows.push(row);
    t.server.emit([{ kind: "row-insert", rowId: "x", row, index: 0 }]);
    await t.clock.run(5000);
    expect(count(t)).toBe(101);
  });
});
