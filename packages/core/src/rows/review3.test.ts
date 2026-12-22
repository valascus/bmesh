/** Third review of P4: reproductions (core). */
import { describe, expect, it } from "vitest";
import { open, type Config, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { childRows } from "./child-rows";

const parents = (count: number, lines = 2): Partial<Item>[] =>
  Array.from({ length: count }, () => ({ childCount: lines, lineValue: 1 }));

const start = async (
  rows: readonly Partial<Item>[],
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const view = await open(rows, { lines: true, ...config }, { childRows: childRows(), ...options });
  const { grid, log, server } = view;
  return {
    ...view,
    toggle(id: string) {
      server.opened.add(id);
      expect(grid.toggleChildren(id).ok).toBe(true);
    },
    asked: (): string[] =>
      log
        .filter((r) => r.reason?.kind === "row-children")
        .map((r) => `${r.path.slice("children:".length)}${r.aborted ? " aborted" : ""}`),
    under: (id: string): string[] =>
      grid
        .getSnapshot()
        .rows.flatMap((r) => (r.kind === "child" && r.parentRowId === id ? [r.rowId] : [])),
    patch(id: string, change: Partial<Item>) {
      const row = server.rows.find((r) => r.id === id)!;
      const next = { ...row, ...change };
      server.rows[server.rows.indexOf(row)] = next;
      server.emit([{ kind: "row-update", rowId: id, row: next, previousRow: row }]);
    },
    kinds: () => grid.getSnapshot().rows.map((r) => `${r.kind}:${r.rowId}`),
  };
};

describe("review 3, core", () => {
  it("REVIEW3-01 a parent that declares a wrong number of lines is not read again on every value patch", async () => {
    const { grid, clock, server, toggle, asked, patch } = await start(parents(12));
    const linesOf = server.linesOf.bind(server);
    server.linesOf = (row) => linesOf(row).slice(0, 1); // declares 2, has 1
    toggle("r0");
    await clock.run(500);
    expect(asked()).toEqual(["r0"]);
    for (let v = 1; v <= 5; v += 1) {
      patch("r0", { v });
      await clock.run(500);
    }
    expect(asked()).toEqual(["r0"]);
    grid.destroy();
  });

  it("REVIEW3-02 lines on screen stay when reading them again fails", async () => {
    const { grid, clock, net, toggle, under, kinds } = await start(parents(12));
    toggle("r0");
    await clock.run(500);
    expect(under("r0")).toEqual(["r0/1", "r0/2"]);
    net.result = "error";
    grid.refresh();
    await clock.run(500);
    // The data rows stay (stale), so should the lines.
    expect(kinds().filter((k) => k.startsWith("data"))).toHaveLength(12);
    expect(under("r0").slice(0, 2)).toEqual(["r0/1", "r0/2"]);
    grid.destroy();
  });

  it.each([[[]], [["region"]]])(
    "REVIEW3-03 two parents whose lines share an id (grouped by %j)",
    async (groupBy: string[]) => {
      const { grid, clock, server, toggle, kinds } = await start(parents(12), { groupBy });
      server.linesOf = () => ["x", "y"].map((id) => ({ ...server.rows[0]!, id, childCount: 0 }));
      if (groupBy.length > 0) {
        const group = grid.getSnapshot().rows.find((r) => r.kind === "group")!;
        grid.toggleGroup(group.rowId!);
        await clock.run(500);
      }
      toggle("r0");
      toggle("r1");
      await clock.run(1000);
      const ids = grid.getSnapshot().rows.map((r) => r.rowId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(kinds().filter((k) => k.startsWith("placeholder"))).toEqual([]);
      grid.destroy();
    },
  );

  it.each([[[]], [["region"]]])(
    "REVIEW3-04 a line with the id of a data row (grouped by %j)",
    async (groupBy: string[]) => {
      const { grid, clock, server, toggle, kinds } = await start(parents(12), { groupBy });
      server.linesOf = () => ["r5"].map((id) => ({ ...server.rows[0]!, id, v: 99, childCount: 0 }));
      if (groupBy.length > 0) {
        const group = grid.getSnapshot().rows.find((r) => r.kind === "group")!;
        grid.toggleGroup(group.rowId!);
        await clock.run(500);
      }
      toggle("r0");
      await clock.run(1000);
      const ids = grid.getSnapshot().rows.map((r) => r.rowId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(kinds()).toContain("data:r5");
      grid.destroy();
    },
  );

  it.each([false, true])(
    "REVIEW3-05 a sort leaves the scroll position alone (a parent was opened before: %s)",
    async (opened) => {
      const { grid, clock, toggle, scroll } = await start(parents(200), { blockSize: 50 });
      if (opened) {
        toggle("r0");
        await clock.run(300);
        grid.toggleChildren("r0");
        await clock.run(300);
      }
      await scroll(10);
      const before = grid.getSnapshot().viewport.scrollTop;
      grid.setSort([{ field: "n", direction: "desc" }]);
      await clock.run(1000);
      grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 5 } });
      await clock.run(1000);
      grid.setSort([]);
      await clock.run(1000);
      expect(grid.getSnapshot().viewport.scrollTop).toBe(before);
      grid.destroy();
    },
  );

  it("REVIEW3-06 the rows in view keep their place when the lines above them go", async () => {
    const { grid, clock, toggle, patch } = await start(parents(100, 8));
    toggle("r0");
    await clock.run(500);
    grid.setViewport({ scrollTop: 3 * 32 }); // first visible: the third line
    await clock.run(500);
    const top = (id: string) =>
      grid._displayRows().indexOf(id)! * 32 - grid.getSnapshot().viewport.scrollTop;
    const before = top("r3");
    patch("r0", { childCount: 0 });
    await clock.run(500);
    expect([top("r3"), grid.getSnapshot().viewport.scrollTop]).toEqual([
      before,
      expect.any(Number),
    ]);
    grid.destroy();
  });

  it("REVIEW3-07 far more lines than fit the window scroll like rows, with no extra requests", async () => {
    const { grid, clock, server, toggle, asked, scroll, log, kinds } = await start(parents(300));
    const make = (row: Item, n: number): Item[] =>
      Array.from({ length: n }, (_, i) => ({ ...row, id: `${row.id}/${i + 1}`, childCount: 0 }));
    server.linesOf = (row) => make(row, row.id === "r1" ? 400 : 2);
    toggle("r1");
    await clock.run(500);
    const at = log.length;
    await scroll(200);
    expect(kinds().every((k) => k.startsWith("child:r1/"))).toBe(true);
    await scroll(399);
    await scroll(420);
    expect(asked()).toEqual(["r1"]);
    expect(log.length - at).toBeLessThan(8);
    expect(kinds().some((k) => k.startsWith("placeholder"))).toBe(false);
    expect(grid._displayRows().size()).toBe(700);
    grid.destroy();
  });

  it("REVIEW3-08 toggling every other parent while refreshes, patches and evictions go on ends quiet", async () => {
    const { grid, clock, toggle, log, scroll } = await start(parents(200, 3), { maxBlocks: 8 });
    for (let i = 0; i < 20; i += 1) {
      await scroll(i * 9);
      const row = grid.getSnapshot().rows.find((r) => r.kind === "data" && !r.tree?.expanded);
      if (row) toggle(row.rowId!);
      await clock.run(50);
      if (i % 5 === 0) grid.refresh();
    }
    await clock.run(2000);
    const at = log.length;
    await clock.run(5000);
    expect(log.length).toBe(at);
    grid.destroy();
  });
  it("REVIEW3-09 a live insert at the very top, and one above the window, with lines open", async () => {
    const { grid, clock, server, toggle, scroll } = await start(parents(100));
    toggle("r2");
    await clock.run(500);
    await scroll(20);
    const place = (id: string) =>
      grid._displayRows().indexOf(id)! * 32 - grid.getSnapshot().viewport.scrollTop;
    const id = grid
      .getSnapshot()
      .rows.find((r) => r.kind === "data" && place(r.rowId!) >= 0)!.rowId!;
    const before = place(id);
    const row = { ...server.rows[0]!, id: "new", pos: -1 };
    server.rows.unshift(row);
    server.emit([{ kind: "row-insert", rowId: "new", row, index: 0 } as never]);
    await clock.run(1000);
    expect(place(id)).toBe(before);
    grid.destroy();
  });

  it("REVIEW3-21 a sort with rows of one block keeps the scroll position, whether or not lines were ever open", async () => {
    const at = async (opened: boolean) => {
      const { grid, clock, toggle, scroll } = await start(parents(40), { blockSize: 50 });
      if (opened) {
        toggle("r0");
        await clock.run(300);
        grid.toggleChildren("r0");
        await clock.run(300);
      }
      await scroll(10);
      grid.setSort([{ field: "n", direction: "desc" }]);
      await clock.run(1000);
      const { scrollTop } = grid.getSnapshot().viewport;
      grid.destroy();
      return scrollTop;
    };
    expect([await at(false), await at(true)]).toEqual([320, 320]);
  });

  it("REVIEW3-22 lines of a parent in an answer that never comes, then stop, start and retry", async () => {
    const { grid, clock, net, toggle, asked } = await start(parents(12));
    net.ms = 5000;
    toggle("r0");
    await clock.run(100);
    grid.refresh();
    await clock.run(300);
    expect(asked().filter((a) => !a.includes("aborted")).length).toBeLessThanOrEqual(1);
    net.ms = 20;
    await clock.run(12_000);
    expect(grid.getChildRowsState("r0")).toEqual({ status: "ready", count: 2 });
    grid.destroy();
  });

  it("REVIEW3-23 a declared count that is wrong does not keep a cold view asking", async () => {
    const { grid, clock, server, toggle, asked, scroll } = await start(parents(200));
    const linesOf = server.linesOf.bind(server);
    server.linesOf = (row) => linesOf(row).slice(0, 1);
    toggle("r0");
    await clock.run(500);
    await scroll(150);
    await scroll(0);
    grid.setSort([{ field: "n", direction: "asc" }]);
    await clock.run(1000);
    expect(asked()).toEqual(["r0"]);
    grid.destroy();
  });
});
