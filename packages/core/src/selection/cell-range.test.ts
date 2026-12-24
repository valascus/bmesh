/** What ends a cell range (R-PRO-04, §8.13.1, E-159), and where it is drawn. */
import { describe, expect, it, vi } from "vitest";
import { open, type Item } from "../fetch/soak.harness";
import { readCells } from "../export/read-cells";
import { deferredLive } from "../live/deferred-live";
import { structuralSteps } from "../live/structural-steps";
import { createRowStateChannel } from "../store/row-state";
import { viewState } from "../view-state/view-state-controller";
import type { CellRangesChangeEvent } from "../grid/events";
import { createRangeCorners } from "./range-corners";

const range = (from: string, to: string) => [
  { anchor: { rowId: from, columnId: "n" }, focus: { rowId: to, columnId: "v" } },
];
const rows = Array.from({ length: 200 }, (_, i) => ({ region: i % 2 ? "R1" : "R0" }));
const ranged = async (
  options: Parameters<typeof open>[2] = {},
  config: Parameters<typeof open>[1] = {},
) => {
  const g = await open(rows, config, options);
  const heard: CellRangesChangeEvent[] = [];
  g.grid.setCellRanges(range("r1", "r3"));
  g.grid.events.cellRangesChange.subscribe((event) => heard.push(event));
  g.log.length = 0;
  return { ...g, heard, left: () => g.grid.getSnapshot().cellRanges };
};

const channelOf = ({ grid }: Pick<Awaited<ReturnType<typeof open>>, "grid">) =>
  createRowStateChannel(
    () => grid.getSnapshot(),
    () => ({ rowIndexOf: (rowId) => grid._displayRows().indexOf(rowId) }),
  );

describe("a cell range and the query", () => {
  it.each<[string, (g: Awaited<ReturnType<typeof ranged>>) => unknown]>([
    ["a sort", (g) => g.grid.setSort([{ field: "v", direction: "desc" }])],
    [
      "a filter",
      (g) =>
        g.grid.setFilter({
          kind: "predicate",
          predicate: { field: "region", op: "eq", value: "R0" },
        }),
    ],
    ["groups", (g) => g.grid.setGroupBy([{ field: "region" }])],
    [
      "a view",
      (g) =>
        g.grid.applyViewState({
          ...g.grid.getViewState(),
          sort: [{ columnId: "v", direction: "asc" }],
        } as never),
    ],
    ["a reset", (g) => g.grid.refresh({ mode: "reset" })],
    ["another adapter", (g) => g.grid.setAdapter(g.connect(g.server))],
  ])("T-EX-09 is cleared by %s, with one event", async (_, change) => {
    const g = await ranged({ viewState: viewState() });
    change(g);
    expect(g.left()).toEqual([]);
    await g.clock.run(1000);
    expect(g.left()).toEqual([]);
    expect(g.heard).toEqual([{ cellRanges: [] }]);
  });

  it("T-EX-09 stays with a refresh, an invalidate, a live value, a scroll and a sort that is no other one", async () => {
    const g = await ranged();
    g.grid.refresh();
    g.grid.setSort([]);
    await g.clock.run(1000);
    g.grid.invalidate("anything");
    g.server.emit([{ kind: "cell-update", rowId: "r1", field: "v", value: 1, previousValue: 0 }]);
    await g.scroll(100);
    expect(g.left()).toEqual(range("r1", "r3"));
    expect(g.heard).toEqual([]);
  });

  it("T-EX-24 deferred: rows that are read again and are the same ones leave it", async () => {
    const g = await ranged({ live: deferredLive() });
    for (const observer of g.server.observers) observer.onInvalidate?.("anything");
    await g.clock.run(100);
    expect(g.left()).toEqual(range("r1", "r3"));
    void g.grid.applyPending();
    await g.clock.run(1000);
    expect(g.left()).toEqual(range("r1", "r3"));
  });

  it("T-EX-24 deferred and grouped: a value that moves a corner to another group clears it, another one does not", async () => {
    const g = await ranged({ live: deferredLive() }, { groupBy: ["region"], regions: 2 });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    g.grid.setCellRanges(range("r2", "r8"));
    const set = (field: "region" | "v", value: string | number, previousValue: string | number) => {
      g.server.rows = g.server.rows.map((r) => (r.id === "r8" ? { ...r, [field]: value } : r));
      g.server.emit([{ kind: "cell-update", rowId: "r8", field, value, previousValue } as never]);
    };
    set("v", 5, 0);
    void g.grid.applyPending();
    await g.clock.run(2000);
    expect(g.left()).toEqual(range("r2", "r8"));
    set("region", "R1", "R0");
    await g.clock.run(100);
    expect(g.left()).toEqual(range("r2", "r8"));
    void g.grid.applyPending();
    await g.clock.run(2000);
    expect(g.shown()).not.toContain("r8");
    expect(channelOf(g).isRangeLost()).toBe(true); // the mounted grid clears it
  });

  it("T-EX-24 deferred: another adapter leaves no old range", async () => {
    const g = await ranged({ live: deferredLive() });
    g.grid.setAdapter(g.connect(g.server));
    expect(g.left()).toEqual([]);
  });

  it("T-EX-24 an expansion clears it: other rows are between its corners", async () => {
    const g = await ranged({}, { groupBy: ["region"], regions: 2 });
    g.grid.toggleGroup(g.shown()[0]!);
    expect(g.left()).toEqual([]);
  });

  it("T-EX-09 deferred: an applyPending of values leaves it, and so does one of rows below it", async () => {
    const g = await ranged({ live: deferredLive() });
    g.server.emit([{ kind: "cell-update", rowId: "r1", field: "v", value: 1, previousValue: 0 }]);
    await g.clock.run(100);
    await g.grid.applyPending();
    expect(g.left()).toEqual(range("r1", "r3"));
    const row = g.server.rows[50]!;
    g.server.rows.splice(50, 1);
    g.server.emit([{ kind: "row-delete", rowId: "r50", row, index: 50 }]);
    await g.clock.run(100);
    expect(g.left()).toEqual(range("r1", "r3"));
    void g.grid.applyPending();
    await g.clock.run(1000);
    expect(g.left()).toEqual(range("r1", "r3"));
  });
});

