/** The open row and the server (P8, R-PRO-24): master plan §7.7 `rowRemoved`, §8.17.6, E-125, E-156. */
import { describe, expect, it } from "vitest";
import { err, gridError } from "../adapter/errors";
import { open, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { deferredLive } from "../live/deferred-live";
import type { LivePatch } from "../live/patch";
import { childRows } from "../rows/child-rows";
import { keepOnTop } from "../rows/keep-on-top";
import { line, parents } from "../rows/child-rows.harness";
import { querySurface } from "../query/query-surface";
import { scopedSelection } from "../selection/selection-store";
import { totals } from "../totals/totals";
import { viewState } from "../view-state/view-state-controller";
import { interactionOf } from "./open-row";
import { trackOpenRow } from "./track-open-row";

const rowsOf = (count: number): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => ({ region: i % 2 ? "R1" : "R0" }));
type Options = Partial<CreateGridOptions<Item>>;

/** A grid of 200 rows with `id` open; the window is at its top and pages have 10 rows. */
const openAt = async (
  id: string | undefined,
  options: Options = {},
  config: Parameters<typeof open>[1] = {},
  rows = rowsOf(200),
) => {
  const g = await open(rows, { maxPage: 20, ...config }, { openRow: trackOpenRow(), ...options });
  const host = interactionOf(g.grid);
  const removed: (readonly string[])[] = [];
  g.grid.events.rowRemoved!.subscribe(({ rowIds }) => removed.push(rowIds));
  let told = 0;
  if (id !== undefined) {
    if (config.groupBy === undefined && options.childRows === undefined) {
      await g.scroll(Number(id.slice(1)));
      host.setOpenRow(id);
      await g.scroll(0);
    } else host.setOpenRow(id);
    g.grid.subscribeRow(id, () => (told += 1));
  }
  g.log.length = 0;
  return {
    ...g,
    host,
    removed,
    told: () => told,
    asked: () =>
      g.log.filter(({ reason }) => reason?.kind === "aux" && reason.op === "resolve-row"),
    /** Changes the row on the server, and tells nobody. */
    write(rowId: string, change: Partial<Item>) {
      g.server.rows = g.server.rows.map((r) => (r.id === rowId ? { ...r, ...change } : r));
    },
    /** Changes a value on the server; the patch tells it. */
    set(rowId: string, field: "region" | "v", value: string | number): LivePatch<Item> {
      const row = g.server.rows.find((r) => r.id === rowId)!;
      g.server.rows = g.server.rows.map((r) => (r === row ? { ...r, [field]: value } : r));
      return { kind: "cell-update", rowId, field, value, previousValue: row[field] } as never;
    },
    drop(rowId: string): LivePatch<Item> {
      const index = g.server.rows.findIndex((r) => r.id === rowId);
      const row = g.server.rows[index]!;
      g.server.rows = g.server.rows.filter((r) => r !== row);
      return { kind: "row-delete", rowId, row, index };
    },
  };
};
type G = Awaited<ReturnType<typeof openAt>>;
const untilAsked = async (g: G, count = 1): Promise<void> => {
  for (let i = 0; i < 100 && g.asked().length < count; i += 1) await g.clock.run(10);
  expect(g.asked().length).toBeGreaterThanOrEqual(count);
};
const only = (region: string) =>
  ({ kind: "predicate", predicate: { field: "region", op: "eq", value: region } }) as const;

