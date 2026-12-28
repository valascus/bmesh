/** Rows on top of the list (§7.11, §8.12.7): T-CR-08, T-CR-11, T-CR-16 and the open part of T-QS-03. */
import { describe, expect, it } from "vitest";
import { open, prng, type Config, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import type { FilterExpr } from "../adapter/query";
import { deferredLive } from "../live/deferred-live";
import { querySurface } from "../query/query-surface";
import { scopedSelection } from "../selection/selection-store";
import { childRows } from "./child-rows";
import { keepOnTop } from "./keep-on-top";
import { internalOf } from "../grid/internal-grid-api";

const start = async (
  count: number,
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const view = await open(
    Array.from({ length: count }, () => ({})),
    { blockSize: 10, ...config },
    { keepOnTop: keepOnTop(), querySurface: querySurface(), ...options },
  );
  const { server, grid, clock } = view;
  let made = 0;
  return {
    ...view,
    /** The server stores a new row; `pos` is where it sorts. */
    create(pos = 1e6, more: Partial<Item> = {}): Item {
      const row = { ...server.make(pos, 1, 1), region: "R0", id: `new${(made += 1)}`, ...more };
      server.rows.push(row as Item);
      return row as Item;
    },
    asked: () => view.log.length,
    settle: () => clock.run(1000),
    ids: () => grid.getSnapshot().rows.map((r) => r.rowId),
    /** Every row of the list, by its index. */
    indexOf: (id: string) => internalOf(grid)._displayRows().indexOf(id),
  };
};
const inR0: FilterExpr<Item> = {
  kind: "predicate",
  predicate: { field: "region", op: "eq", value: "R0" },
} as never;
const newIds = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `new${from + i}`);