/** Groups R0 (r0, r3, r6, ...) and R1; the range is r3 to r9 in R0. `move` sends a row to R1. */
const inGroups = async (options: Parameters<typeof open>[2] = {}, isTargetOpen = true) => {
  const members = Array.from({ length: 24 }, (_, i) => ({ region: `R${i % 3}` }));
  const g = await open(members, { groupBy: ["region"], regions: 3 }, options);
  const [first, second] = g.shown();
  for (const id of isTargetOpen ? [first!, second!] : [first!]) {
    g.grid.toggleGroup(id);
    await g.clock.run(1000);
  }
  g.grid.setCellRanges(range("r3", "r9"));
  const channel = channelOf(g);
  return {
    ...g,
    drawn: () => g.shown().filter((id) => channel.getRowState(id).rangeSpans.length > 0),
    /** The mounted grid clears a range that is lost. */
    isOver: () => channel.isRangeLost() || g.grid.getSnapshot().cellRanges?.length === 0,
    async move(rowId: string) {
      g.server.rows = g.server.rows.map((r) => (r.id === rowId ? { ...r, region: "R1" } : r));
      g.server.emit([
        { kind: "cell-update", rowId, field: "region", value: "R1", previousValue: "R0" },
      ]);
      await g.clock.run(2000);
    },
  };
};

describe("T-EX-30 a cell range whose rows move to another group", () => {
  it("a row between the corners leaves it, the others stay", async () => {
    const g = await inGroups();
    expect(g.drawn()).toEqual(["r3", "r6", "r9"]);
    await g.move("r6");
    expect(g.shown()).toContain("r6");
    expect(g.drawn()).toEqual(["r3", "r9"]);
    expect(g.isOver()).toBe(false);
    expect(await readCells(g.grid, range("r3", "r9")[0]!)).toMatchObject({
      status: "ready",
      rows: 2,
      skippedRows: 0,
    });
  });

  it.each(["r3", "r9"])("the corner %s goes to a closed group: the range is over", async (id) => {
    const g = await inGroups({}, false);
    await g.move(id);
    expect(g.drawn()).toEqual([]);
    expect(g.isOver()).toBe(true);
  });

  it.each(["r3", "r9"])(
    "deferred: the corner %s ends it with the apply, not before",
    async (id) => {
      const g = await inGroups({ live: deferredLive() });
      await g.move(id);
      expect(g.drawn()).toEqual(["r3", "r6", "r9"]);
      void g.grid.applyPending();
      await g.clock.run(2000);
      expect(g.isOver()).toBe(true);
    },
  );

  it.each(["r3", "r9"])("the corner %s goes to an open group: the range ends", async (id) => {
    const g = await inGroups();
    await g.move(id);
    expect(g.shown()).toContain(id);
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });

  it("the user's own save that moves a corner ends it", async () => {
    const g = await inGroups();
    g.server.rows = g.server.rows.map((r) => (r.id === "r9" ? { ...r, region: "R1" } : r));
    const save = { rowId: "r9", field: "region", value: "R1", previousValue: "R0" };
    g.server.emit([{ kind: "cell-update", ...save, origin: "save-1" } as never]);
    await g.clock.run(2000);
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });
});