describe("rowRemoved: a delete is applied", () => {
  it("T-LV-08 at once, with the rows of one flush in one event, and asks for nothing", async () => {
    const g = await openAt("r3");
    g.server.emit([g.drop("r3"), g.drop("r5")]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r3", "r5"]]);
    expect(g.host.getOpenRow()).toBe("r3"); // the app closes the panel
    expect(g.host.getOpenRowData()?.id).toBe("r3");
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toHaveLength(1);
  });

  it("T-LV-08 with applyPending, and not before (E-125)", async () => {
    const g = await openAt("r3", { live: deferredLive() });
    g.server.emit([g.drop("r3")]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    await g.grid.applyPending();
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r3"]]);
    expect(g.asked()).toEqual([]);
  });

  it("T-LV-08 with an applyPending that reads the rows again: one request, one event", async () => {
    const g = await openAt("r3", { live: deferredLive() });
    g.drop("r3");
    for (const observer of g.server.observers) observer.onInvalidate?.("anything");
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    const applied = g.grid.applyPending();
    await g.clock.run(1000);
    expect((await applied).ok).toBe(true);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toEqual([["r3"]]);
  });

  it("T-LV-71 a row that is deleted and inserted in one push has not gone", async () => {
    const g = await openAt("r3");
    const gone = g.drop("r3") as Extract<LivePatch<Item>, { kind: "row-delete" }>;
    g.server.rows.splice(3, 0, { ...gone.row, v: 7 });
    g.server.emit([
      gone,
      { kind: "row-insert", rowId: "r3", row: { ...gone.row, v: 7 }, index: 3 },
    ]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    expect(g.host.getOpenRowData()?.v).toBe(7);
  });
});

describe("the open row outside of the loaded window", () => {
  it("T-LV-12 refresh(): one resolve-row request, the row object is refreshed, no event (E-156)", async () => {
    const g = await openAt("r150");
    g.write("r150", { v: 9 });
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.asked()[0]!.query).toEqual({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "id-in", ids: ["r150"] },
    });
    expect(g.host.getOpenRow()).toBe("r150");
    expect(g.host.getOpenRowData()?.v).toBe(9);
    expect(g.told()).toBe(1); // what draws the panel hears of it (`api.subscribeRow`)
    expect(g.removed).toEqual([]);
    // It stays, also when an older copy of the row is still cached and something is published.
    await g.scroll(3);
    expect(g.host.getOpenRowData()?.v).toBe(9);
    expect(g.asked()).toHaveLength(1);
  });

  it("T-LV-12 with the filter and the search of the view, without its order", async () => {
    const g = await openAt("r151");
    g.grid.setFilter(only("R1"));
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.asked()[0]!.query).toEqual({
      range: { kind: "offset", offset: 0, limit: 1 },
      filter: { kind: "and", children: [{ kind: "id-in", ids: ["r151"] }, only("R1")] },
    });
    expect(g.removed).toEqual([]);
  });

  it("T-LV-12 refresh(): rowRemoved when the server no longer has it, once", async () => {
    const g = await openAt("r150");
    g.drop("r150");
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(2000);
    expect(g.removed).toEqual([["r150"]]);
    expect(g.host.getOpenRowData()?.id).toBe("r150");
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.removed).toHaveLength(1);
  });

  it("T-LV-12 a query change: rowRemoved when it no longer matches", async () => {
    const g = await openAt("r3");
    g.grid.setFilter(only("R0"));
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toEqual([["r3"]]);
  });

  it("T-LV-72 no request when the row is loaded, or none is open, or the option is not used", async () => {
    const g = await openAt("r3");
    g.write("r3", { v: 4 });
    g.grid.refresh();
    await g.clock.run(1000);
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(1000);
    expect(g.host.getOpenRowData()?.v).toBe(4);
    g.host.setOpenRow(undefined);
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);

    // Without the option nothing is asked and the event, which is there, stays silent.
    const plain = await openAt("r150", { openRow: undefined as never });
    plain.drop("r150");
    plain.grid.refresh({ mode: "reset" });
    await plain.clock.run(2000);
    expect(plain.asked()).toEqual([]);
    expect(plain.removed).toEqual([]);
  });

  it("T-LV-72 scrolling, patches of other rows and an expansion are no cause", async () => {
    const g = await openAt("r150", { detailRows: true });
    await g.scroll(60);
    g.server.emit([
      { kind: "cell-update", rowId: "r70", field: "v", value: 1, previousValue: 0 },
      g.drop("r60"),
    ]);
    await g.clock.run(1000);
    g.grid.setColumnWidth("n", 200);
    g.grid.toggleDetail("r61");
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([["r60"]]);
  });

  it("T-LV-73 an adapter without id-in: gone after another filter, kept after a refresh and a sort", async () => {
    const g = await openAt("r151");
    const refuse = { ...g.connect(g.server) };
    const { getRows } = refuse;
    refuse.getRows = async (query, ctx) =>
      JSON.stringify(query.filter ?? "").includes("id-in")
        ? err(gridError("validation", "Unsupported filter."))
        : getRows(query, ctx);
    g.grid.setAdapter(refuse);
    await g.clock.run(1000);
    for (const change of [
      () => g.grid.refresh(),
      () => g.grid.invalidate("anything"),
      () => g.grid.setSort([{ field: "n", direction: "asc" }]),
      () => g.grid.setGroupBy([{ field: "region" }]),
    ]) {
      change();
      await g.clock.run(1000);
      expect(g.removed).toEqual([]);
      expect(g.host.getOpenRowData()?.id).toBe("r151");
    }
    g.grid.setFilter(only("R1"));
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r151"]]);
  });

  it("T-LV-73 without id-in a filter stays one, whatever comes before its answer", async () => {
    for (const next of [
      (g: G) => g.grid.setSort([{ field: "n", direction: "asc" }]),
      (g: G) => g.grid.refresh(),
      (g: G) => g.grid.invalidate("anything"),
    ]) {
      for (const wait of [0, 50, 130]) {
        const g = await openAt("r151");
        const plain = g.connect(g.server);
        g.grid.setAdapter({
          ...plain,
          getRows: async (query, ctx) =>
            JSON.stringify(query.filter ?? "").includes("id-in")
              ? (await g.clock.run(0), err(gridError("validation", "Unsupported filter.")))
              : plain.getRows(query, ctx),
        });
        await g.clock.run(1000);
        g.grid.setFilter(only("R1"));
        await g.clock.run(wait);
        next(g);
        await g.clock.run(2000);
        expect(g.removed).toEqual([["r151"]]);
      }
    }
  });

  it("T-LV-73 without id-in, a refresh and a stop while a filter waits for its answer: still a filter", async () => {
    const g = await openAt("r151");
    const plain = g.connect(g.server);
    let asked = 0;
    g.grid.setAdapter({
      ...plain,
      getRows: (query, ctx) => {
        if (!JSON.stringify(query.filter ?? "").includes("id-in")) return plain.getRows(query, ctx);
        asked += 1;
        return new Promise((resolve) => {
          const answer = () => resolve(err(gridError("validation", "Unsupported filter.")));
          g.clock.scheduleAfter(500, answer);
        });
      },
    });
    await g.clock.run(1000);
    g.grid.setFilter(only("R1"));
    while (asked === 0) await g.clock.run(10);
    g.grid.refresh();
    g.grid.stop();
    g.grid.start();
    await g.clock.run(3000);
    expect(asked).toBe(2);
    expect(g.removed).toEqual([["r151"]]);
  });

  it("T-LV-73 an adapter that cannot filter is not asked", async () => {
    const g = await openAt("r150", { querySurface: querySurface() });
    const plain = g.connect(g.server);
    g.grid.setAdapter({
      ...plain,
      capabilities: { ...plain.capabilities, filtering: { enabled: false, operators: [] } },
    });
    await g.clock.run(1000);
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    g.grid.setParams({ period: "2026-12" }); // it may match, but nobody can say so
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([["r150"]]);
  });

  it("T-LV-73 a failed request, and one that the server refused, close nothing and are not repeated", async () => {
    const g = await openAt("r150");
    g.grid.refresh();
    await g.clock.run(150); // the window is here, the row is being asked for
    expect(g.asked()).toHaveLength(1);
    g.host.setOpenRow("r3");
    g.host.setOpenRow("r150");
    g.net.ms = 100;
    const base = g.connect(g.server);
    g.grid.setAdapter({
      ...base,
      getRows: async (query, ctx) =>
        query.filter
          ? err({ ...gridError("validation", "Bad"), status: 400 })
          : base.getRows(query, ctx),
    });
    await g.clock.run(1000);
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-74 a refresh that fails asks nothing; the retry that lands does", async () => {
    const g = await openAt("r150");
    g.net.result = "error";
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    g.net.result = "ok";
    g.grid.retry();
    await g.clock.run(1000);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toEqual([]);
  });
});

