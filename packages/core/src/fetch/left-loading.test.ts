/** A place of the list never stays blank at rest: what it needs is asked for, or it is not there. */
import { describe, expect, it } from "vitest";
import { childRows } from "../rows/child-rows";
import { deferredLive } from "../live/deferred-live";
import type { Item } from "./soak.harness";
import { open, ROW } from "./soak.harness";

const loading = (grid: Awaited<ReturnType<typeof open>>["grid"]): string[] =>
  grid.getSnapshot().rows.flatMap((row) => (row.kind === "placeholder" ? [row.rowId] : []));

describe("a place that goes on loading", () => {
  it("open child rows that land above the window: the rows that they push into it are read", async () => {
    const rows = Array.from({ length: 400 }, (_, i): Partial<Item> =>
      i < 5 ? { childCount: 5 } : {},
    );
    const { grid, clock, server, net, log, scroll } = await open(
      rows,
      { lines: true, maxBlocks: 14 },
      { childRows: childRows() },
    );
    for (const id of ["r0", "r1", "r2", "r3", "r4"]) {
      server.opened.add(id);
      expect(grid.toggleChildren(id).ok).toBe(true);
    }
    await clock.run(1000);
    // Far enough that the parents are not loaded any more.
    for (const place of [100, 180, 260, 350]) await scroll(place);
    expect(grid.getRow("r0")).toBeUndefined();
    // A scroll up reads ahead to the top; the user jumps before that answer is here.
    await scroll(345);
    net.ms = 300;
    for (const place of [335, 325]) {
      grid.setViewport({ scrollTop: place * ROW });
      await clock.run(16);
    }
    grid.setViewport({ scrollTop: 150 * ROW });
    await clock.run(3000);
    expect(grid.getRow("r0")).toBeDefined();
    expect(loading(grid)).toEqual([]);
    const sent = log.length;
    await clock.run(3000);
    expect(log.length).toBe(sent);
  });

  for (const live of [undefined, deferredLive()]) {
    it(`cursor pages of a group that has grown above them, ${live ? "deferred" : "live"}: no place without a row`, async () => {
      const { grid, clock, server, log, scroll } = await open(
        Array.from({ length: 65 }, () => ({})),
        { groupBy: ["region"], pagination: "cursor", native: false, maxPage: 10 },
        live ? { live } : {},
      );
      grid.toggleGroup(grid.getSnapshot().rows[0]!.rowId);
      await clock.run(1000);
      // Nobody tells of it: the pages after it go on where the last one ended.
      server.rows.push({ ...server.rows[0]!, id: "new", pos: 0.5 });
      for (const place of [15, 30, 45, 66]) await scroll(place);
      expect(loading(grid)).toEqual([]);
      expect(grid.getSnapshot().rows.at(-1)!.rowId).toBe("r64");
      const sent = log.length;
      await clock.run(3000);
      expect(log.length).toBe(sent);
      await grid.refresh();
      await clock.run(3000);
      expect(grid.getRow("new") ?? grid.getRow("r64")).toBeDefined();
      expect(loading(grid)).toEqual([]);
    });
  }
});
