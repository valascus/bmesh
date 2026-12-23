/** All rows of one copy are of one moment (R-PRO-04, §8.13.1), also when a refresh has read only some of them. */
import { describe, expect, it } from "vitest";
import { open, type Item } from "../fetch/soak.harness";
import { deferredLive } from "../live/deferred-live";
import { scopedSelection } from "../selection/selection-store";
import { readCells } from "./read-cells";

const start = async (
  config: Parameters<typeof open>[1] = {},
  options: Parameters<typeof open>[2] = {},
) => {
  const g = await open(
    Array.from({ length: 200 }, (_, i) => ({ region: i < 100 ? "R0" : "R1" })),
    { maxBlocks: 100, ...config },
    { selection: scopedSelection(), ...options },
  );
  /** Everything from the first row on is loaded, and the window is at the end. */
  const load = async (to = 115) => {
    for (let at = 0; at <= to; at += 10) await g.scroll(at);
  };
  const copy = async (from: string, to: string) => {
    g.log.length = 0;
    const corner = (rowId: string) => ({ rowId, columnId: "n" });
    let result: Awaited<ReturnType<typeof readCells>> | undefined;
    void Promise.resolve(readCells(g.grid, { anchor: corner(from), focus: corner(to) })).then(
      (r) => (result = r),
    );
    await g.clock.run(3000);
    const read = result!;
    return read.status === "ready" ? read.text.split("\r\n") : read.status;
  };
  const change = (map: (rows: Item[]) => Item[]) => (g.server.rows = map(g.server.rows));
  return { ...g, load, copy, change };
};
const numbers = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
const plus = (rows: Item[]): Item[] => rows.map((r) => ({ ...r, n: r.n + 1000 }));

describe("a copy after a refresh that read the rows on screen only", () => {
  it("T-EX-26 has the new values everywhere, in both directions", async () => {
    for (const [from, to] of [
      ["r2", "r120"],
      ["r120", "r2"],
    ] as const) {
      const g = await start();
      await g.load();
      g.change(plus);
      g.grid.refresh();
      await g.clock.run(1000);
      expect(await g.copy(from, to)).toEqual(numbers(1002, 1120));
      expect(new Set(g.log.map((r) => r.reason?.kind))).toEqual(new Set(["aux"]));
    }
  });

  it("T-EX-26 has the rows that came and went without a word, at their places", async () => {
    const g = await start();
    await g.load();
    g.change((rows) =>
      rows.flatMap((r) =>
        r.id === "r50" ? [] : r.id === "r60" ? [r, { ...r, id: "new", n: 999, pos: 60.5 }] : [r],
      ),
    );
    g.grid.refresh();
    await g.clock.run(1000);
    expect(await g.copy("r2", "r120")).toEqual([
      ...numbers(2, 49),
      ...numbers(51, 60),
      "999",
      ...numbers(61, 120),
    ]);
  });

  it("T-EX-26 grouped: the rows of a group that the refresh did not read", async () => {
    const g = await start({ groupBy: ["region"], regions: 2 });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    await g.load(80);
    g.change((rows) => plus(rows).filter((r) => r.id !== "r40"));
    g.grid.refresh();
    await g.clock.run(1000);
    expect(await g.copy("r2", "r90")).toEqual([...numbers(1002, 1039), ...numbers(1041, 1090)]);
  });

  it("T-EX-26 with the pages of a cursor: the values are new", async () => {
    const g = await start({ pagination: "cursor" });
    await g.load();
    g.change(plus);
    g.grid.refresh();
    await g.clock.run(1000);
    const copied = await g.copy("r2", "r100");
    // Its refresh may have led through every page: then they are all new without a request.
    expect(copied).toEqual(numbers(1002, 1100));
  });

  it("T-EX-26 asks for nothing when all rows are of one moment: loaded, patched, moved, or all from before", async () => {
    const g = await start();
    await g.load();
    expect(await g.copy("r2", "r120")).toEqual(numbers(2, 120));
    expect(g.log).toEqual([]);
    const [row] = g.server.rows.splice(1, 1);
    g.server.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
    await g.clock.run(1000);
    expect(await g.copy("r2", "r120")).toEqual(numbers(2, 120));
    expect(g.log).toEqual([]);
    // A refresh that fails leaves the rows on screen: they can be copied without the server.
    g.net.result = "error";
    g.grid.refresh();
    await g.clock.run(1000);
    expect(await g.copy("r116", "r120")).toEqual(numbers(116, 120));
    expect(g.log).toEqual([]);
  });

  it("T-EX-26 a refresh that lands while it reads: all old, all new, or nothing", async () => {
    for (const wait of [0, 40, 90, 120, 180, 230]) {
      const g = await start();
      await g.load();
      g.grid.refresh();
      await g.clock.run(1000);
      const corner = (rowId: string) => ({ rowId, columnId: "n" });
      let text: string[] | string | undefined;
      void Promise.resolve(readCells(g.grid, { anchor: corner("r2"), focus: corner("r120") })).then(
        (r) => (text = r.status === "ready" ? r.text.split("\r\n") : r.status),
      );
      await g.clock.run(wait);
      g.change(plus);
      g.grid.refresh();
      await g.clock.run(5000);
      expect([numbers(2, 120), numbers(1002, 1120), "error"]).toContainEqual(text);
    }
  });

  it("T-EX-26 a refresh that lands before the rows that were asked for earlier: not a part of each", async () => {
    const g = await start();
    await g.load();
    g.grid.refresh();
    await g.clock.run(1000);
    g.log.length = 0;
    const corner = (rowId: string) => ({ rowId, columnId: "n" });
    let text: string[] | string | undefined;
    void Promise.resolve(readCells(g.grid, { anchor: corner("r2"), focus: corner("r120") })).then(
      (r) => (text = r.status === "ready" ? r.text.split("\r\n") : r.status),
    );
    const isAsked = () => g.log.some((r) => r.reason?.kind === "aux" && r.reason.op === "export");
    await g.clock.run(10);
    g.net.ms = 1_000;
    while (!isAsked()) await g.clock.run(10);
    g.net.ms = 50;
    g.change(plus);
    g.grid.refresh();
    await g.clock.run(8_000);
    expect(text).toEqual(numbers(1002, 1120));
  });

  it("T-EX-26 when the last row is the old one, or both ends are", async () => {
    for (const at of [0, 60]) {
      const g = await start();
      await g.load();
      await g.scroll(at);
      g.change(plus);
      g.grid.refresh();
      await g.clock.run(1000);
      expect(await g.copy("r2", "r120")).toEqual(numbers(1002, 1120));
      // A row went without a word: the place of the last one is not sure. Then nothing is copied.
      g.change((rows) => rows.filter((r) => r.id !== "r100"));
      g.grid.refresh();
      await g.clock.run(1000);
      expect(["error", [...numbers(1002, 1099), ...numbers(1101, 1120)]]).toContainEqual(
        await g.copy("r2", "r120"),
      );
      // Once the end was on screen again, it is.
      await g.scroll(115);
      expect(await g.copy("r2", "r120")).toEqual([...numbers(1002, 1099), ...numbers(1101, 1120)]);
    }
  });

  it("T-EX-26 deferred: after a refresh too", async () => {
    const g = await start({}, { live: deferredLive() });
    await g.load();
    g.change(plus);
    g.grid.refresh();
    await g.clock.run(1000);
    expect(await g.copy("r2", "r120")).toEqual(numbers(1002, 1120));
  });
});
