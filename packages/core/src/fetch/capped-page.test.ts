/** T-BC-40: a page that a server cuts short is completed with rows of the same moment. */
import { describe, expect, it } from "vitest";
import { deferredLive } from "../live/deferred-live";
import { firstStartable } from "./cursor-walk";
import { planBlockRuns } from "./fetch-scheduler";
import { open, ROW, VISIBLE, type Item } from "./soak.harness";

type G = Awaited<ReturnType<typeof open>>;
const order = (g: G): Item[] => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const change = {
  "a row comes": (g: G) =>
    void g.server.rows.push({
      id: "new",
      region: "R0",
      account: "A0",
      desk: null,
      n: 0,
      v: 0,
      pos: 2.5,
    }),
  "a row goes": (g: G) => void (g.server.rows = g.server.rows.filter((r) => r.id !== "r3")),
};

describe("T-BC-40 the server changes between the two parts of a capped page, and tells nobody", () => {
  for (const deferred of [false, true]) {
    for (const [name, apply] of Object.entries(change)) {
      it(`${name}, ${deferred ? "deferred" : "without the option"}: every row loads, once`, async () => {
        const g = await open(
          Array.from({ length: 400 }, () => ({})),
          { cap: 13 },
          deferred ? { live: deferredLive() } : {},
        );
        const sent = g.log.length;
        g.grid.refresh({ mode: "reset" });
        // The first part has been read by the server, and is on its way back.
        for (let i = 0; i < 100 && g.log.length < sent + 1; i += 1) await g.clock.run(5);
        apply(g);
        await g.clock.run(3_000);
        const { rows } = g.grid.getSnapshot();
        const shown = rows.slice(0, VISIBLE);
        expect(shown.map((r) => (r.kind === "placeholder" ? r.state : r.rowId))).toEqual(
          order(g)
            .slice(0, VISIBLE)
            .map((r) => r.id),
        );
        g.grid.setViewport({ scrollTop: 10 * ROW });
        await g.clock.run(1_000);
        expect(g.problems()).toEqual([]);
        g.grid.destroy();
      });
    }
  }
});

describe("T-LV-52 deferred: a row comes and another one goes between the two parts", () => {
  const swap = (g: G): void => {
    change["a row comes"](g);
    g.server.rows = g.server.rows.filter((r) => r.id !== "r300");
  };
  const gaps = (g: G) =>
    g.grid.getSnapshot().rows.filter((r) => r.kind === "placeholder" && r.state === "loading");

  it("a refresh reads the page again: its count says nothing, but it repeats a row", async () => {
    const g = await open(
      Array.from({ length: 400 }, () => ({})),
      { cap: 13 },
      { live: deferredLive() },
    );
    const sent = g.log.length;
    g.grid.refresh();
    for (let i = 0; i < 100 && g.log.length < sent + 1; i += 1) await g.clock.run(5);
    swap(g);
    await g.clock.run(3_000);
    g.grid.setViewport({ scrollTop: 6 * ROW });
    await g.clock.run(3_000);
    expect(gaps(g)).toEqual([]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("a page that a scroll asked for is not taken, and the list is marked", async () => {
    const g = await open(
      Array.from({ length: 400 }, () => ({})),
      { cap: 13 },
      { live: deferredLive() },
    );
    const sent = g.log.length;
    g.grid.setViewport({ scrollTop: 200 * ROW });
    for (let i = 0; i < 100 && g.log.length < sent + 1; i += 1) await g.clock.run(5);
    swap(g);
    await g.clock.run(3_000);
    g.grid.setViewport({ scrollTop: 206 * ROW });
    await g.clock.run(3_000);
    expect(gaps(g)).toEqual([]);
    expect(g.grid.getSnapshot().live!.stale).toBe(true);
    void g.grid.applyPending();
    await g.clock.run(3_000);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("T-BC-41 a cursor view that dropped the blocks above", () => {
  it("scrolling up asks for them, also when no piece of what is missing starts at a cursor", () => {
    // Pages have two blocks, so every other block has a cursor; 2 to 4 are missing.
    const hasCursor = (block: number): boolean => block % 2 === 0;
    const runs = planBlockRuns({
      pinned: [2, 3, 4, 5, 6, 7],
      visible: [4, 5],
      direction: "up",
      prefetchBlocks: 1,
      maxBlocksPerRequest: 2,
      isMissing: (block) => block < 5,
    });
    expect(runs.some((run) => hasCursor(run.first))).toBe(false);
    expect(firstStartable(runs, hasCursor)).toMatchObject([{ first: 2, count: 1 }]);
    expect(firstStartable(runs, () => false)).toEqual([]);
  });
});
