/**
 * Child rows in a running grid (P4, third review): whose id a line has, what a failed or needless
 * request does to the lines, and what stays in place when rows above the window change.
 */
import { describe, expect, it } from "vitest";
import type { Item } from "../fetch/soak.harness";
import type { GridApi } from "../grid/grid-api";
import { getChildRowId } from "../grid/render-row";
import { line, parents, start } from "./child-rows.harness";
import { internalOf } from "../grid/internal-grid-api";

describe("child rows in a running grid", () => {
  it("T-TR-19 a parent that declares a wrong number of lines is not read again on every value patch", async () => {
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

  it("T-TR-20 lines on screen stay when reading them again fails", async () => {
    const { grid, clock, net, toggle, under, kinds, asked } = await start(parents(12));
    toggle("r0");
    await clock.run(500);
    expect(under("r0")).toEqual([line("r0", 1), line("r0", 2)]);
    net.result = "error";
    grid.refresh();
    await clock.run(500);
    // The data rows stay (stale), so should the lines.
    expect(kinds().filter((k) => k.startsWith("data"))).toHaveLength(12);
    expect(under("r0")).toEqual([line("r0", 1), line("r0", 2), "children:r0"]);
    expect(grid.getChildRowsState("r0")).toEqual({ status: "error", count: 2 });
    expect(internalOf(grid)._childRowCount()).toBe(3);
    // The lines stay during a retry, and when it fails.
    grid.retryChildren("r0");
    expect(under("r0")).toEqual([line("r0", 1), line("r0", 2)]);
    await clock.run(500);
    expect(under("r0")).toEqual([line("r0", 1), line("r0", 2), "children:r0"]);
    expect(asked()).toEqual(["r0", "r0", "r0"]);
    // Opening the parent again retries as well; nothing else does.
    await clock.run(5000);
    expect(asked()).toHaveLength(3);
    net.result = "ok";
    grid.toggleChildren("r0");
    grid.toggleChildren("r0");
    await clock.run(500);
    expect(under("r0")).toEqual([line("r0", 1), line("r0", 2)]);
    expect(asked()).toHaveLength(4);
    grid.destroy();
  });

  it("T-TR-19 patches while a parent with a wrong count is read cost one more request, not one each", async () => {
    const { grid, clock, server, toggle, asked, patch } = await start(parents(12));
    const linesOf = server.linesOf.bind(server);
    server.linesOf = (row) => linesOf(row).slice(0, 1); // declares 2, has 1
    toggle("r0");
    for (let v = 1; v <= 40; v += 1) {
      patch("r0", { v });
      await clock.run(30);
    }
    expect(asked()).toEqual(["r0", "r0"]);
    grid.destroy();
  });

  it.each([[[]], [["region"]]])(
    "T-TR-21 two parents whose lines share an id (grouped by %j)",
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
    "T-TR-21 a line with the id of a data row (grouped by %j)",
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

  it("T-TR-21 a line is found by its id in the grid only; its data carries the id the app gave it", async () => {
    const { grid, clock, server, toggle, under } = await start(parents(12));
    // The id of a data row, of another parent's line, and one id twice in the same answer.
    server.linesOf = (row) =>
      ["r5", "x", "x"].map((id, v) => ({ ...row, id, v: 70 + v, childCount: 0 }));
    toggle("r0");
    toggle("r1");
    await clock.run(1000);
    expect(under("r0")).toEqual(["child:r0/r5", "child:r0/x", "child:r0/x'"]);
    expect(under("r1")).toEqual(["child:r1/r5", "child:r1/x", "child:r1/x'"]);
    const id = getChildRowId("r1", "r5");
    expect(grid.getRow(id)).toMatchObject({ id: "r5", v: 70 });
    expect(grid.getRowId(grid.getRow(id)!)).toBe("r5");
    expect(grid.getCellValue(id, "v")).toBe(70);
    expect(grid.getRenderRow(id)).toMatchObject({ kind: "child", rowId: id, parentRowId: "r1" });
    expect(grid.getRow("r5")).toMatchObject({ v: 0 });
    expect(grid.getRow("x")).toBeUndefined();
    // A patch names a data row; the lines with its id are not that row.
    server.emit([{ kind: "cell-update", rowId: "r5", field: "v", value: 5, previousValue: 0 }]);
    await clock.run(100);
    expect([grid.getCellValue("r5", "v"), grid.getCellValue(id, "v")]).toEqual([5, 70]);
    grid.toggleChildren("r0");
    grid.toggleChildren("r1");
    expect(grid.getSnapshot().rows.every((r) => r.kind === "data")).toBe(true);
    expect(grid.getRow(id)).toBeUndefined();
    grid.destroy();
  });

  it("T-TR-21 different parents and lines never share an id", () => {
    const parts = ["a", "a/", "/", "a/b", "b", "%2F", "%", "", "a%2Fb"];
    const all = parts.flatMap((parent) => parts.map((id) => getChildRowId(parent, id)));
    expect(new Set(all).size).toBe(all.length);
  });

  it.each([
    [false, "keep"],
    [true, "keep"],
    [false, "top"],
    [true, "top"],
  ] as const)(
    "T-TR-22 a sort is no move of rows for the scroll position (a parent was opened before: %s, %s)",
    async (opened, scrollOnQueryChange) => {
      const { grid, clock, toggle, scroll } = await start(
        parents(200),
        { blockSize: 50 },
        { scrollOnQueryChange },
      );
      if (opened) {
        toggle("r0");
        await clock.run(300);
        grid.toggleChildren("r0");
        await clock.run(300);
      }
      await scroll(10);
      const { scrollTop } = grid.getSnapshot().viewport;
      const before = scrollOnQueryChange === "keep" ? scrollTop : 0;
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

  it("T-VZ-13 the rows in view keep their place when the lines above them go", async () => {
    const { grid, clock, toggle, patch } = await start(parents(100, 8));
    toggle("r20");
    toggle("r0");
    await clock.run(500);
    grid.toggleChildren("r0");
    const top = (id: string) =>
      internalOf(grid)._displayRows().indexOf(id)! * 32 - grid.getSnapshot().viewport.scrollTop;
    grid.setViewport({ scrollTop: 20 * 32 });
    await clock.run(500);
    grid.setViewport({ scrollTop: 23 * 32 + 7 }); // first visible: the third line
    await clock.run(500);
    const before = [top("r21"), top("r23")];
    patch("r20", { childCount: 0 });
    await clock.run(500);
    expect([top("r21"), top("r23")]).toEqual(before);

    // With fewer rows above than that takes, the top is as far as it goes.
    toggle("r0");
    grid.setViewport({ scrollTop: 0 });
    await clock.run(500);
    grid.setViewport({ scrollTop: 3 * 32 });
    await clock.run(500);
    patch("r0", { childCount: 0 });
    await clock.run(500);
    expect(grid.getSnapshot().viewport.scrollTop).toBe(0);
    grid.destroy();
  });

  it("T-TR-23 far more lines than fit the window scroll like rows, with no extra requests", async () => {
    const { grid, clock, server, toggle, asked, scroll, log, kinds } = await start(parents(300));
    const make = (row: Item, n: number): Item[] =>
      Array.from({ length: n }, (_, i) => ({ ...row, id: `${row.id}/${i + 1}`, childCount: 0 }));
    server.linesOf = (row) => make(row, row.id === "r1" ? 400 : 2);
    toggle("r1");
    await clock.run(500);
    const at = log.length;
    await scroll(200);
    expect(kinds().every((k) => k.startsWith("child:child:r1/"))).toBe(true);
    await scroll(399);
    await scroll(420);
    expect(asked()).toEqual(["r1"]);
    expect(log.length - at).toBeLessThan(8);
    expect(kinds().some((k) => k.startsWith("placeholder"))).toBe(false);
    expect(internalOf(grid)._displayRows().size()).toBe(700);
    grid.destroy();
  });

  it("T-TR-24 toggling every other parent while refreshes, patches and evictions go on ends quiet", async () => {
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
  it("T-VZ-14 a live insert at the very top, and one above the window, with lines open", async () => {
    const { grid, clock, server, toggle, scroll } = await start(parents(100));
    toggle("r2");
    await clock.run(500);
    await scroll(20);
    const place = (id: string) =>
      internalOf(grid)._displayRows().indexOf(id)! * 32 - grid.getSnapshot().viewport.scrollTop;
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

  it("T-TR-22 the same with rows of one block, whether or not lines were ever open", async () => {
    const at = async (opened: boolean, scrollOnQueryChange: "top" | "keep") => {
      const { grid, clock, toggle, scroll } = await start(
        parents(40),
        { blockSize: 50 },
        { scrollOnQueryChange },
      );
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
    expect([await at(false, "keep"), await at(true, "keep")]).toEqual([320, 320]);
    expect([await at(false, "top"), await at(true, "top")]).toEqual([0, 0]);
  });

  it.each([
    ["sorted", (grid: GridApi<Item>) => grid.setSort([{ field: "account", direction: "desc" }])],
    [
      "filtered",
      (grid: GridApi<Item>) =>
        grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 7 } }),
    ],
    ["grouped by another field", (grid: GridApi<Item>) => grid.setGroupBy([{ field: "account" }])],
  ])(
    "T-VZ-15 a grouped view that is %s keeps the scroll position, or goes to the top",
    async (_how, change) => {
      const rows = Array.from({ length: 200 }, (_, i) => ({
        region: `R${String(i % 40).padStart(2, "0")}`,
        account: `A${String((i * 7) % 50).padStart(2, "0")}`,
      }));
      for (const scrollOnQueryChange of ["keep", "top"] as const) {
        const { grid, clock, scroll } = await start(
          rows,
          { groupBy: ["region"], lines: false },
          { scrollOnQueryChange },
        );
        grid.expandAllGroups();
        await clock.run(1000);
        await scroll(20);
        change(grid);
        grid.expandAllGroups();
        await clock.run(2000);
        const place = scrollOnQueryChange === "keep" ? 20 * 32 : 0;
        expect(grid.getSnapshot().viewport.scrollTop).toBe(place);
        grid.destroy();
      }
    },
  );

  it("T-TR-25 lines of a parent in an answer that never comes, then stop, start and retry", async () => {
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

  it("T-TR-19 a declared count that is wrong does not keep a cold view asking", async () => {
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