describe("the answer comes late", () => {
  /** Up to the moment where the row is being asked for. */
  const asking = async (options: Options = {}) => {
    const g = await openAt("r150", options);
    g.net.honours = false; // the adapter answers after an abort too
    g.net.late = true;
    g.grid.refresh();
    while (g.asked().length === 0) await g.clock.run(10);
    return g;
  };

  it("T-LV-75 another row was opened, or none: it changes nothing", async () => {
    for (const next of ["r3", undefined]) {
      const g = await asking();
      g.drop("r150");
      g.host.setOpenRow(next);
      await g.clock.run(2000);
      expect(g.host.getOpenRowData()?.id).toBe(next);
      expect(g.removed).toEqual([]);
      expect(g.asked()).toHaveLength(1);
    }
  });

  it("T-LV-75 the adapter was changed: it changes nothing, and the new one is not asked", async () => {
    const g = await asking();
    g.drop("r150");
    g.grid.setAdapter(g.connect(g.server));
    await g.clock.run(2000);
    expect(g.removed).toEqual([]);
    expect(g.asked()).toHaveLength(1);
  });

  it("T-LV-75 the grid was stopped: it changes nothing; the next start asks again", async () => {
    const g = await asking();
    g.drop("r150");
    g.grid.stop();
    await g.clock.run(2000);
    expect(g.removed).toEqual([]);
    expect(g.asked()).toHaveLength(1);
    g.grid.start();
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(2);
    expect(g.removed).toEqual([["r150"]]);
  });

  it("T-LV-75 the grid was destroyed: nothing happens, and no timer is left", async () => {
    const g = await asking();
    g.drop("r150");
    g.grid.destroy();
    await g.clock.run(2000);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-76 the query changed: the answer to the old one is dropped", async () => {
    const g = await asking();
    g.grid.setFilter(only("R1"));
    await g.clock.run(3000);
    expect(g.asked()).toHaveLength(2);
    expect(g.removed).toEqual([["r150"]]);
  });

  it("T-LV-76 the filter is taken back while the row is asked for with it: that answer closes nothing", async () => {
    const g = await openAt("r151");
    g.net.honours = false;
    g.grid.setFilter(only("R0"));
    while (g.asked().length === 0) await g.clock.run(10);
    g.grid.setFilter(undefined);
    await g.clock.run(3000);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-75 two rows asked for one after the other: each answer counts for its own row", async () => {
    const g = await openAt("r150");
    g.net.honours = false;
    g.net.late = true;
    g.write("r140", { v: 4 });
    g.host.setOpenRow("r140");
    g.grid.refresh();
    while (g.asked().length === 0) await g.clock.run(10);
    g.host.setOpenRow("r150");
    g.write("r150", { v: 5 });
    g.grid.refresh();
    while (g.asked().length < 2) await g.clock.run(10);
    g.drop("r140");
    await g.clock.run(2000);
    expect(g.host.getOpenRowData()).toMatchObject({ id: "r150", v: 5 });
    expect(g.removed).toEqual([]);
    expect(g.asked()).toHaveLength(2);
  });

  it("T-LV-76 a refresh while the row is asked for: one request at a time, and an answer counts", async () => {
    const g = await openAt("r150");
    g.write("r150", { v: 5 });
    for (let i = 0; i < 8; i += 1) {
      g.grid.refresh();
      await g.clock.run(150);
      expect(g.asked().filter((r) => r.open).length).toBeLessThanOrEqual(1);
    }
    expect(g.host.getOpenRowData()?.v).toBe(5);
    await g.clock.run(2000);
    expect(g.asked().length).toBeLessThanOrEqual(8);
    expect(g.asked().some((r) => r.aborted)).toBe(false);
  });

  it("T-LV-77 patches that came meanwhile are newer than the answer", async () => {
    const g = await openAt("r150");
    g.write("r150", { n: 1000 });
    g.grid.refresh();
    while (g.asked().length === 0) await g.clock.run(10);
    g.write("r150", { v: 8 });
    g.server.emit([{ kind: "cell-update", rowId: "r150", field: "v", value: 8, previousValue: 0 }]);
    await g.clock.run(1000);
    expect(g.host.getOpenRowData()).toMatchObject({ v: 8, n: 1000 });
  });

  it("T-LV-77 it was deleted meanwhile: one event; and it came back: none", async () => {
    const g = await asking();
    g.server.emit([g.drop("r150")]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r150"]]);

    const back = await openAt("r151", {});
    back.grid.setFilter(only("R1"));
    back.write("r151", { region: "R0" });
    while (back.asked().length === 0) await back.clock.run(10);
    const [row] = back.server.rows.filter((r) => r.id === "r151");
    back.write("r151", { region: "R1" });
    back.server.emit([
      {
        kind: "cell-update",
        rowId: "r151",
        field: "region",
        value: "R1",
        previousValue: row!.region,
      },
    ]);
    await back.clock.run(1000);
    expect(back.asked()).toHaveLength(2); // the first answer said nothing about the row as it is now
    expect(back.removed).toEqual([]);
  });

  it("T-LV-77 the user scrolled to it meanwhile: the block is newer than an answer that comes later", async () => {
    const g = await openAt("r150");
    g.grid.refresh();
    await g.clock.run(100);
    g.net.ms = 5_000; // what it says was read before the change below
    await untilAsked(g);
    g.net.ms = 100;
    g.write("r150", { v: 3 });
    await g.scroll(150);
    expect(g.host.getOpenRowData()?.v).toBe(3);
    await g.clock.run(10_000);
    expect(g.host.getOpenRowData()?.v).toBe(3);
    expect(g.removed).toEqual([]);
    expect(g.asked()).toHaveLength(1);
  });
});

describe("with the other parts", () => {
  it("T-LV-78 deferred: what waits for the row keeps the answer out until it is applied", async () => {
    const g = await openAt("r150", { live: deferredLive() });
    g.net.late = true; // the answer knows of the delete already
    g.grid.refresh();
    while (g.asked().length === 0) await g.clock.run(10);
    g.server.emit([g.drop("r150")]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    expect(g.host.getOpenRowData()?.id).toBe("r150");
    // Its block is of an older list, so this apply reads the rows again: a cause of its own.
    void g.grid.applyPending();
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r150"]]);
    expect(g.asked()).toHaveLength(2);
  });

  it("T-LV-78 deferred: changes applied in place ask nothing about a row that they do not name", async () => {
    const g = await openAt("r150", { live: deferredLive() });
    g.server.emit([
      { kind: "cell-update", rowId: "r2", field: "v", value: 1, previousValue: 0 },
      g.drop("r9"),
    ]);
    await g.clock.run(100);
    await g.grid.applyPending();
    await g.clock.run(2000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([["r9"]]);
  });

  it("T-LV-79 grouped: a row of a group that is closed is asked for, without the groups", async () => {
    const g = await openAt("r3", {}, { groupBy: ["region"], regions: 2 });
    g.write("r3", { v: 6 });
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.asked()[0]!.query.groupBy).toBeUndefined();
    expect(g.host.getOpenRowData()?.v).toBe(6);
    // A patch of a grouped view reads it again: that is no cause for a request of its own.
    g.server.emit([{ kind: "cell-update", rowId: "r3", field: "v", value: 7, previousValue: 6 }]);
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.host.getOpenRowData()?.v).toBe(7);
    g.server.emit([g.drop("r3")]);
    await g.clock.run(2000);
    expect(g.removed).toEqual([["r3"]]);
    expect(g.asked()).toHaveLength(1);
  });

  it("T-LV-79 a view that is applied is one query change", async () => {
    const g = await openAt("r3", { viewState: viewState(), selection: scopedSelection() });
    const view = g.grid.getViewState();
    g.grid.applyViewState({
      ...view,
      sort: [{ columnId: "n", direction: "desc" }],
      groupBy: [{ columnId: "region", direction: "asc" }],
    } as never);
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-79 a line of a row is no row of the query: nothing is asked, it is not gone", async () => {
    const g = await openAt(undefined, { childRows: childRows() }, { lines: true }, parents(5));
    g.server.opened.add("r1");
    g.grid.toggleChildren("r1");
    await g.clock.run(1000);
    const id = line("r1", 1);
    expect(g.grid.getRow(id)).toBeDefined();
    g.host.setOpenRow(id);
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(1000);
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-80 a query change that is undone asks only for a row that is not here", async () => {
    const g = await openAt("r3");
    g.grid.setFilter(only("R0"));
    await g.clock.run(2000);
    expect(g.removed).toEqual([["r3"]]);
    g.grid.setFilter(undefined);
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);

    // Opened under the filter, and not loaded in the view that comes back.
    g.grid.setFilter(only("R1"));
    await g.clock.run(2000);
    g.log.length = 0;
    await g.scroll(90);
    g.host.setOpenRow("r181");
    await g.scroll(0);
    g.grid.setFilter(undefined);
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toHaveLength(1);
  });

  it("T-LV-80 a filter that is undone before its answer asks nothing", async () => {
    const g = await openAt("r3");
    const quiet = g.connect(g.server);
    delete quiet.subscribe;
    g.grid.setAdapter(quiet);
    await g.clock.run(1000);
    g.log.length = 0;
    g.grid.setFilter(only("R0"));
    await g.clock.run(50);
    g.grid.setFilter(undefined);
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-80 what a stop left open is asked by the start, and not by the next scroll", async () => {
    const g = await openAt("r150");
    const quiet = g.connect(g.server);
    delete quiet.subscribe;
    g.grid.setAdapter(quiet);
    await g.clock.run(1000);
    g.log.length = 0;
    g.grid.refresh();
    while (g.asked().length === 0) await g.clock.run(10);
    g.grid.stop();
    g.grid.start();
    await g.clock.run(1000);
    expect(g.asked()).toHaveLength(2);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-80 stop and start, as StrictMode does, are no cause", async () => {
    const g = await openAt("r150");
    g.grid.stop();
    g.grid.start();
    await g.clock.run(2000);
    expect(g.asked()).toEqual([]);
    expect(g.removed).toEqual([]);
  });
});