describe("rows on top", () => {
  it("T-CR-08 created rows show first, without a request, and are ordinary rows", async () => {
    const t = await start(100, {}, { selection: scopedSelection() });
    const before = t.asked();
    const [a, b] = [t.create(), t.create()];
    expect(t.grid.keepOnTop!([a, b])).toEqual({ ok: true, value: undefined });
    await t.settle();
    expect(t.ids().slice(0, 4)).toEqual(["new1", "new2", "r0", "r1"]);
    expect(t.asked()).toBe(before);
    expect(t.grid.getKeepOnTopIds!()).toEqual(["new1", "new2"]);
    expect(t.grid.getRow("new2")).toEqual(b);
    expect(t.grid.getRenderRow("new1")).toMatchObject({ kind: "data", row: a });
    expect([t.indexOf("new1"), t.indexOf("r0"), t.indexOf("r9")]).toEqual([0, 2, 11]);
    t.grid.selectRows(["new1"]);
    expect(t.grid.isRowSelected("new1")).toBe(true);
  });

  it("T-CR-08 a row on top shows once, also when its own block has loaded it", async () => {
    const t = await start(100);
    const row = t.create(24.5); // between r24 and r25
    t.grid.keepOnTop!([row]);
    expect(internalOf(t.grid)._hasUnplacedRows!()).toBe(true);
    await t.scroll(20);
    await t.scroll(60);
    await t.scroll(18);
    const all = t.ids();
    expect(all).not.toContain("new1");
    expect(all.join()).toContain("r24,r25");
    await t.scroll(0);
    expect(t.ids().filter((id) => id === "new1")).toEqual(["new1"]);
    expect(t.ids()[0]).toBe("new1");
  });

  it("T-CR-08 the echo of the server puts it into its place; it stays on top, once", async () => {
    const t = await start(100);
    const row = t.create(2.5);
    t.grid.keepOnTop!([row]);
    t.server.emit([{ kind: "row-insert", rowId: row.id, row, index: 3 }]);
    await t.settle();
    expect(t.ids().slice(0, 6)).toEqual(["new1", "r0", "r1", "r2", "r3", "r4"]);
    expect(internalOf(t.grid)._hasUnplacedRows!()).toBe(false);
    t.grid.releaseKeepOnTop!();
    await t.settle();
    expect(t.ids().slice(0, 6)).toEqual(["r0", "r1", "r2", "new1", "r3", "r4"]);
  });

  it("T-CR-08 live changes and deletes of a row on top are applied", async () => {
    const t = await start(100);
    const row = t.create();
    t.grid.keepOnTop!([row, t.create()]);
    const next = { ...row, v: 7 };
    const heard: string[] = [];
    t.grid.subscribeCell("new1", "v", () => heard.push("v"));
    t.server.emit([{ kind: "row-update", rowId: "new1", row: next, previousRow: row }]);
    await t.settle();
    expect(t.grid.getCellValue("new1", "v")).toBe(7);
    expect(new Set(heard)).toEqual(new Set(["v"]));
    t.server.rows = t.server.rows.filter((r) => r.id !== "new1");
    t.server.emit([{ kind: "row-delete", rowId: "new1", row: next, index: 100 }]);
    await t.settle();
    expect(t.ids().slice(0, 2)).toEqual(["new2", "r0"]);
    expect(t.grid.getRow("new1")).toBeUndefined();
  });

  it("T-CR-08 what was said while the row was created counts, also when the answer is older", async () => {
    const t = await start(100);
    const [a, b] = [t.create(), t.create()];
    const done = internalOf(t.grid)._awaitRows!();
    t.server.emit([
      { kind: "cell-update", rowId: a.id, field: "v", value: 9, previousValue: 0 },
      { kind: "row-delete", rowId: b.id, row: b, index: 101 },
    ]);
    await t.settle();
    t.grid.keepOnTop!([a, b]);
    done();
    await t.settle();
    expect(t.ids().slice(0, 2)).toEqual(["new1", "r0"]);
    expect(t.grid.getCellValue("new1", "v")).toBe(9);
  });

  it("T-CR-08, E-153 on an empty list, and before the first answer", async () => {
    const t = await start(0);
    t.grid.keepOnTop!([t.create()]);
    await t.settle();
    expect(t.ids()).toEqual(["new1"]);
    const u = await start(30);
    u.grid.refresh({ mode: "reset" });
    u.grid.keepOnTop!([u.create()]);
    await u.settle();
    expect(u.ids().slice(0, 2)).toEqual(["new1", "r0"]);
  });

  it("T-CR-08 the view stays where the user is, and the first block stays loaded", async () => {
    const t = await start(400, { maxBlocks: 6 });
    await t.scroll(100);
    const first = t.grid.getSnapshot().rows[8]!.rowId;
    t.grid.keepOnTop!([t.create(), t.create()]);
    await t.settle();
    const { rows, rowsStartIndex, viewport } = t.grid.getSnapshot();
    const at = rows.findIndex((r) => r.rowId === first) + rowsStartIndex;
    expect(at * viewport.rowHeight - viewport.scrollTop).toBeLessThan(10 * viewport.rowHeight);
    await t.scroll(0);
    await t.scroll(300);
    expect(t.indexOf("new1")).toBe(0);
    expect(t.indexOf("r0")).toBe(2);
  });

  it("T-CR-08 not while grouped", async () => {
    const t = await start(20, { groupBy: ["region"] });
    expect(t.grid.keepOnTop!([t.create()])).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(t.grid.keepOnTop!(["nobody"]).ok).toBe(false);
  });

  it("T-CR-08 with child rows and detail rows of a row on top", async () => {
    const t = await start(
      30,
      { lines: true, detail: true },
      {
        childRows: childRows(),
        detailRows: true,
        detailRowEstimatedHeight: 20,
      },
    );
    const row = t.create(1e6, { childCount: 2, lineValue: 1 });
    t.grid.keepOnTop!([row]);
    t.grid.toggleDetail("new1");
    await t.settle();
    expect(t.ids().slice(0, 3)).toEqual(["new1", "detail:new1", "r0"]);
    expect(t.indexOf("detail:new1")).toBe(1);
    t.grid.toggleDetail("new1");
    expect(t.grid.toggleChildren("r0").ok).toBe(false); // it has no lines
    await t.settle();
    expect(t.ids().slice(0, 2)).toEqual(["new1", "r0"]);
  });

  it("T-CR-16, E-177 two creates of 300: 500 stay, the oldest go, and nothing is refused", async () => {
    const t = await start(50);
    const first = Array.from({ length: 300 }, () => t.create());
    const second = Array.from({ length: 300 }, () => t.create());
    expect(t.grid.keepOnTop!(first).ok).toBe(true);
    expect(t.grid.getKeepOnTopIds!()).toEqual(newIds(1, 300));
    expect(t.grid.keepOnTop!(second).ok).toBe(true);
    expect(t.grid.getKeepOnTopIds!()).toEqual([...newIds(301, 600), ...newIds(1, 200)]);
    await t.settle();
    expect(t.indexOf("r0")).toBe(500);
  });

  it.each([
    ["sort", (g) => g.setSort([{ field: "n", direction: "asc" }])],
    ["filter", (g) => g.setFilter(inR0)],
    ["search", (g) => (g.setSearch("R0"), g.flushQuery())],
    ["params", (g) => g.setParams({ mode: "all" })],
    ["group", (g) => g.setGroupBy([{ field: "region" }])],
    ["refresh", (g) => g.refresh()],
    ["refresh, reset", (g) => g.refresh({ mode: "reset" })],
  ] as [string, (grid: Awaited<ReturnType<typeof start>>["grid"]) => unknown][])(
    "T-QS-03 %s lets the rows on top go",
    async (_name, act) => {
      const t = await start(60);
      t.grid.keepOnTop!([t.create(1e6)]);
      await t.settle();
      act(t.grid);
      await t.settle();
      expect(t.grid.getKeepOnTopIds!()).toEqual([]);
      // This server cannot search: the request fails, and what was on screen stays there.
      if (_name !== "search") expect(t.ids()[0]).not.toBe("new1");
    },
  );

  it("T-QS-03 a refresh keeps them until its rows land; one that fails keeps them", async () => {
    const t = await start(60);
    t.grid.keepOnTop!([t.create()]);
    await t.settle();
    t.net.result = "error";
    t.grid.refresh();
    await t.settle();
    expect(t.ids().slice(0, 2)).toEqual(["new1", "r0"]);
    t.net.result = "ok";
    t.grid.refresh();
    await t.clock.run(50);
    expect(t.ids()[0]).toBe("new1");
    await t.settle();
    expect(t.ids()[0]).toBe("r0");
  });

  it("T-QS-03 an invalidate of the server, a stop and a start keep them", async () => {
    const t = await start(60);
    t.grid.keepOnTop!([t.create()]);
    t.grid.invalidate("server");
    await t.settle();
    t.grid.stop();
    t.grid.start();
    await t.settle();
    expect(t.ids().slice(0, 2)).toEqual(["new1", "r0"]);
  });

  it("T-CR-08 with waiting live changes: the rows show at once and nothing is applied", async () => {
    const t = await start(60, {}, { live: deferredLive() });
    t.server.emit([{ kind: "cell-update", rowId: "r1", field: "v", value: 5, previousValue: 0 }]);
    await t.settle();
    const row = t.create();
    t.grid.keepOnTop!([row]);
    await t.settle();
    expect(t.ids().slice(0, 3)).toEqual(["new1", "r0", "r1"]);
    expect(t.grid.getCellValue("r1", "v")).toBe(0);
    await t.grid.applyPending();
    await t.settle();
    expect(t.grid.getCellValue("r1", "v")).toBe(5);
    expect(t.ids()[0]).toBe("new1");
  });

  it("T-CR-08 a grid without the option refuses, and keeps no row on top", async () => {
    const t = await start(5, {}, { keepOnTop: undefined } as never);
    expect(t.grid.keepOnTop(["r1"])).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(t.grid.getKeepOnTopIds()).toEqual([]);
  });
});

