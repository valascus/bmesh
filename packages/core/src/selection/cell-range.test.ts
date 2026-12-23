/** What ends a cell range (R-PRO-04, §8.13.1, E-159), and where it is drawn. */
import { describe, expect, it } from "vitest";
import { open } from "../fetch/soak.harness";
import { deferredLive } from "../live/deferred-live";
import { createRowStateChannel } from "../store/row-state";
import { viewState } from "../view-state/view-state-controller";
import type { CellRangesChangeEvent } from "../grid/events";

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

  it("T-EX-24 deferred: what makes the rows be read again clears it with applyPending, not before", async () => {
    const g = await ranged({ live: deferredLive() });
    for (const observer of g.server.observers) observer.onInvalidate?.("anything");
    await g.clock.run(100);
    expect(g.left()).toEqual(range("r1", "r3"));
    void g.grid.applyPending();
    await g.clock.run(1000);
    expect(g.left()).toEqual([]);
  });

  it("T-EX-24 deferred and grouped: a value that moves a row to another group clears it, another one does not", async () => {
    const g = await ranged({ live: deferredLive() }, { groupBy: ["region"], regions: 2 });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    g.grid.setCellRanges(range("r2", "r8"));
    const set = (field: "region" | "v", value: string | number, previousValue: string | number) => {
      g.server.rows = g.server.rows.map((r) => (r.id === "r4" ? { ...r, [field]: value } : r));
      g.server.emit([{ kind: "cell-update", rowId: "r4", field, value, previousValue } as never]);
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
    expect(g.shown()).not.toContain("r4");
    expect(g.left()).toEqual([]);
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

  it("T-EX-09 deferred: an applyPending that moves rows clears it, one of values does not", async () => {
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
    expect(g.left()).toEqual([]);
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
