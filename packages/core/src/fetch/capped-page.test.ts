/** T-BC-43: a page that a server cuts short is completed with rows of the same moment. */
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

describe("T-BC-43 the server changes between the two parts of a capped page, and tells nobody", () => {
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

describe("T-BC-43 a row moves from the first part of a capped page to the second one", () => {
  for (const count of ["exact", "none"] as const) {
    it(`cursor pages, count ${count}: it is there once, and no place loads for ever (soak seeds 70000020, 30000049)`, async () => {
      const g = await open(
        Array.from({ length: 60 }, () => ({})),
        { cap: 13, pagination: "cursor", count },
      );
      const sent = g.log.length;
      g.grid.refresh({ mode: "reset" });
      for (let i = 0; i < 100 && g.log.length < sent + 1; i += 1) await g.clock.run(5);
      // The rest of the page is asked for after r12, the last row that was read, and that one moves on.
      await g.clock.run(g.net.ms - 5);
      g.server.rows = g.server.rows.map((r) => (r.id === "r12" ? { ...r, pos: 14.5 } : r));
      await g.clock.run(3_000);
      const { rows } = g.grid.getSnapshot();
      expect(rows.map(({ kind }) => kind)).not.toContain("placeholder");
      const wanted = order(g).map(({ id }) => id);
      expect(rows.map(({ rowId }) => rowId)).toEqual(wanted.slice(0, rows.length));
      expect(rows.length).toBeGreaterThan(15);
      expect(g.log.length - sent).toBeLessThanOrEqual(6);
      g.grid.destroy();
    });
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

describe("T-BC-44 a cursor view that dropped the blocks above", () => {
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

const ids = (g: G): string[] =>
  g.grid.getSnapshot().rows.map((r) => (r.kind === "placeholder" ? `(${r.state})` : r.rowId));

/**
 * `completePage` asks for the page again when the count changed. When the
 * list ends in the new one it has no `nextCursor`, and there is no rest: without a cursor that would be the
 * start of the list.
 */
describe("T-BC-48 cursor, capped page: the last row goes between the two parts", () => {
  const lastRowGoes = async (n: number, k: number, deferred: boolean): Promise<G> => {
    const g = await open(
      Array.from({ length: n }, (): Partial<Item> => ({})),
      { cap: 13, pagination: "cursor" },
      deferred ? { live: deferredLive() } : {},
    );
    const at = n - VISIBLE - 2;
    for (let i = 0; i <= at; i += 5) await g.scroll(i);
    await g.scroll(at);
    const sent = g.log.length;
    g.grid.refresh();
    let done = false;
    await g.clock.run(6_000, () => {
      if (done || g.log.length !== sent + k) return;
      done = true;
      g.server.rows = g.server.rows.slice(0, n - 1);
    });
    expect(done).toBe(true);
    return g;
  };
  it("without the option: the first rows do not show again after the last one", async () => {
    const g = await lastRowGoes(54, 5, false);
    expect(g.server.rows).toHaveLength(53);
    expect(ids(g).slice(-5)).toEqual(["r48", "r49", "r50", "r51", "r52"]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
  it("deferred: no row loads for ever", async () => {
    const g = await lastRowGoes(74, 7, true);
    expect(ids(g).filter((id) => id === "(loading)")).toEqual([]);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("T-BC-49 a page has a row more than twice", () => {
  it("it is an error that names the id, not a row that loads for ever", async () => {
    const places = new Set([3, 5, 7]);
    const g = await open(
      Array.from({ length: 40 }, (_, i): Partial<Item> => (places.has(i) ? { id: "x" } : {})),
    );
    const { queryState, rows } = g.grid.getSnapshot();
    expect(queryState).toMatchObject({ kind: "error", error: { kind: "validation" } });
    expect(queryState.kind === "error" && queryState.error.message).toContain('"x"');
    expect(rows).toEqual([]);
    g.grid.destroy();
  });
});

it("a server that has the row at the seam in both parts every time is not asked without end", async () => {
  const g = await open(
    Array.from({ length: 60 }, () => ({})),
    { cap: 13, pagination: "cursor" },
  );
  const adapter = g.connect(g.server);
  let calls = 0;
  let last: Item | undefined;
  g.grid.setAdapter({
    ...adapter,
    async getRows(query, ctx) {
      calls += 1;
      const answer = await adapter.getRows(query, ctx);
      if (!answer.ok || answer.value.kind !== "flat") return answer;
      const { rows } = answer.value;
      if (query.range.limit < 13) {
        return { ok: true, value: { ...answer.value, rows: [last!, ...rows.slice(1)] } };
      }
      last = rows.at(-1);
      return answer;
    },
  });
  await g.clock.run(5_000);
  expect(calls).toBeGreaterThan(3);
  expect(calls).toBeLessThanOrEqual(16);
  const sent = calls;
  await g.clock.run(20_000);
  expect(calls).toBe(sent);
  g.grid.destroy();
});
