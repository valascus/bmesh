/** T-VZ-17: another query starts at its top (§8.10.3, R-PRO-40); a refresh keeps the place. */
import { describe, expect, it } from "vitest";
import type { Config } from "./soak.harness";
import { open } from "./soak.harness";

const ROW = 20;
const DEEP = 100 * ROW;
type Options = NonNullable<Parameters<typeof open>[2]>;
type Grid = Awaited<ReturnType<typeof open>>;

const mount = async (config: Partial<Config> = {}, options: Options = {}): Promise<Grid> => {
  const g = await open(
    Array.from({ length: 400 }, (_, i) => ({ v: i % 2, n: 400 - i, region: `R${i % 4}` })),
    config,
    options,
  );
  g.grid.setViewport({ scrollTop: DEEP });
  await g.clock.run(1000);
  g.log.length = 0;
  return g;
};
const top = (g: Grid): number => g.grid.getSnapshot().viewport.scrollTop;
const byN = (g: Grid) => g.grid.setSort([{ field: "n", direction: "asc" }]);
/** Where the first row on screen is, from the top edge of the viewport. */
const place = (g: Grid): number => {
  const { rowsStartOffset = 0, viewport } = g.grid.getSnapshot();
  return rowsStartOffset - viewport.scrollTop;
};

describe("T-VZ-17 scrollOnQueryChange", () => {
  it.each<[string, (g: Grid) => unknown]>([
    ["a sort", byN],
    [
      "a filter",
      (g) => g.grid.setFilter({ kind: "predicate", predicate: { field: "v", op: "eq", value: 1 } }),
    ],
    ["groups", (g) => g.grid.setGroupBy([{ field: "region" }])],
    [
      "a state",
      (g) => g.grid.applyState({ sort: [{ field: "n", direction: "asc" }] }, { partial: true }),
    ],
  ])("%s scrolls to the top with one request, for the first window", async (_name, change) => {
    const g = await mount();
    change(g);
    await g.clock.run(20);
    expect(top(g)).toBe(0);
    await g.clock.run(1000);
    expect(top(g)).toBe(0);
    expect(g.grid.getSnapshot().rowsStartIndex).toBe(0);
    const first = g.log.filter(({ query }) => (query.range as { offset: number }).offset === 0);
    expect(first.length).toBeGreaterThan(0);
    expect(g.log.every(({ query }) => (query.range as { offset: number }).offset < 40)).toBe(true);
    expect(g.problems()).toEqual([]);
  });

  it("a sort asks once", async () => {
    const g = await mount();
    byN(g);
    await g.clock.run(1000);
    expect(g.log.length).toBe(1);
  });

  it("the rows of the query before stay where they are seen until the new ones land", async () => {
    const g = await mount();
    const before = { place: place(g), rows: g.grid.getSnapshot().rowIdByIndex };
    byN(g);
    await g.clock.run(50);
    expect(top(g)).toBe(0);
    expect(g.grid.getSnapshot().rowIdByIndex).toEqual(before.rows);
    expect(place(g)).toBe(before.place);
    await g.clock.run(1000);
    expect(place(g)).toBe(0);
  });

  it("a refresh, an invalidation and a change that is undone at once keep the place", async () => {
    const g = await mount();
    g.grid.refresh();
    await g.clock.run(1000);
    g.grid.invalidate();
    await g.clock.run(1000);
    expect(top(g)).toBe(DEEP);
    g.log.length = 0;
    byN(g);
    g.grid.setSort([]);
    await g.clock.run(1000);
    expect(top(g)).toBe(DEEP);
    expect(g.log).toEqual([]);
  });

  it("a query that was asked for and undone starts at its top as well", async () => {
    const g = await mount();
    byN(g);
    await g.clock.run(30);
    g.grid.setSort([]);
    await g.clock.run(1000);
    expect(top(g)).toBe(0);
    expect(g.shown()[0]).toBe("r0");
    expect(g.problems()).toEqual([]);
  });

  it("other subtotals of the same rows keep the place", async () => {
    const g = await open(
      Array.from({ length: 400 }, (_, i) => ({ region: `R${100 + (i % 100)}` })),
      { groupBy: ["region"] },
    );
    const at = 50 * ROW;
    g.grid.setViewport({ scrollTop: at });
    await g.clock.run(1000);
    expect(g.grid.setAggregations([{ field: "n", function: "sum", as: "total" }]).ok).toBe(true);
    await g.clock.run(1000);
    expect(top(g)).toBe(at);
    g.grid.setGroupBy([{ field: "region", direction: "desc" }]);
    await g.clock.run(1000);
    expect(top(g)).toBe(0);
  });

  it("the first query of a grid keeps the place that it was opened with", async () => {
    const g = await open(
      Array.from({ length: 400 }, (_, i) => ({ n: i })),
      {},
      { initialViewport: { containerHeight: 200, rowHeight: ROW, scrollTop: DEEP } },
    );
    expect(top(g)).toBe(DEEP);
    g.grid.stop();
    g.grid.start();
    await g.clock.run(1000);
    expect(top(g)).toBe(DEEP);
    g.grid.stop();
    byN(g);
    g.grid.start();
    await g.clock.run(1000);
    expect(top(g)).toBe(0);
  });

  it('"keep" leaves the scroll position alone', async () => {
    const g = await mount({}, { scrollOnQueryChange: "keep" });
    byN(g);
    await g.clock.run(1000);
    expect(top(g)).toBe(DEEP);
    expect(g.problems()).toEqual([]);
  });
});