type Change = (rows: readonly Item[]) => Item[];
const without = (rows: readonly Item[], ...ids: string[]) =>
  rows.filter((r) => !ids.includes(r.id));
/** Puts `id` right behind the row `after`. */
const moved =
  (id: string, after: string): Change =>
  (rows) =>
    without(rows, id).flatMap((r) => (r.id === after ? [r, rows.find((x) => x.id === id)!] : [r]));
/** New rows of the group R0 right behind the row `after`. */
const inserted =
  (count: number, after: string): Change =>
  (rows) =>
    rows.flatMap((r) =>
      r.id === after
        ? [r, ...Array.from({ length: count }, (_, i) => ({ ...r, region: "R0", id: `x${i}` }))]
        : [r],
    );
const MODES = ["live", "deferred", "polled"] as const;
type Mode = (typeof MODES)[number];

/** The rows r0, r2, r4, ... are the group R0; the range is r4 to r12, in a flat list or in that group. */
const changing = async (mode: Mode, isGrouped: boolean, picked = range("r4", "r12")) => {
  const members = Array.from({ length: 60 }, (_, i) => ({ region: `R${i % 2}` }));
  const g = await open(
    members,
    isGrouped ? { groupBy: ["region"], regions: 2 } : {},
    mode === "deferred" ? { live: deferredLive() } : {},
  );
  for (const id of isGrouped ? g.shown() : []) {
    g.grid.toggleGroup(id);
    await g.clock.run(1000);
  }
  const heard: CellRangesChangeEvent[] = [];
  g.grid.setCellRanges(picked);
  g.grid.events.cellRangesChange.subscribe((event) => heard.push(event));
  const left = () => g.grid.getSnapshot().cellRanges;
  return {
    ...g,
    heard,
    left,
    async change(edit: Change) {
      const before = g.server.rows;
      const next = edit(before).map((r, pos) => ({ ...r, pos }));
      const old = new Map(before.map((r) => [r.id, r]));
      const values = next.flatMap((row) => {
        const previousRow = old.get(row.id);
        const isSame = previousRow?.region === row.region && previousRow.v === row.v;
        return !previousRow || isSame
          ? []
          : [{ kind: "row-update" as const, rowId: row.id, row, previousRow }];
      });
      g.server.rows = next;
      if (mode === "polled") g.grid.refresh();
      else g.server.emit([...structuralSteps(old, next, (r) => r.id)!, ...values]);
      if (mode === "deferred") {
        await g.clock.run(100);
        expect(left()).toEqual(picked);
        void g.grid.applyPending();
      }
      await g.clock.run(3000);
    },
  };
};

const EVERYWHERE = MODES.flatMap((mode) => [[mode, "flat"] as const, [mode, "grouped"] as const]);

