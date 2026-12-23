/** T-BC-50: the total of a flat list after inserts and deletes that come while its query loads. */
import { describe, expect, it } from "vitest";
import { createRequestScheduler } from "./request-scheduler";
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

describe("T-BC-50 the count of a list whose query loads", () => {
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

  it.each([
    { ms: 100, late: false },
    { ms: 100, late: true },
    { ms: 3000, late: false },
    { ms: 3000, late: true },
  ])(
    "inserts and deletes in a stream: the count is right in the end, $ms ms, late $late",
    async (net) => {
      const t = await start();
      const before = t.log.length;
      Object.assign(t.net, net);
      t.grid.setSort([{ field: "n", direction: "asc" }]);
      for (let i = 0; i < 100; i += 1) {
        await t.clock.run(40);
        insertLast(t, `x${i}`);
        if (i % 3 === 0) {
          const row = t.server.rows.splice(80, 1)[0]!;
          t.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 80 }]);
        }
      }
      // Not one for each change: the first request, its restart, and one more.
      const during = t.log.length - before;
      expect(during).toBeLessThanOrEqual(3);
      await t.clock.run(20_000);
      expect(count(t)).toBe(t.server.rows.length);
      expect(t.log.length - before).toBeLessThanOrEqual(during + 2);
      expect(t.problems()).toEqual([]);
    },
  );

  // The request that answers the question had its number from before the change, although the server read
  // the rows after it: the count was read once more for nothing.
  it("a change that comes while a request waits in the queue is in its answer (soak seed 60000102)", async () => {
    const requestScheduler = createRequestScheduler({ maxConcurrent: 1 });
    const t = await open(
      Array.from({ length: 100 }, () => ({})),
      { blockSize: 10 },
      { prefetchRows: 0, overscanRows: 0, requestScheduler },
    );
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    for (const id of ["a", "b"]) {
      await t.clock.run(40);
      insertLast(t, id); // the second one crosses the first answer: the count is open
    }
    // Something else of the page takes the only place before the list is read again.
    let free = (): void => {};
    void requestScheduler.schedule(() => new Promise<void>((resolve) => (free = resolve)), {
      owner: {},
      priority: "visible",
      signal: new AbortController().signal,
    });
    await t.clock.run(200);
    insertLast(t, "c");
    await t.clock.run(50);
    free();
    await t.clock.run(500);
    const sent = t.log.length;
    expect(count(t)).toBe(103);
    await t.clock.run(5_000);
    expect(t.log.length - sent).toBe(0);
    t.grid.destroy();
  });

  it("another query while the count is open asks for nothing of the old one", async () => {
    const t = await start();
    t.grid.setSort([{ field: "n", direction: "asc" }]);
    for (let i = 0; i < 10; i += 1) {
      await t.clock.run(40);
      insertLast(t, `x${i}`);
    }
    t.grid.setSort([{ field: "n", direction: "desc" }]);
    await t.clock.run(500);
    const before = t.log.length;
    await t.clock.run(10_000);
    expect(t.log.length).toBe(before);
    expect(count(t)).toBe(110);
  });
});
