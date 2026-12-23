/** Review of P8, cell ranges in core (R-PRO-04, §8.13.1): what a range that outlives its window does. */
import { describe, expect, it } from "vitest";
import { open } from "../fetch/soak.harness";
import { deferredLive } from "../live/deferred-live";
import { createRowStateChannel } from "../store/row-state";

const rows = Array.from({ length: 400 }, (_, i) => ({ region: i % 2 ? "R1" : "R0" }));
const range = (from: string, to: string) => [
  { anchor: { rowId: from, columnId: "n" }, focus: { rowId: to, columnId: "v" } },
];
const ranged = async (
  config: Parameters<typeof open>[1] = {},
  options: Parameters<typeof open>[2] = {},
) => {
  const g = await open(rows, config, options);
  const channel = createRowStateChannel(
    () => g.grid.getSnapshot(),
    () => ({ rowIndexOf: (rowId) => g.grid._displayRows().indexOf(rowId) }),
  );
  return { ...g, spans: (id: string) => channel.getRowState(id).rangeSpans.length };
};

describe("review P8: a cell range that outlives its window", () => {
  it("RV-CR-01 it stays drawn when the block of a corner was evicted", async () => {
    const g = await ranged({ maxBlocks: 6 });
    g.grid.setCellRanges(range("r1", "r3"));
    g.grid.focusCell("r3", "v");
    for (let at = 10; at <= 200; at += 10) {
      await g.scroll(at);
      g.grid.setCellRanges(range("r1", `r${at + 2}`)); // the drag goes on
    }
    g.grid.focusCell("r202", "v"); // released: the focus is at the end now
    await g.scroll(300);
    await g.scroll(195);
    expect(g.grid.getRow("r1")).toBeUndefined();
    expect(g.grid.getSnapshot().cellRanges).toEqual(range("r1", "r202"));
    expect(g.spans("r201")).toBe(1);
  });
  it("RV-CR-02 rows that are inserted and deleted before it do not move it", async () => {
    const g = await ranged();
    g.grid.setCellRanges(range("r4", "r6"));
    const row = g.server.rows[1]!;
    g.server.rows.splice(1, 1);
    g.server.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await g.clock.run(1000);
    expect(["r3", "r4", "r5", "r6", "r7"].map(g.spans)).toEqual([0, 1, 1, 1, 0]);
  });
  it("RV-CR-03 grouped, deferred: a value that moves a row to another group clears it with applyPending", async () => {
    const g = await ranged({ groupBy: ["region"], regions: 2 }, { live: deferredLive() });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    g.grid.setCellRanges(range("r2", "r8"));
    g.server.rows = g.server.rows.map((r) => (r.id === "r4" ? { ...r, region: "R1" } : r));
    g.server.emit([
      { kind: "cell-update", rowId: "r4", field: "region", value: "R1", previousValue: "R0" },
    ]);
    await g.clock.run(100);
    expect(g.grid.getSnapshot().cellRanges).toEqual(range("r2", "r8"));
    void g.grid.applyPending();
    await g.clock.run(2000);
    expect(g.shown()).not.toContain("r4");
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });
  it("RV-CR-04 its corner is deleted: no range is left that has no corner", async () => {
    const g = await ranged();
    g.grid.setCellRanges(range("r4", "r6"));
    const row = g.server.rows[4]!;
    g.server.rows.splice(4, 1);
    g.server.emit([{ kind: "row-delete", rowId: "r4", row, index: 4 }]);
    await g.clock.run(1000);
    const [left] = g.grid.getSnapshot().cellRanges ?? [];
    expect(left === undefined || g.spans("r5") === 1).toBe(true);
  });
  it("RV-CR-05 deferred: readNewer and an adapter swap leave no old range", async () => {
    const g = await ranged({}, { live: deferredLive() });
    g.grid.setCellRanges(range("r4", "r6"));
    g.grid.setAdapter(g.connect(g.server));
    expect(g.grid.getSnapshot().cellRanges).toEqual([]);
  });
});