describe.each(EVERYWHERE)("T-EX-30 a cell range, %s, %s", (mode, list) => {
  it.each<[string, Change]>([
    ["the last corner goes down", moved("r12", "r30")],
    ["the last corner goes above the first one", moved("r12", "r0")],
    ["the first corner goes up", (rows) => moved("r4", "r0")(inserted(3, "r0")(rows))],
    ["the first corner goes below the last one", moved("r4", "r30")],
    ["three rows come in between", inserted(3, "r6")],
  ])("%s: it ends, with one event", async (_, change) => {
    const g = await changing(mode, list === "grouped");
    await g.change(change);
    expect(g.left()).toEqual([]);
    expect(g.heard).toEqual([{ cellRanges: [] }]);
  });

  it.each<[string, Change]>([
    ["values change", (rows) => rows.map((r) => ({ ...r, v: r.v + 1 }))],
    ["a row between leaves", (rows) => without(rows, "r6")],
    ["a row between goes elsewhere", moved("r6", "r30")],
    ["a single row comes in between", inserted(1, "r6")],
    ["rows come above it", inserted(3, "r0")],
    ["rows above it leave", (rows) => without(rows, "r0", "r1", "r2")],
    ["rows below it change", (rows) => inserted(3, "r14")(without(rows, "r20"))],
  ])("%s: it stays", async (_, change) => {
    for (const picked of [range("r4", "r12"), range("r12", "r4")]) {
      const g = await changing(mode, list === "grouped", picked);
      await g.change(change);
      expect(g.left()).toEqual(picked);
      expect(channelOf(g).isRangeLost()).toBe(false);
      expect(g.heard).toEqual([]);
    }
  });

  it("single rows that come one after the other leave it", async () => {
    const g = await changing(mode, list === "grouped");
    for (const id of ["y0", "y1", "y2"]) {
      await g.change((rows) =>
        inserted(1, "r6")(rows).map((r) => (r.id === "x0" ? { ...r, id } : r)),
      );
    }
    expect(g.left()).toEqual(range("r4", "r12"));
  });

  it("a deleted corner ends it", async () => {
    const g = await changing(mode, list === "grouped");
    await g.change((rows) => without(rows, "r12"));
    expect(channelOf(g).isRangeLost()).toBe(true); // the mounted grid clears it
  });

  // Nobody tells a polled list which row moved: there it is a range with fewer rows.
  it("a corner that comes nearer ends it when a change named it", async () => {
    const g = await changing(mode, list === "grouped");
    await g.change(moved("r12", "r4"));
    expect(g.left()).toEqual(mode === "polled" ? range("r4", "r12") : []);
  });

  it("a drag goes on, and what comes after it is judged by where the corners were then", async () => {
    if (mode === "deferred") return; // nothing moves before the apply
    const g = await changing(mode, list === "grouped");
    g.grid._isRangeDragged = true;
    await g.change(moved("r12", "r30"));
    expect(g.left()).toEqual(range("r4", "r12"));
    g.grid._isRangeDragged = false;
    await g.change(inserted(1, "r6"));
    expect(g.left()).toEqual(range("r4", "r12"));
    await g.change(moved("r12", "r0"));
    expect(g.left()).toEqual([]);
  });
});

describe("T-EX-30 what a cell range is judged by", () => {
  it("corners in two pages that land one after the other: rows above it do not end it", async () => {
    for (const isFirstLate of [true, false]) {
      const g = await open(rows, { maxPage: 10 });
      g.grid.setCellRanges(range("r7", "r13"));
      let sent = 0;
      Object.defineProperty(g.net, "ms", {
        get: () => ((sent += 1) % 2 === (isFirstLate ? 1 : 0) ? 700 : 50),
      });
      g.server.rows = inserted(3, "r0")(g.server.rows).map((r, pos) => ({ ...r, pos }));
      g.grid.refresh();
      await g.clock.run(300);
      expect(g.grid.getSnapshot().cellRanges).toEqual(range("r7", "r13"));
      await g.clock.run(5000);
      expect(g.grid.getSnapshot().cellRanges).toEqual(range("r7", "r13"));
      expect(g.shown()).toContain("x2");
      // Once both are here, it counts again.
      g.server.rows = moved("r13", "r0")(g.server.rows).map((r, pos) => ({ ...r, pos }));
      g.grid.refresh();
      await g.clock.run(5000);
      expect(g.grid.getSnapshot().cellRanges).toEqual([]);
    }
  });

  it("a range of one row cannot stretch: it goes with its row", async () => {
    const g = await changing("live", true, range("r4", "r4"));
    await g.change((all) => all.map((r) => (r.id === "r4" ? { ...r, region: "R1" } : r)));
    expect(g.left()).toEqual(range("r4", "r4"));
  });

  it("a range that was picked in two groups stays until a corner moves", async () => {
    const g = await inGroups();
    g.grid.setCellRanges(range("r3", "r1"));
    await g.move("r6");
    expect(g.grid.getSnapshot().cellRanges).toEqual(range("r3", "r1"));
    await g.move("r3");
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });

  it("a field that is only summed moves no corner, also when a row between them leaves", () => {
    const over = (reason: string): boolean => {
      let [structure, last, isOver] = [1, 10, false];
      const corners = createRangeCorners<Item>({
        range: () => range("r1", "r9")[0],
        placeOf: (rowId) => ({ scope: "", at: rowId === "r1" ? 1 : last, isReady: true }),
        indexOf: () => undefined,
        structure: () => structure,
        named: () => reason,
        isDragged: () => false,
        end: () => (isOver = true),
      });
      corners.set();
      corners.note({ kind: "cell-update", rowId: "r9", field: "v", value: 1, previousValue: 0 });
      [structure, last] = [2, 9];
      corners.check();
      return isOver;
    };
    expect(over("v (aggregations)")).toBe(false);
    expect(over("v (sort)")).toBe(true);
  });

  it("nothing is looked up for a publication with the same rows, nor without a range", () => {
    let structure = 1;
    let picked: ReturnType<typeof range>[number] | undefined;
    const placeOf = vi.fn((rowId: string) => ({ scope: "", at: rowId.length, isReady: true }));
    const corners = createRangeCorners<Item>({
      range: () => picked,
      placeOf,
      indexOf: () => undefined,
      structure: () => structure,
      named: () => "row-move",
      isDragged: () => false,
      end: () => {},
    });
    structure = 2;
    corners.check();
    expect(placeOf).not.toHaveBeenCalled();
    picked = range("r1", "r10")[0]!;
    corners.set();
    placeOf.mockClear();
    corners.check();
    expect(placeOf).not.toHaveBeenCalled();
    structure = 3;
    corners.check();
    expect(placeOf).toHaveBeenCalledTimes(2);
  });
});

