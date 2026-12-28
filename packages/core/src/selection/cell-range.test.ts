/** What ends a cell range (R-PRO-04, §8.13.1, E-159), and where it is drawn. */
import { describe, expect, it, vi } from "vitest";
import { open, prng, type Item } from "../fetch/soak.harness";
import { readCells } from "../export/read-cells";
import { deferredLive } from "../live/deferred-live";
import { childRows } from "../rows/child-rows";
import { keepOnTop } from "../rows/keep-on-top";
import { structuralSteps } from "../live/structural-steps";
import { createRowStateChannel } from "../store/row-state";
import { viewState } from "../view-state/view-state-controller";
import type { CellRangesChangeEvent } from "../grid/events";
import { createRangeCorners } from "./range-corners";
import { internalOf } from "../grid/internal-grid-api";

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

const byId = (all: readonly Item[]) => new Map(all.map((r) => [r.id, r]));

const channelOf = ({ grid }: Pick<Awaited<ReturnType<typeof open>>, "grid">) =>
  createRowStateChannel(
    () => grid.getSnapshot(),
    () => ({ rowIndexOf: (rowId) => internalOf(grid)._displayRows().indexOf(rowId) }),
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
      else g.server.emit([...structuralSteps(old, byId(next))!, ...values]);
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
    ["a single row comes in between", inserted(1, "r6")],
    ["a row next to it comes in between", moved("r14", "r6")],
    ["three rows come in between", inserted(3, "r6")],
    [
      "the last corner goes down while as many rows leave",
      (rows) => moved("r12", "r18")(without(rows, "r5", "r6", "r7", "r8", "r9", "r10")),
    ],
    [
      "both corners go elsewhere, as far apart",
      (rows) => moved("r12", "r38")(moved("r4", "r30")(rows)),
    ],
    [
      "as many rows come in between as leave",
      (rows) => inserted(3, "r4")(without(rows, "r6", "r8", "r10")),
    ],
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
    ["the same rows are read again", (rows) => [...rows]],
    ["rows come above it", inserted(3, "r0")],
    ["rows go past it", (rows) => moved("r0", "r30")(moved("r40", "r2")(rows))],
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

  it("of single rows that come one after the other the first one ends it", async () => {
    const g = await changing(mode, list === "grouped");
    await g.change(inserted(1, "r6"));
    expect(g.left()).toEqual([]);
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
    internalOf(g.grid)._dragRange!(true);
    await g.change(moved("r12", "r30"));
    expect(g.left()).toEqual(range("r4", "r12"));
    internalOf(g.grid)._dragRange!(false);
    await g.change((rows) => without(rows, "r20"));
    expect(g.left()).toEqual(range("r4", "r12"));
    await g.change(moved("r12", "r0"));
    expect(g.left()).toEqual([]);
  });
});

