/** Review of P8, the open row (R-PRO-24, §7.7, §8.17.6): attacks on `trackOpenRow`. */
import { describe, expect, it } from "vitest";
import { open, prng, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { deferredLive } from "../live/deferred-live";
import type { LivePatch } from "../live/patch";
import { scopedSelection } from "../selection/selection-store";
import { totals } from "../totals/totals";
import { viewState } from "../view-state/view-state-controller";
import { interactionOf } from "./open-row";
import { trackOpenRow } from "./track-open-row";

type Options = Partial<CreateGridOptions<Item>>;
const rowsOf = (count: number): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => ({ region: i % 2 ? "R1" : "R0" }));
const only = (region: string) =>
  ({ kind: "predicate", predicate: { field: "region", op: "eq", value: region } }) as const;

const openAt = async (
  id: string | undefined,
  options: Options = {},
  config: Parameters<typeof open>[1] = {},
) => {
  const g = await open(
    rowsOf(200),
    { maxPage: 20, ...config },
    { openRow: trackOpenRow(), ...options },
  );
  const host = interactionOf(g.grid);
  const removed: string[] = [];
  g.grid.events.rowRemoved!.subscribe(({ rowIds }) => removed.push(...rowIds));
  if (id !== undefined) {
    if (config.groupBy === undefined) {
      await g.scroll(Number(id.slice(1)));
      host.setOpenRow(id);
      await g.scroll(0);
    } else host.setOpenRow(id);
  }
  g.log.length = 0;
  return {
    ...g,
    host,
    removed,
    asked: () =>
      g.log.filter(({ reason }) => reason?.kind === "aux" && reason.op === "resolve-row"),
    write(rowId: string, change: Partial<Item>) {
      g.server.rows = g.server.rows.map((r) => (r.id === rowId ? { ...r, ...change } : r));
    },
    drop(rowId: string): LivePatch<Item> {
      const index = g.server.rows.findIndex((r) => r.id === rowId);
      const row = g.server.rows[index]!;
      g.server.rows = g.server.rows.filter((r) => r !== row);
      return { kind: "row-delete", rowId, row, index };
    },
    set(rowId: string, field: "region" | "v", value: string | number): LivePatch<Item> {
      const row = g.server.rows.find((r) => r.id === rowId)!;
      g.server.rows = g.server.rows.map((r) => (r === row ? { ...r, [field]: value } : r));
      return { kind: "cell-update", rowId, field, value, previousValue: row[field] } as never;
    },
  };
};
type G = Awaited<ReturnType<typeof openAt>>;
const untilAsked = async (g: G, count = 1): Promise<void> => {
  for (let i = 0; i < 100 && g.asked().length < count; i += 1) await g.clock.run(10);
  expect(g.asked().length).toBeGreaterThanOrEqual(count);
};

describe("review P8: every option at once", () => {
  const all = (): Options => ({
    totals: totals({ fields: { v: "sum" } } as never),
    live: deferredLive(),
    selection: scopedSelection(),
    viewState: viewState(),
  });
  it("RV-OR-01 refresh, a delete that is applied, a query change", async () => {
    const g = await openAt("r150", all());
    g.write("r150", { v: 4 });
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.host.getOpenRowData()?.v).toBe(4);
    expect(g.asked()).toHaveLength(1);
    g.grid.setFilter(only("R0"));
    await g.clock.run(2000);
    expect(g.removed).toEqual([]);
    g.grid.setFilter(only("R1"));
    await g.clock.run(2000);
    expect(g.removed).toEqual(["r150"]);
  });
  it("RV-OR-02 stop and start, another adapter, destroy", async () => {
    const g = await openAt("r150", all());
    g.drop("r150");
    g.grid.refresh();
    g.grid.stop();
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    g.grid.start();
    await g.clock.run(2000);
    expect(g.removed).toEqual(["r150"]);
    g.host.setOpenRow("r140");
    g.grid.refresh();
    g.grid.setAdapter(g.connect(g.server));
    await g.clock.run(2000);
    expect(g.removed).toEqual(["r150"]);
    g.drop("r140");
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.removed).toEqual(["r150", "r140"]);
    g.grid.refresh();
    g.grid.destroy();
    const { length } = g.log;
    await g.clock.run(2000);
    expect(g.log).toHaveLength(length);
  });
});