describe("with every option at once", () => {
  const all = (): Options => ({
    totals: totals({ columns: ["v"] }),
    live: deferredLive(),
    selection: scopedSelection(),
    viewState: viewState(),
  });
  it("T-LV-82 refresh, a delete that is applied, a query change", async () => {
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
    expect(g.removed.flat()).toEqual(["r150"]);
  });
  it("T-LV-82 stop and start, another adapter, destroy", async () => {
    const g = await openAt("r150", all());
    g.drop("r150");
    g.grid.refresh();
    g.grid.stop();
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    g.grid.start();
    await g.clock.run(2000);
    expect(g.removed.flat()).toEqual(["r150"]);
    g.host.setOpenRow("r140");
    g.grid.refresh();
    g.grid.setAdapter(g.connect(g.server));
    await g.clock.run(2000);
    expect(g.removed.flat()).toEqual(["r150"]);
    g.drop("r140");
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.removed.flat()).toEqual(["r150", "r140"]);
    g.grid.refresh();
    g.grid.destroy();
    const { length } = g.log;
    await g.clock.run(2000);
    expect(g.log).toHaveLength(length);
  });
});

describe("a row that is opened while the rows are on their way", () => {
  it("T-LV-83 clicked on screen during refresh({ mode: reset }), and gone from the server", async () => {
    const g = await openAt(undefined);
    g.drop("r3");
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    expect(g.removed.flat()).toEqual(["r3"]);
  });
  it("T-LV-83 clicked on screen during a filter change that leaves it out", async () => {
    const g = await openAt(undefined);
    g.grid.setFilter(only("R0"));
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    expect(g.removed.flat()).toEqual(["r3"]);
  });
  it("T-LV-83 and after it: a refresh later still does not find it", async () => {
    const g = await openAt(undefined);
    g.grid.refresh({ mode: "reset" });
    await g.clock.run(20);
    g.host.setOpenRow("r3");
    g.drop("r3");
    g.net.late = true;
    await g.clock.run(3000);
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed.flat()).toEqual(["r3"]);
  });
  it("T-LV-83 clicked on screen while the rows are being grouped", async () => {
    const g = await openAt(undefined);
    g.grid.setGroupBy([{ field: "region" }]);
    await g.clock.run(20);
    expect(g.shown()).toContain("r3");
    g.host.setOpenRow("r3");
    await g.clock.run(3000);
    g.drop("r3");
    g.grid.refresh();
    await g.clock.run(3000);
    expect(g.removed.flat()).toEqual(["r3"]);
  });
  it("T-LV-83 the same row closed and opened again while it is asked for", async () => {
    const g = await openAt("r150");
    g.drop("r150");
    g.grid.refresh();
    await untilAsked(g);
    g.host.setOpenRow(undefined);
    g.host.setOpenRow("r150");
    await g.clock.run(3000);
    expect(g.removed.flat()).toEqual(["r150"]);
  });
});

