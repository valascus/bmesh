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

  for (const live of [undefined, deferredLive()]) {
    it(`the first page of a query, cut short, with a row in both parts, ${live ? "deferred" : "live"}: it is asked for again`, async () => {
      const { grid, clock, server, net, log } = await open(
        Array.from({ length: 21 }, () => ({})),
        { pagination: "cursor", cap: 13 },
        live ? { live } : {},
      );
      const sent = log.length;
      grid.setSort([{ field: "account", direction: "asc" }]);
      await clock.run(50);
      // The last row of the first part stays where it is, but it is behind its own cursor now. There is
      // nothing to tell of it.
      server.rows[12]!.pos = 12.5;
      await clock.run(3_000);
      expect(grid.getSnapshot().queryState.kind).toBe("success");
      expect(loading(grid)).toEqual([]);
      expect(grid.getLoadedRowIds()).toEqual(server.rows.map(({ id }) => id));
      expect(grid.getSnapshot().live?.stale ?? false).toBe(false);
      // Both parts twice, and the last block.
      expect(log.length - sent).toBe(5);
      net.ms = 10;
      await clock.run(3_000);
      expect(log.length - sent).toBe(5);
    });
  }

  it("a server whose first page always has a row in both parts is asked four times while changes wait, not more", async () => {
    const g = await open(
      Array.from({ length: 40 }, () => ({})),
      { pagination: "cursor", cap: 7 },
      { live: deferredLive() },
    );
    const { grid, clock, server, log } = g;
    const sent = log.length;
    grid.setSort([{ field: "account", direction: "asc" }]);
    // Whenever a first part was read, its last row goes behind the cursor that it gave.
    const read = new Set<unknown>();
    for (let t = 0; t < 1_000; t += 1) {
      await clock.run(10);
      for (const request of log.slice(sent)) {
        const { range } = request;
        if (!request.open || read.has(request)) continue;
        if (range.kind !== "cursor" || range.cursor !== undefined) continue;
        read.add(request);
        const rows = server.view({ sort: request.query.sort! });
        rows[6]!.pos = (rows[6]!.pos + rows[7]!.pos) / 2 + 1e-7;
      }
    }
    expect(grid.getSnapshot().live?.stale).toBe(true);
    // Two parts for each try.
    const firstPage = log.slice(sent).filter(({ reason }) => reason?.kind !== "window");
    expect(firstPage.length).toBeLessThanOrEqual(8);
    grid.destroy();
  });
});