describe("review P8: a row that is opened while the rows are on their way", () => {
  it("RV-OR-03 clicked on screen during refresh({ mode: reset }), and gone from the server", async () => {
    const g = await openAt(undefined);
    g.drop("r3");
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r3"]);
  });
  it("RV-OR-04 clicked on screen during a filter change that leaves it out", async () => {
    const g = await openAt(undefined);
    g.grid.setFilter(only("R0"));
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r3"]);
  });
  it("RV-OR-05 and after it: a refresh later still does not find it", async () => {
    const g = await openAt(undefined);
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(20);
    g.host.setOpenRow("r3");
    g.drop("r3");
    g.net.late = true;
    await g.clock.run(3000);
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r3"]);
  });
  it("RV-OR-06 clicked on screen while the rows are being grouped", async () => {
    const g = await openAt(undefined);
    g.grid.setGroupBy([{ field: "region" }]);
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    g.drop("r3");
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r3"]);
  });
  it("RV-OR-07 the same row closed and opened again while it is asked for", async () => {
    const g = await openAt("r150");
    g.drop("r150");
    g.grid.refresh();
    await untilAsked(g);
    g.host.setOpenRow(undefined);
    g.host.setOpenRow("r150");
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r150"]);
  });
});

describe("review P8: live changes", () => {
  it("RV-OR-19 grouped: clicked on screen while a live patch has the rows read again, and gone", async () => {
    const g = await openAt(undefined, {}, { groupBy: ["region"], regions: 2 });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    expect(g.shown()).toContain("r4");
    g.server.emit([g.set("r2", "region", "R1")]);
    await g.clock.run(30);
    expect(g.shown()).toContain("r4");
    g.host.setOpenRow("r4");
    g.net.late = true;
    g.drop("r4");
    await g.clock.run(3000);
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r4"]);
  });
  it("RV-OR-08 a value takes the open row out of the filter: it stays on screen, so it is not gone; the next refresh tells", async () => {
    for (const live of [undefined, deferredLive()]) {
      const g = await openAt(undefined, { ...(live && { live }) });
      g.grid.setFilter(only("R0"));
      await g.clock.run(1000);
      g.host.setOpenRow("r4");
      g.server.emit([g.set("r4", "region", "R1")]);
      await g.clock.run(1000);
      if (live) void g.grid.applyPending();
      await g.clock.run(3000);
      expect(g.shown()).toContain("r4");
      expect(g.removed).toEqual([]);
      g.grid.refresh();
      await g.clock.run(3000);
      expect(g.shown()).not.toContain("r4");
      expect(g.removed).toEqual(["r4"]);
    }
  });
  it("RV-OR-09 deferred: a delete waits, and a refresh or another filter comes before applyPending: told once", async () => {
    for (const change of [
      (g: G) => g.grid.refresh(),
      (g: G) => g.grid.refresh({ mode: "reset" }),
      (g: G) => g.grid.setFilter(only("R1")),
    ]) {
      const g = await openAt("r3", { live: deferredLive() });
      g.server.emit([g.drop("r3")]);
      await g.clock.run(100);
      expect(g.removed).toEqual([]);
      change(g);
      await g.clock.run(3000);
      expect(g.removed).toEqual(["r3"]);
    }
  });
  it("RV-OR-10 grouped: a value moves the open row to a closed group; it is not gone", async () => {
    for (const live of [undefined, deferredLive()]) {
      const g = await openAt(
        "r3",
        { ...(live && { live }) },
        { groupBy: ["region"], regions: 2 },
      );
      g.server.emit([g.set("r3", "region", "R0")]);
      await g.clock.run(1000);
      if (live) void g.grid.applyPending();
      await g.clock.run(3000);
      g.grid.refresh();
      await g.clock.run(3000);
      expect(g.removed).toEqual([]);
      expect(g.host.getOpenRowData()?.region).toBe("R0");
    }
  });
  it("RV-OR-11 deferred: a value waits while the row is asked for, and is applied in place: the question is not lost", async () => {
    const g = await openAt("r150", { live: deferredLive() });
    g.grid.refresh();
    await untilAsked(g);
    g.server.emit([g.set("r150", "v", 5)]);
    await g.clock.run(1000);
    g.drop("r150"); // the server tells nobody
    void g.grid.applyPending();
    await g.clock.run(5000);
    expect(g.asked().length).toBeGreaterThan(1);
    expect(g.removed).toEqual(["r150"]);
  });
  it("RV-OR-12 deferred: the row is deleted and comes back in what waits", async () => {
    const g = await openAt("r3", { live: deferredLive() });
    const gone = g.drop("r3") as Extract<LivePatch<Item>, { kind: "row-delete" }>;
    g.server.emit([gone]);
    await g.clock.run(100);
    g.server.rows.splice(3, 0, { ...gone.row!, v: 7 });
    g.server.emit([{ kind: "row-insert", rowId: "r3", row: { ...gone.row!, v: 7 }, index: 3 }]);
    await g.clock.run(100);
    void g.grid.applyPending();
    await g.clock.run(3000);
    expect(g.removed).toEqual([]);
    expect(g.host.getOpenRowData()?.v).toBe(7);
  });
});