describe("T-EX-30 what a cell range is judged by", () => {
  it("polled: pages out of view are read later, and until then their old rows do not count", async () => {
    // With 3 rows above it a corner is where it was, and the other one is not. With 100, rows of the old
    // list that nobody picked stand between the corners.
    for (const [count, start] of [
      [3, 75],
      [100, 5],
    ] as const) {
      const g = await open(rows);
      for (const at of [20, 40, 60, 80, 100, 120, 140, 160, start]) await g.scroll(at);
      g.grid.setCellRanges(range("r5", "r75"));
      const left = () => g.grid.getSnapshot().cellRanges;
      g.server.rows = inserted(count, "r0")(g.server.rows).map((r, pos) => ({ ...r, pos }));
      g.grid.refresh();
      for (const at of [75 + count, 5 + count, 40]) {
        await g.scroll(at);
        expect([count, at, left()]).toEqual([count, at, range("r5", "r75")]);
      }
    }
  });

  it("a live change in a flat list ends it at once, not when the rows were read again", async () => {
    for (const edit of [inserted(1, "r6"), moved("r12", "r30"), moved("r12", "r4")]) {
      const g = await changing("live", false);
      g.net.ms = 1e6;
      await g.change(edit);
      expect(g.left()).toEqual([]);
    }
  });

  /** The rows r1 to r2010 are picked, and those from about r500 to r1980 were never loaded. */
  const withGaps = async (options: Parameters<typeof open>[2] = {}) => {
    const members = Array.from({ length: 3000 }, (_, i) => ({ childCount: i === 2 ? 3 : 0 }));
    const g = await open(members, { maxBlocks: 100, lines: !!options.childRows }, options);
    if (options.childRows) {
      g.server.opened.add("r2");
      g.grid.toggleChildren("r2");
      await g.clock.run(1000);
    }
    await g.scroll(2000);
    expect(g.grid.getRow("r1200")).toBeUndefined();
    g.grid.setCellRanges(range("r1", "r2010"));
    return { ...g, left: () => g.grid.getSnapshot().cellRanges };
  };

  it("a range over rows that were never loaded: a scroll loads them, one more row ends it", async () => {
    for (const isPolled of [false, true]) {
      const g = await withGaps();
      for (const at of [1500, 1200, 800, 0]) await g.scroll(at);
      expect(g.grid.getRow("r1200")).toBeDefined();
      expect(g.left()).toEqual(range("r1", "r2010"));
      const h = await withGaps();
      const before = h.server.rows;
      const next = inserted(1, "r1200")(before).map((r, pos) => ({ ...r, pos }));
      h.server.rows = next;
      if (isPolled) h.grid.refresh();
      else {
        const old = new Map(before.map((r) => [r.id, r]));
        h.server.emit(structuralSteps(old, byId(next))!);
      }
      await h.clock.run(2000);
      if (isPolled) await h.scroll(0);
      expect(h.left()).toEqual([]);
    }
  });

  it("deferred, sorted: a corner with a new value in its old place is forgotten after the apply", async () => {
    const g = await open(
      rows.map((r, i) => ({ ...r, v: i * 10 })),
      {},
      { live: deferredLive() },
    );
    g.grid.setSort([{ field: "v", direction: "asc" }]);
    await g.clock.run(1000);
    g.grid.setCellRanges(range("r4", "r12"));
    g.server.rows = g.server.rows.map((r) => (r.id === "r12" ? { ...r, v: 121 } : r));
    const value = { rowId: "r12", field: "v" as const, value: 121, previousValue: 120 };
    g.server.emit([{ kind: "cell-update", ...value }]);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(10_000);
    // The row next to the corner goes: it is not the corner that went past it.
    const before = g.server.rows;
    g.server.rows = moved("r11", "r14")(before).map((r) => (r.id === "r11" ? { ...r, v: 141 } : r));
    const old = new Map(before.map((r) => [r.id, r]));
    g.server.emit(structuralSteps(old, byId(g.server.rows))!);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(3000);
    expect(g.shown().slice(7, 13)).toEqual(["r7", "r8", "r9", "r10", "r12", "r13"]);
    expect(g.grid.getSnapshot().cellRanges).toEqual(range("r4", "r12"));
    const row = g.server.rows[6]!;
    g.server.rows = without(g.server.rows, "r6");
    g.server.emit([{ kind: "row-delete", rowId: "r6", row, index: 6 }]);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(3000);
    expect(g.shown()).not.toContain("r6");
    expect(g.grid.getSnapshot().cellRanges).toEqual(range("r4", "r12"));
  });

  it.each([false, true])(
    "grouped, sorted: a tick of a corner and a row that leaves in one read, deferred %s",
    async (isDeferred) => {
      const tick = async (to: number, gone: string[]) => {
        const members = Array.from({ length: 40 }, (_, i) => ({ region: `R${i % 2}`, v: i * 10 }));
        const live = isDeferred ? { live: deferredLive() } : {};
        const g = await open(members, { groupBy: ["region"], regions: 2 }, live);
        g.grid.setSort([{ field: "v", direction: "asc" }]);
        await g.clock.run(1000);
        g.grid.toggleGroup(g.shown()[0]!);
        await g.clock.run(1000);
        g.grid.setCellRanges(range("r4", "r12"));
        const old = new Map(g.server.rows.map((r) => [r.id, r]));
        g.server.rows = without(g.server.rows, ...gone).map((r) =>
          r.id === "r12" ? { ...r, v: to } : r,
        );
        g.server.emit([
          { kind: "cell-update", rowId: "r12", field: "v", value: to, previousValue: 120 },
          ...gone.map((rowId) => ({
            kind: "row-delete" as const,
            rowId,
            row: old.get(rowId)!,
            index: 0,
          })),
        ]);
        await g.clock.run(100);
        if (isDeferred) void g.grid.applyPending();
        await g.clock.run(5000);
        return g.grid.getSnapshot().cellRanges;
      };
      expect(await tick(121, ["r6"])).toEqual(range("r4", "r12"));
      expect(await tick(121, ["r10"])).toEqual(range("r4", "r12"));
      expect(await tick(45, ["r6"])).toEqual([]); // it went past r8 and r10
    },
  );

  it("grouped, sorted: a corner that was read again in its place did not go past a row that leaves later", async () => {
    const members = Array.from({ length: 40 }, (_, i) => ({ region: `R${i % 2}`, v: i * 10 }));
    const g = await open(members, { groupBy: ["region"], regions: 2 });
    g.grid.setSort([{ field: "v", direction: "asc" }]);
    await g.clock.run(1000);
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    g.grid.setCellRanges(range("r4", "r12"));
    for (const [rowId, value, previousValue] of [
      ["r12", 121, 120],
      ["r10", 145, 100],
    ] as const) {
      g.server.rows = g.server.rows.map((r) => (r.id === rowId ? { ...r, v: value } : r));
      g.server.emit([{ kind: "cell-update", rowId, field: "v", value, previousValue }]);
      await g.clock.run(3000);
      expect(g.grid.getSnapshot().cellRanges).toEqual(range("r4", "r12"));
    }
    expect(g.shown().indexOf("r10")).toBeGreaterThan(g.shown().indexOf("r12"));
  });

  it("a corner that is kept on top ends it at once, a row between them leaves it", async () => {
    for (const [rowId, isOver] of [
      ["r10", true],
      ["r9", false],
    ] as const) {
      const g = await open(rows, {}, { keepOnTop: keepOnTop() });
      g.grid.setCellRanges(range("r8", "r10"));
      g.grid.keepOnTop!([rowId]);
      expect(g.grid.getSnapshot().cellRanges).toEqual(isOver ? [] : range("r8", "r10"));
    }
  });

  it("lines of a row: new ones in between end it, new values leave it", async () => {
    for (const count of [3, 8]) {
      const members = rows.slice(0, 40).map((r, i) => ({ ...r, childCount: i === 2 ? 3 : 0 }));
      const g = await open(members, { lines: true }, { childRows: childRows() });
      g.server.opened.add("r2");
      g.grid.toggleChildren("r2");
      await g.clock.run(1000);
      const lines = g.shown().filter((id) => id.includes("/"));
      expect(lines).toHaveLength(3);
      g.grid.setCellRanges(range(lines[0]!, "r3"));
      const previousRow = g.server.rows[2]!;
      const row = { ...previousRow, childCount: count, lineValue: 7 };
      g.server.rows = g.server.rows.map((r) => (r.id === "r2" ? row : r));
      g.server.emit([{ kind: "row-update", rowId: "r2", row, previousRow }]);
      await g.clock.run(3000);
      expect(g.shown().filter((id) => id.includes("/"))).toHaveLength(count);
      expect(g.grid.getSnapshot().cellRanges).toEqual(count === 3 ? range(lines[0]!, "r3") : []);
    }
  });

  it("lines of a row that was picked count, also when other rows of the range were never loaded", async () => {
    const g = await withGaps({ childRows: childRows() });
    await g.scroll(0);
    expect(g.left()).toEqual(range("r1", "r2010"));
    const previousRow = g.server.rows[2]!;
    const row = { ...previousRow, childCount: 5 };
    g.server.rows = g.server.rows.map((r) => (r.id === "r2" ? row : r));
    g.server.emit([{ kind: "row-update", rowId: "r2", row, previousRow }]);
    await g.clock.run(3000);
    expect(g.shown().filter((id) => id.includes("/"))).toHaveLength(5);
    expect(g.left()).toEqual([]);
  });

  it.each(EVERYWHERE)(
    "random changes, %s, %s: it never has a row that nobody picked",
    async (mode, list) => {
      let [ended, stayed] = [0, 0];
      for (let seed = 1; seed <= 60; seed += 1) {
        const rand = prng(seed);
        const int = (n: number) => Math.floor(rand() * n);
        const g = await changing(mode, list === "grouped");
        Object.defineProperty(g.net, "ms", { get: () => 20 + int(400) });
        const inList = () =>
          g.server.rows
            .filter(({ region }) => list === "flat" || region === "R0")
            .map(({ id }) => id);
        const between = () => {
          const [from, to] = [inList().indexOf("r4"), inList().indexOf("r12")];
          return from < 0 || to < from ? undefined : inList().slice(from, to + 1);
        };
        const picked = new Set(between());
        for (let step = 0; step < 4 && g.left()?.length; step += 1) {
          const any = () => g.server.rows[int(30)]!.id;
          const isCorner = (id: string) => id === "r4" || id === "r12";
          const id = any();
          const after = any();
          const kind = int(4);
          const touchesCorner = isCorner(id) && kind < 3;
          if (kind < 2 && id !== after) await g.change(moved(id, after));
          else if (kind === 2 && !isCorner(id)) await g.change((all) => without(all, id));
          else if (kind === 3) {
            const name = `y${step}`;
            await g.change((all) =>
              inserted(1, after)(all).map((r) => (r.id === "x0" ? { ...r, id: name } : r)),
            );
          }
          const now = between();
          const isGood = now?.every((each) => picked.has(each)) === true;
          const isLeft = g.left()!.length > 0;
          if (!isGood) expect([seed, step, isLeft]).toEqual([seed, step, false]);
          else if (!touchesCorner) expect([seed, step, isLeft]).toEqual([seed, step, true]);
          if (isLeft) stayed += 1;
          else ended += 1;
        }
      }
      expect(Math.min(ended, stayed)).toBeGreaterThan(10);
    },
  );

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

  it("polled: a corner that joins the group of the other one ends it, with picked rows only", async () => {
    const g = await inGroups();
    g.grid.setCellRanges(range("r3", "r7"));
    g.server.rows = g.server.rows.map((r) => (r.id === "r3" ? { ...r, region: "R1" } : r));
    g.grid.refresh();
    await g.clock.run(3000);
    const from = g.shown().indexOf("r3");
    expect(g.shown().slice(from, from + 3)).toEqual(["r3", "r4", "r7"]);
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });

  /** The rows r1 to r9 in one list; `ids` is what it has now. */
  const alone = (reason: string) => {
    const state = { structure: 1, ids: Array.from({ length: 9 }, (_, i) => `r${i + 1}`), ended: 0 };
    let picked: ReturnType<typeof range>[number] | undefined;
    const rowsIn = vi.fn((first: number, last: number) => ({
      rows: state.ids
        .slice(first, last + 1)
        .map((rowId) => ({ rowId, parentId: undefined, isReady: true })),
      under: 0,
    }));
    const corners = createRangeCorners<Item>({
      range: () => picked,
      rowsIn,
      indexOf: (rowId) => (state.ids.includes(rowId) ? state.ids.indexOf(rowId) : undefined),
      groupOf: () => undefined,
      structure: () => state.structure,
      named: () => reason,
      end: () => (state.ended += 1),
    });
    const pick = () => {
      picked = range("r1", "r9")[0]!;
      corners.set();
      rowsIn.mockClear();
    };
    return { state, corners, rowsIn, pick };
  };

  it("a field that is only summed moves no corner", () => {
    for (const reason of ["v (aggregations)", "v (sort)"]) {
      const { state, corners, pick } = alone(reason);
      pick();
      corners.note({ kind: "cell-update", rowId: "r9", field: "v", value: 1, previousValue: 0 });
      state.ids = ["r1", "r2", "r3", "r9", "r4", "r5", "r6", "r7", "r8"];
      state.structure = 2;
      corners.check();
      expect(state.ended).toBe(reason === "v (sort)" ? 1 : 0);
    }
  });

  it("nothing is looked up for a publication with the same rows, nor without a range", () => {
    const { state, corners, rowsIn, pick } = alone("row-move");
    state.structure = 2;
    corners.check();
    pick();
    corners.check();
    expect(rowsIn).not.toHaveBeenCalled();
    state.structure = 3;
    corners.check();
    expect(rowsIn).toHaveBeenCalledTimes(1);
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