describe("rows on top, at random", () => {
  /**
   * The server tells of every change, so the list has to be: the rows on top, newest create first, then
   * the server's rows without them. Compared at rest, at every place of the window.
   */
  const run = async (seed: number): Promise<void> => {
    const rand = prng(seed);
    const pick = (n: number): number => Math.floor(rand() * n);
    const t = await start(20 + pick(60), { maxBlocks: 4 + pick(20) }, { overscanRows: 3 });
    const query = { sort: undefined as "asc" | "desc" | undefined, region: false };
    let top: string[] = [];
    const list = (): Item[] =>
      t.server.view({
        ...(query.region ? { filter: inR0 } : {}),
        ...(query.sort ? { sort: [{ field: "n", direction: query.sort }] } : {}),
      } as never);
    const placeOf = (id: string): number => list().findIndex((r) => r.id === id);
    const steps: string[] = [];
    for (let step = 0; step < 30; step += 1) {
      const kind = pick(10);
      const known = t.server.rows[pick(t.server.rows.length)];
      if (kind <= 2) {
        const isEarly = rand() < 0.5;
        const created = Array.from({ length: 1 + pick(3) }, () => {
          const row = t.create(rand() * 80, rand() < 0.2 ? { region: "R9" } : {});
          const index = placeOf(row.id);
          if (index >= 0) t.server.emit([{ kind: "row-insert", rowId: row.id, row, index }]);
          return row;
        });
        if (isEarly) await t.clock.run(pick(60));
        t.grid.keepOnTop!(created);
        top = [...created.map((r) => r.id), ...top];
        steps.push(`create ${created.map((r) => r.id).join()}`);
      } else if (kind <= 4 && known) {
        const next = { ...known, v: known.v + 1 };
        t.server.rows[t.server.rows.indexOf(known)] = next;
        t.server.emit([{ kind: "row-update", rowId: next.id, row: next, previousRow: known }]);
        steps.push(`update ${next.id}`);
      } else if (kind === 5 && known) {
        const index = placeOf(known.id);
        t.server.rows = t.server.rows.filter((r) => r !== known);
        // One that the query hides is told too: the grid has it on top.
        t.server.emit([
          { kind: "row-delete", rowId: known.id, row: known, index: index < 0 ? 1e6 : index },
        ]);
        top = top.filter((id) => id !== known.id);
        steps.push(`delete ${known.id}`);
      } else if (kind === 6) {
        t.grid.setViewport({ scrollTop: pick(80) * t.grid.getSnapshot().viewport.rowHeight });
        steps.push("scroll");
      } else if (kind === 7) {
        const act = pick(5);
        if (act === 0) {
          query.sort = query.sort === "asc" ? "desc" : "asc";
          t.grid.setSort([{ field: "n", direction: query.sort }]);
        } else if (act === 1) {
          query.region = !query.region;
          t.grid.setFilter(query.region ? inR0 : undefined);
        } else if (act === 2) t.grid.refresh();
        else if (act === 3) t.grid.releaseKeepOnTop!();
        else t.grid.refresh({ mode: "reset" });
        top = [];
        steps.push(["sort", "filter", "refresh", "release", "reset"][act]!);
        if (act === 2) await t.settle(); // it lets them go when it lands
      } else if (kind === 8) t.grid.invalidate("test");
      if (rand() < 0.6) continue;
      await t.settle();
      // A browser does not scroll past the end of a list that has become shorter.
      const { scrollHeight = 0, viewport: port } = t.grid.getSnapshot();
      const end = Math.max(0, scrollHeight - port.containerHeight);
      if (port.scrollTop > end) t.grid.setViewport({ scrollTop: end });
      await t.settle();
      const { rows, rowsStartIndex } = t.grid.getSnapshot();
      // They come before the first row of the list: they show once that one is read.
      const loaded = new Set(t.grid.getLoadedRowIds());
      const isPlaced =
        t.grid.getLoadedRowIds().length === 0 ||
        internalOf(t.grid)._displayRows().rowAt(0)?.kind === "data";
      const expected = [
        ...(isPlaced ? top : []),
        // The place of a row on top counts until its block is read (INV-18).
        ...list().flatMap(({ id }) =>
          !top.includes(id) ? [id] : loaded.has(id) ? [] : ["(not read yet)"],
        ),
      ];
      const shown = rows.map((r) => r.rowId);
      const said = `seed ${seed}: ${steps.join("; ")}`;
      expect(shown, said).toEqual(expected.slice(rowsStartIndex, rowsStartIndex + shown.length));
      // On top of the count that the grid has: that one can be off by itself after inserts that come while
      // a query loads (seeds 3001 and 6038, also without rows on top).
      const { totalCount = 0 } = t.grid.getSnapshot();
      expect(internalOf(t.grid)._displayRows().size(), said).toBe(
        totalCount + (isPlaced ? top.length : 0) - top.filter((id) => loaded.has(id)).length,
      );
      for (const row of rows) {
        const own = t.server.rows.find((r) => r.id === row.rowId);
        expect(t.grid.getCellValue(row.rowId!, "v"), `${said}; ${row.rowId}`).toBe(own?.v);
        expect(internalOf(t.grid)._displayRows().indexOf(row.rowId!), said).toBe(
          expected.indexOf(row.rowId!),
        );
      }
    }
  };
  const from = Number(process.env.BMESH_KEEP_FROM ?? 1);
  const runs = Number(process.env.BMESH_KEEP_RUNS ?? 150);
  it(`T-CR-08 the list is the rows on top, then the server's without them (${runs} runs)`, async () => {
    for (let seed = from; seed < from + runs; seed += 1) await run(seed);
  }, 120_000);
});
