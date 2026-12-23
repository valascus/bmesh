/** The open row against a model: random causes, late answers, stops (R-PRO-24, §7.7, §8.17.6). */
import { describe, expect, it } from "vitest";
import { open, prng, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { deferredLive } from "../live/deferred-live";
import { scopedSelection } from "../selection/selection-store";
import { viewState } from "../view-state/view-state-controller";
import { interactionOf } from "./open-row";
import { trackOpenRow } from "./track-open-row";

type Options = Partial<CreateGridOptions<Item>>;
const rowsOf = (count: number): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => ({ region: i % 2 ? "R1" : "R0" }));
const only = (region: string) =>
  ({ kind: "predicate", predicate: { field: "region", op: "eq", value: region } }) as const;

const start = async (options: Options = {}, config: Parameters<typeof open>[1] = {}) => {
  const g = await open(
    rowsOf(200),
    { maxPage: 20, ...config },
    { openRow: trackOpenRow(), ...options },
  );
  const host = interactionOf(g.grid);
  const removed: string[] = [];
  g.grid.events.rowRemoved!.subscribe(({ rowIds }) => removed.push(...rowIds));
  g.log.length = 0;
  return {
    ...g,
    host,
    removed,
  };
};
describe("the open row against a model", () => {
  /** No live patches: only what the grid asks can tell it. At rest after a cause the model decides. */
  const play = async (seed: number, extra: () => Options, grouped: boolean, told = false) => {
    const rand = prng(seed);
    const g = await start(extra(), grouped ? { groupBy: ["region"], regions: 2 } : {});
    const quiet = g.connect(g.server);
    if (!told) delete quiet.subscribe;
    g.grid.setAdapter(quiet);
    await g.clock.run(1000);
    g.net.honours = false;
    const pick = (n: number) => Math.floor(rand() * n);
    let filter: string | undefined;
    let sort: { field: "n"; direction: "asc" | "desc" }[] = [];
    const indexOf = (id: string) =>
      g.server
        .view({ filter: filter ? only(filter) : undefined, sort } as never)
        .findIndex((r) => r.id === id);
    const story: string[] = [];
    const isThere = (id: string) =>
      g.server.rows.some((r) => r.id === id && (filter === undefined || r.region === filter));
    const kept = new Map<string, Item>();
    for (let round = 0; round < 12; round += 1) {
      const id = `r${pick(200)}`;
      if (!isThere(id)) continue;
      if (!grouped) await g.scroll(pick(150));
      g.host.setOpenRow(undefined);
      g.host.setOpenRow(id);
      g.removed.length = 0;
      story.push(`open ${id}`);
      const steps = 1 + pick(5);
      for (let i = 0; i < steps; i += 1) {
        g.net.ms = 20 + pick(200);
        g.net.late = rand() < 0.5;
        const what = pick(7);
        story.push(String(what));
        if (what === 0) g.grid.refresh();
        else if (what === 1) g.grid.refresh({ mode: "reset" });
        else if (what === 2) {
          filter = [undefined, "R0", "R1"][pick(3)];
          g.grid.setFilter(filter ? only(filter) : undefined);
        } else if (what === 3) {
          const row = g.server.rows.find((r) => r.id === id);
          const index = indexOf(id);
          if (row) kept.set(id, row);
          g.server.rows = g.server.rows.filter((r) => r.id !== id);
          if (told && index >= 0)
            g.server.emit([{ kind: "row-delete", rowId: id, row, index } as never]);
        } else if (what === 4) {
          const row = kept.get(id);
          if (row && !g.server.rows.some((r) => r.id === id)) {
            g.server.rows.push(row);
            const index = indexOf(id);
            if (told && index >= 0) g.server.emit([{ kind: "row-insert", rowId: id, row, index }]);
          }
        } else if (what === 5) {
          sort = [{ field: "n", direction: rand() < 0.5 ? "asc" : "desc" }];
          g.grid.setSort(sort);
        } else {
          g.grid.stop();
          g.grid.start();
        }
        await g.clock.run(pick(300));
      }
      // The last word: the server does not change from here on.
      const before = g.removed.length;
      g.grid.refresh();
      await g.clock.run(6000);
      const why = `seed ${seed}: ${story.join(" ")}`;
      if (isThere(id)) {
        expect(g.removed.length, `${why}: told although it is there`).toBe(before);
        expect(g.host.getOpenRowData(), why).toEqual(g.server.rows.find((r) => r.id === id));
      } else expect(g.removed.length, `${why}: not told`).toBeGreaterThan(0);
      expect(new Set(g.removed).size, why).toBeLessThanOrEqual(1);
    }
  };
  it("T-LV-86 flat", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 25; seed += 1) await play(seed, () => ({}), false);
  });
  it("T-LV-86 grouped", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 15; seed += 1) await play(seed, () => ({}), true);
  });
  it("T-LV-86 deferred, with every other option", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 15; seed += 1) {
      await play(
        seed,
        () => ({ live: deferredLive(), selection: scopedSelection(), viewState: viewState() }),
        false,
      );
    }
  });
  it("T-LV-86 with live patches, at once and deferred", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      await play(seed, () => ({}), false, true);
      await play(seed, () => ({ live: deferredLive() }), false, true);
    }
  });
});
