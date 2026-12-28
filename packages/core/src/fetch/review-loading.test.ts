/** Review of the faults of section 5.5: what a refresh and a first page may cost, and rows that came inline. */
import { describe, expect, it } from "vitest";
import { encodePathKey } from "../group-tree/path-key";
import { deferredLive } from "../live/deferred-live";
import { open, soak, type Config } from "./soak.harness";

const pad = (i: number): string => `R${String(i).padStart(4, "0")}`;

describe("review: requests of a refresh and of a first page", () => {
  for (const how of ["refresh", "invalidate"] as const) {
    it(`${how}: 1,000 closed groups of which pushes have emptied all but ten cost at most 10 requests`, async () => {
      const g = await open(
        Array.from({ length: 1_000 }, (_, i) => ({ region: pad(i) })),
        { groupBy: ["region"], maxPage: 10, maxBlocks: 100 },
      );
      const { grid, clock, server, log } = g;
      for (let i = 0; i < 1_000; i += 8) await g.scroll(i);
      await g.scroll(0);
      const isGone = (i: number): boolean => i >= 5 && i < 995;
      server.rows = server.rows.filter((_, i) => !isGone(i));
      server.emit(
        Array.from({ length: 990 }, (_, i) => ({
          kind: "group-update" as const,
          pathKey: encodePathKey([{ field: "region", value: pad(5 + i) }]),
          rowCount: 0,
        })),
      );
      await clock.run(1_000);
      expect(g.shown()).toHaveLength(10);
      const sent = log.length;
      if (how === "refresh") void grid.refresh();
      else grid.invalidate();
      await clock.run(10_000);
      expect(g.problems()).toEqual([]);
      // Section 4: at most 10 for a refresh with 30 open groups. Here none is open.
      expect(log.length - sent).toBeLessThanOrEqual(10);
      grid.destroy();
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

// Settings of `soak.test.ts` and `selection.soak.test.ts`.
const base: Config = {
  pagination: "offset",
  groupBy: [],
  count: "exact",
  native: true,
  inline: false,
  shared: false,
  blockSize: 10,
  maxBlocks: 14,
  rows: 400,
  regions: 30,
  accounts: 25,
  faults: true,
};
const seeds: readonly (readonly [string, number, number, Partial<Config>])[] = [
  // A last place of the screen has no row after an apply, so a newer list is read (ADR-0024). The model
  // does not know that place: nothing is drawn there. Since be2e5b70.
  [
    "a blank last place is a gap for the model too",
    860001543,
    40,
    {
      rows: 150,
      regions: 8,
      accounts: 6,
      extended: true,
      deferred: true,
      select: {},
      counts: true,
    },
  ],
  // Older: `seedBlocks` does not note in the extent what came inline, so a page that is read again later
  // cuts the list at the estimate, while the block behind it stays "ready".
  [
    "subgroups that came inline are not cut at an estimate",
    850000296,
    60,
    {
      groupBy: ["region", "account"],
      inline: true,
      count: "approximate",
      estimate: 0.8,
      more: true,
      counting: true,
    },
  ],
  // Older: a change while a request waits in the shared scheduler marks its answer as miscounted.
  [
    "a request that starts after a change has counted it",
    850000253,
    60,
    { lines: true, shared: true, extended: true, more: true, counting: true },
  ],
];
describe("review: seeds of the soak", () => {
  for (const [what, seed, steps, config] of seeds) {
    it(`${what}: seed ${seed}`, async () => {
      expect((await soak({ ...base, ...config }, seed, steps)).failure).toBeUndefined();
    });
  }
});
