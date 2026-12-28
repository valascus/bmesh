/** "About 130 rows" while 131 are loaded: a count is never below what the grid has (soak seed 530054). */
import { describe, expect, it } from "vitest";
import { open } from "./soak.harness";

describe("an approximate count that is too low", () => {
  it("is not less than the rows that are loaded, also of a list that a refresh reads again", async () => {
    // 0.8 of 162 rows is 130, which is also where the page that the refresh reads ends.
    const { grid, clock, log, scroll } = await open(
      Array.from({ length: 162 }, () => ({})),
      { count: "approximate", estimate: 0.8 },
    );
    await scroll(98);
    grid.refresh();
    await clock.run(1_000);
    expect(log.at(-1)!.range).toEqual({ kind: "offset", offset: 70, limit: 60 });
    const { totalCount } = grid.getSnapshot();
    expect(totalCount).toBeGreaterThanOrEqual(grid.getLoadedRowIds().length);
    expect(totalCount).toBe(131);
    // The end tells the rest.
    await scroll(120);
    await scroll(150);
    expect(grid.getSnapshot().totalCount).toBe(162);
  });
});