describe("review P8: requests", () => {
  it("RV-OR-13 the request for the row fails; the retry of the user asks again", async () => {
    const g = await openAt("r150");
    g.drop("r150");
    g.grid.refresh();
    await g.clock.run(110);
    g.net.result = "error";
    await untilAsked(g);
    await g.clock.run(3000);
    g.net.result = "ok";
    expect(g.removed).toEqual([]);
    g.grid.retry();
    await g.clock.run(3000);
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed).toEqual(["r150"]);
  });
  it("RV-OR-14 a request for the row that never ends does not block the next refresh for ever", async () => {
    const g = await openAt("r150");
    g.grid.refresh();
    await g.clock.run(90);
    g.net.ms = 1e9;
    await untilAsked(g);
    g.net.ms = 100;
    g.drop("r150");
    g.grid.refresh();
    await g.clock.run(60_000);
    expect(g.removed).toEqual(["r150"]);
  });
  it("RV-OR-15 two grids on one adapter: each asks for its own row", async () => {
    const g = await openAt("r150");
    const other = await openAt("r160");
    g.grid.setAdapter(other.connect(other.server));
    await other.clock.run(10);
    await g.clock.run(1000);
    other.drop("r160");
    g.grid.refresh();
    other.grid.refresh();
    for (let i = 0; i < 100; i += 1) {
      await g.clock.run(16);
      await other.clock.run(16);
    }
    expect(g.removed).toEqual([]);
    expect(other.removed).toEqual(["r160"]);
  });
});

describe("review P8: against a model", () => {
  /** No live patches: only what the grid asks can tell it. At rest after a cause the model decides. */
  const play = async (seed: number, extra: () => Options, grouped: boolean, told = false) => {
    const rand = prng(seed);
    const g = await openAt(undefined, extra(), grouped ? { groupBy: ["region"], regions: 2 } : {});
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
          if (told && index >= 0) g.server.emit([{ kind: "row-delete", rowId: id, row, index } as never]);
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
  it("RV-OR-16 flat", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 25; seed += 1) await play(seed, () => ({}), false);
  });
  it("RV-OR-17 grouped", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 15; seed += 1) await play(seed, () => ({}), true);
  });
  it("RV-OR-18 deferred, with every other option", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 15; seed += 1) {
      await play(
        seed,
        () => ({ live: deferredLive(), selection: scopedSelection(), viewState: viewState() }),
        false,
      );
    }
  });
  it("RV-OR-20 with live patches, at once and deferred", { timeout: 120_000 }, async () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      await play(seed, () => ({}), false, true);
      await play(seed, () => ({ live: deferredLive() }), false, true);
    }
  });
});