describe("live changes of the open row", () => {
  it("T-LV-83 grouped: clicked on screen while a live patch has the rows read again, and gone", async () => {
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
    expect(g.removed.flat()).toEqual(["r4"]);
  });
  it("T-LV-84 a value takes the open row out of the filter: it stays on screen, so it is not gone; the next refresh tells", async () => {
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
      expect(g.removed.flat()).toEqual(["r4"]);
    }
  });
  it("T-LV-84 deferred: a delete waits, and a refresh or another filter comes before applyPending: told once", async () => {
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
      expect(g.removed.flat()).toEqual(["r3"]);
    }
  });
  it("T-LV-84 grouped: a value moves the open row to a closed group; it is not gone", async () => {
    for (const live of [undefined, deferredLive()]) {
      const g = await openAt("r3", { ...(live && { live }) }, { groupBy: ["region"], regions: 2 });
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
  it("T-LV-84 deferred: a value waits while the row is asked for, and is applied in place: the question is not lost", async () => {
    const g = await openAt("r150", { live: deferredLive() });
    g.grid.refresh();
    await untilAsked(g);
    g.server.emit([g.set("r150", "v", 5)]);
    await g.clock.run(1000);
    g.drop("r150"); // the server tells nobody
    void g.grid.applyPending();
    await g.clock.run(5000);
    expect(g.asked().length).toBeGreaterThan(1);
    expect(g.removed.flat()).toEqual(["r150"]);
  });
  it("T-LV-84 deferred: the row is deleted and comes back in what waits", async () => {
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

describe("the request itself", () => {
  it("T-LV-85 the request for the row fails; the retry of the user asks again", async () => {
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
    expect(g.removed.flat()).toEqual(["r150"]);
  });
  it("T-LV-85 a request for the row that never ends does not block the next refresh for ever", async () => {
    const g = await openAt("r150");
    g.grid.refresh();
    await g.clock.run(90);
    g.net.ms = 1e9;
    await untilAsked(g);
    g.net.ms = 100;
    g.drop("r150");
    g.grid.refresh();
    await g.clock.run(60_000);
    expect(g.removed.flat()).toEqual(["r150"]);
  });
  it("T-LV-85 two grids on one adapter: each asks for its own row", async () => {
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
    expect(other.removed.flat()).toEqual(["r160"]);
  });
});

describe("what the request says, and what is made of its answer", () => {
  it("T-LV-87 it has the search, the params and the computed columns of the view", async () => {
    const g = await openAt("r150", { querySurface: querySurface() });
    const plain = g.connect(g.server);
    g.grid.setAdapter({
      ...plain,
      capabilities: {
        ...plain.capabilities,
        search: { fields: "any" },
        computedColumns: true,
      },
    });
    await g.clock.run(1000);
    expect(
      g.grid.setComputedColumns([{ id: "twice", expression: "v * 2", dataType: "number" }] as never)
        .ok,
    ).toBe(true);
    g.grid.setParams({ period: "2026-12" });
    g.grid.setSearch("R0");
    await g.clock.run(2000);
    const { query } = g.asked().at(-1)!;
    expect(query.search).toMatchObject({ text: "R0" });
    expect(query.params).toEqual({ period: "2026-12" });
    expect(query.computedColumns).toMatchObject([{ id: "twice" }]);
    expect(query.sort).toBeUndefined();
    // Each of these can take the row out of the view.
    expect(g.removed).toEqual([]);
  });

  it("T-LV-87 an adapter that answers with other rows says nothing about this one", async () => {
    const g = await openAt("r150");
    const plain = g.connect(g.server);
    g.grid.setAdapter({
      ...plain,
      getRows: (query, ctx) => plain.getRows({ range: query.range }, ctx),
    });
    await g.clock.run(1000);
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.asked().length).toBeGreaterThan(0);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-87 grouped: the copy of the row in its group is the one of the answer too", async () => {
    const g = await openAt(undefined, {}, { groupBy: ["region"], regions: 2 });
    const [first, second] = g.shown();
    g.grid.toggleGroup(second!);
    await g.clock.run(1000);
    await g.scroll(50);
    g.host.setOpenRow("r91");
    await g.scroll(0);
    void first;
    g.write("r91", { v: 9 });
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.grid.getRow("r91")?.v).toBe(9);
    // A value that comes for it must not bring the older others back.
    g.server.emit([g.set("r91", "v", 10)]);
    await g.clock.run(20);
    expect(g.host.getOpenRowData()?.v).toBe(10);
  });

  it("T-LV-77 changes of the filtered value while it is asked for: asked once more, not for ever", async () => {
    const g = await openAt("r151");
    g.grid.setFilter(only("R1"));
    g.write("r151", { region: "R0" });
    await untilAsked(g);
    for (let i = 0; i < 30; i += 1) {
      g.server.emit([
        {
          kind: "cell-update",
          rowId: "r151",
          field: "region",
          value: `R${2 + (i % 2)}`,
          previousValue: "R0",
        },
      ]);
      await g.clock.run(40);
    }
    await g.clock.run(1000);
    expect(g.asked()).toHaveLength(2);
  });

  it("T-LV-80 a filter that is set and taken back in one task: the row is asked for without a scroll", async () => {
    const g = await openAt("r150");
    const quiet = g.connect(g.server);
    delete quiet.subscribe;
    g.grid.setAdapter(quiet);
    await g.clock.run(1000);
    g.log.length = 0;
    g.drop("r150");
    g.grid.refresh();
    await untilAsked(g);
    g.net.honours = false;
    g.grid.setFilter(only("R1"));
    g.grid.setFilter(undefined);
    await g.clock.run(1000);
    expect(g.log.filter(({ reason }) => reason?.kind === "query-changed")).toEqual([]);
    expect(g.asked()).toHaveLength(2); // the first one was dropped with the filter
    expect(g.removed).toEqual([["r150"]]);
  });
});

describe("invalidate and sorts as causes", () => {
  it("T-LV-88 an invalidate, of the app or of the adapter: one request, and the event", async () => {
    for (const invalidate of [
      (g: G) => void g.grid.invalidate("anything"),
      (g: G) => g.server.observers.forEach((observer) => observer.onInvalidate?.("anything")),
    ]) {
      const g = await openAt("r150");
      g.write("r150", { v: 3 });
      invalidate(g);
      await g.clock.run(2000);
      expect(g.asked()).toHaveLength(1);
      expect(g.host.getOpenRowData()?.v).toBe(3);
      g.drop("r150");
      invalidate(g);
      await g.clock.run(2000);
      expect(g.asked()).toHaveLength(2);
      expect(g.removed).toEqual([["r150"]]);
    }
  });

  it("T-LV-88 not when it brings the row, and not the one that a live patch of a grouped view makes", async () => {
    const g = await openAt("r3");
    g.grid.invalidate("anything");
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    const grouped = await openAt("r3", {}, { groupBy: ["region"], regions: 2 });
    grouped.server.emit([grouped.set("r8", "region", "R1"), grouped.drop("r6")]);
    await grouped.clock.run(2000);
    expect(grouped.log.some(({ reason }) => reason?.kind === "invalidate")).toBe(true);
    expect(grouped.asked()).toEqual([]);
  });

  it("T-LV-88 a sort does not take the question of a filter back, nor ask it twice", async () => {
    const g = await openAt("r151");
    g.grid.setFilter(only("R1"));
    await untilAsked(g);
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(3000);
    expect(g.asked().some(({ aborted }) => aborted)).toBe(false);
    expect(g.asked().length).toBeLessThanOrEqual(2); // one for each cause
    expect(g.removed).toEqual([]);
  });
});

describe("what a landing and a patch say of the open row", () => {
  it("T-LV-89 deleted, and inserted later: the next refresh asks for it, and tells again", async () => {
    const g = await openAt("r150");
    const gone = g.drop("r150") as Extract<LivePatch<Item>, { kind: "row-delete" }>;
    g.server.emit([gone]);
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r150"]]);
    g.server.rows.splice(150, 0, gone.row!);
    g.server.emit([{ kind: "row-insert", rowId: "r150", row: gone.row!, index: 150 }]);
    await g.clock.run(1000);
    g.drop("r150"); // and nobody tells
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r150"], ["r150"]]);
  });

  it("T-LV-89 what one refresh brought says nothing about the next one", async () => {
    const g = await openAt("r3");
    g.grid.refresh();
    await g.clock.run(1000);
    await g.scroll(150);
    g.log.length = 0;
    g.drop("r3");
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.asked()).toHaveLength(1);
    expect(g.removed).toEqual([["r3"]]);
  });

  it("T-LV-89 a created row that is kept on top: open, it is asked for once it is on top no more", async () => {
    const g = await openAt(undefined, { keepOnTop: keepOnTop() });
    await g.scroll(0);
    const row = { ...g.server.rows[0]!, id: "made", pos: 500, v: 1 };
    g.server.rows = [...g.server.rows, row];
    expect(g.grid.keepOnTop!([row]).ok).toBe(true);
    g.host.setOpenRow("made");
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    g.write("made", { v: 2 });
    g.grid.refresh();
    await g.clock.run(2000);
    expect(g.asked()).toHaveLength(1);
    expect(g.host.getOpenRowData()?.v).toBe(2);
    expect(g.removed).toEqual([]);
  });

  it("T-LV-89 the id of a pinned row: not asked for, until the list has a row of that id", async () => {
    const g = await openAt(undefined, {
      pinnedTop: [{ ...({} as Item), id: "r5", v: 1 }],
    });
    await g.scroll(100);
    g.host.setOpenRow("r5");
    g.log.length = 0;
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.asked()).toEqual([]);
    g.grid.refresh();
    await g.scroll(0); // the row itself lands
    await g.scroll(100);
    g.drop("r5");
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r5"]]);
  });
});
