/** Rows on top and a range: what is selected or copied is what stands between the ends on screen. */
import { describe, expect, it } from "vitest";
import { readCells } from "../export/read-cells";
import { open, type Item } from "../fetch/soak.harness";
import { selectRange } from "../selection/range-resolver";
import { scopedSelection } from "../selection/selection-store";
import { keepOnTop } from "./keep-on-top";

const start = async (count = 100) => {
  const t = await open(
    Array.from({ length: count }, () => ({})),
    { blockSize: 10 },
    { keepOnTop: keepOnTop(), selection: scopedSelection() },
  );
  const create = (id: string, index: number): Item => {
    const row: Item = { ...t.server.rows[0]!, id, pos: index - 0.5, n: 1000 + index };
    t.server.rows.push(row);
    t.server.emit([{ kind: "row-insert", rowId: id, row, index }]);
    return row;
  };
  const range = async (from: string, to: string) => {
    t.grid.selectRows([from], { replace: true });
    const answer = selectRange(t.grid, to);
    await t.clock.run(2000);
    return { answer: await answer, ids: [...t.grid.getSnapshot().selection.include.keys()] };
  };
  const copied = async (from: string, to: string): Promise<string> => {
    const answer = readCells(t.grid, {
      anchor: { rowId: from, columnId: "n" },
      focus: { rowId: to, columnId: "n" },
    });
    await t.clock.run(2000);
    const result = await answer;
    return result.status === "ready" ? result.text.split("\r\n").join() : result.status;
  };
  return { ...t, create, range, copied };
};
const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);

describe("rows on top in a range", () => {
  it("T-CR-17 from a row on top down: not from its own place in the list", async () => {
    const t = await start();
    t.grid.keepOnTop!([t.create("new1", 20), t.create("new2", 100)]);
    await t.clock.run(1000);
    expect((await t.range("new1", "r3")).ids).toEqual(["new1", "new2", ...rows(0, 3)]);
    expect((await t.range("r2", "new2")).ids.sort()).toEqual(["new2", "r0", "r1", "r2"]);
    expect((await t.range("new2", "new1")).ids.sort()).toEqual(["new1", "new2"]);
    expect(await t.copied("new2", "r1")).toBe("1100,0,1");
  });

  it("T-CR-17 over the place that is left out: the row on top is not covered", async () => {
    const t = await start();
    t.grid.keepOnTop!([t.create("new1", 5)]);
    await t.clock.run(1000);
    expect((await t.range("r3", "r7")).ids).toEqual(rows(3, 7));
    expect(await t.copied("r3", "r7")).toBe("3,4,5,6,7");
  });

  it("T-CR-17 a range that goes on over rows that are not loaded", async () => {
    const t = await start(400);
    t.grid.keepOnTop!([t.create("new1", 200)]);
    await t.clock.run(1000);
    t.grid.selectRows(["new1"], { replace: true });
    await t.scroll(300);
    const answer = selectRange(t.grid, "r300");
    await t.clock.run(3000);
    await answer;
    const ids = [...t.grid.getSnapshot().selection.include.keys()];
    expect(ids).toHaveLength(302);
    expect(new Set(ids)).toEqual(new Set(["new1", ...rows(0, 300)]));
  });
});
