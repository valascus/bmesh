import { expect, test } from "@playwright/test";

/**
 * T-LV-123: the last read of the groups after live changes comes by the timer of the browser. One that fires a
 * little before its time by `performance.now()`, as in Firefox, does not lose it (ADR-0003).
 */
test("T-LV-123 the groups are read after the last change, in 30 grids of 30", async ({ page }) => {
  // Only the origin is needed, not the start page with all its examples.
  await page.goto("/", { waitUntil: "commit" });
  const result = await page.evaluate(async () => {
    const path = "/@id/@bmesh/core";
    const { createGrid, InMemoryAdapter } = (await import(/* @vite-ignore */ path)) as Record<
      string,
      // The page has no types of the package.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      any
    >;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const run = async (n: number) => {
      const rows = Array.from({ length: 9 }, (_, i) => ({ id: `r${i}`, region: `R${i % 3}` }));
      const adapter = new InMemoryAdapter({
        rows,
        columns: [{ id: "region", field: "region", type: "string" }],
        getRowId: (row: { id: string }) => row.id,
      });
      const at: number[] = [];
      const getRows = adapter.getRows.bind(adapter);
      adapter.getRows = (...args: unknown[]) => (at.push(performance.now()), getRows(...args));
      const grid = createGrid({
        adapter,
        getRowId: (row: { id: string }) => row.id,
        initialViewport: { containerHeight: 600, rowHeight: 30 },
        initialState: {
          version: 3,
          columns: { order: [], widths: {}, hidden: [], pinned: {} },
          groupBy: [{ field: "region" }],
          expandedGroups: [],
          expandedDetail: [],
          selection: { kind: "explicit", rowIds: [] },
        },
      });
      await wait(200 + n * 7);
      at.length = 0;
      const move = (count: number) =>
        adapter.setData(rows.map((row, i) => (i < count ? { ...row, region: "R2" } : row)));
      move(1);
      await wait(150);
      move(2);
      await wait(1_500);
      const counts = grid
        .getSnapshot()
        .rows.map((row: { group: { key: string; rowCount: number } }) =>
          [row.group.key, row.group.rowCount].join(":"),
        );
      grid.destroy();
      return { counts: counts.join(), reads: at.length, gap: at[1]! - at[0]! };
    };
    return Promise.all(Array.from({ length: 30 }, (_, n) => run(n)));
  });
  for (const { counts, reads, gap } of result) {
    expect({ counts, reads }).toEqual({ counts: "R0:2,R1:2,R2:5", reads: 2 });
    expect(gap).toBeGreaterThanOrEqual(990);
  }
});