describe("drawing a cell range", () => {
  it("T-EX-09 rows between corners that are outside of the window are in it", async () => {
    const g = await ranged();
    const channel = channelOf(g);
    const spans = (id: string) => channel.getRowState(id).rangeSpans.length;
    g.grid.setCellRanges(range("r1", "r60"));
    await g.scroll(50);
    expect(g.shown()).not.toContain("r1");
    expect([spans("r55"), spans("r60"), spans("r61")]).toEqual([1, 1, 0]);
    await g.scroll(30);
    expect(g.shown()).not.toContain("r60");
    expect(spans("r35")).toBe(1);
    await g.scroll(100);
    expect(spans("r101")).toBe(0);
    g.grid.setCellRanges(range("r150", "r60")); // upwards
    expect(spans("r101")).toBe(1);
  });

  it("T-EX-25 it stays drawn when the rows between its corners leave the cache: the corners stay", async () => {
    const g = await open(rows, { maxBlocks: 6 });
    const channel = channelOf(g);
    g.grid.setCellRanges(range("r1", "r3"));
    g.grid.focusCell("r3", "v");
    for (let at = 10; at <= 160; at += 10) {
      await g.scroll(at);
      g.grid.setCellRanges(range("r1", `r${at + 2}`)); // the drag goes on
    }
    g.grid.focusCell("r162", "v"); // released: the focus is at the end now
    await g.scroll(30);
    await g.scroll(155);
    expect(g.grid.getRow("r40")).toBeUndefined();
    expect(channel.getRowState("r161").rangeSpans).toHaveLength(1);
    expect(channel.isRangeLost()).toBe(false);
    // Without a range nothing holds the block any more.
    g.grid.setCellRanges([]);
    await g.scroll(30);
    await g.scroll(100);
    await g.scroll(155);
    expect(g.grid.getRow("r1")).toBeUndefined();
  });

  it("T-EX-25 rows that go away before it do not move it; without its corner it is lost", async () => {
    const g = await open(rows);
    const channel = channelOf(g);
    const spans = (id: string) => channel.getRowState(id).rangeSpans.length;
    const drop = async (rowId: string) => {
      const index = g.server.rows.findIndex((r) => r.id === rowId);
      const [row] = g.server.rows.splice(index, 1);
      g.server.emit([{ kind: "row-delete", rowId, row: row!, index }]);
      await g.clock.run(1000);
    };
    g.grid.setCellRanges(range("r4", "r6"));
    await drop("r1");
    expect(["r3", "r4", "r5", "r6", "r7"].map(spans)).toEqual([0, 1, 1, 1, 0]);
    expect(channel.isRangeLost()).toBe(false);
    await drop("r4");
    expect(spans("r5")).toBe(0);
    expect(channel.isRangeLost()).toBe(true); // the mounted grid clears it
    g.grid.setCellRanges(range("r5", "r6"));
    g.grid.setColumnVisibility("v", false);
    expect(channel.isRangeLost()).toBe(true);
  });
});
