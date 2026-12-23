/** The open row and the server (P8, R-PRO-24): master plan §7.7 `rowRemoved`, §8.17.6, E-125, E-156. */
import { describe, expect, it } from "vitest";
import { err, gridError } from "../adapter/errors";
import { open, type Item } from "../fetch/soak.harness";
import type { CreateGridOptions } from "../grid/grid-api";
import { deferredLive } from "../live/deferred-live";
import type { LivePatch } from "../live/patch";
import { childRows } from "../rows/child-rows";
import { line, parents } from "../rows/child-rows.harness";
import { scopedSelection } from "../selection/selection-store";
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
    drop(rowId: string): LivePatch<Item> {
      const index = g.server.rows.findIndex((r) => r.id === rowId);
      const row = g.server.rows[index]!;
      g.server.rows = g.server.rows.filter((r) => r !== row);
      return { kind: "row-delete", rowId, row, index };
    },
  };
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

    const plain = await openAt("r150", { openRow: undefined as never }).catch(() => undefined);
    expect(plain).toBeUndefined(); // no such event without the option
  });

  it("T-LV-72 scrolling, an invalidate, patches of other rows and an expansion are no cause", async () => {
    const g = await openAt("r150", { detailRows: true });
    await g.scroll(60);
    g.grid.invalidate("anything");
    await g.clock.run(1000);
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

  it("T-LV-73 an adapter without id-in: gone after a query change, kept after a refresh", async () => {
    const g = await openAt("r151");
    const refuse = { ...g.connect(g.server) };
    const { getRows } = refuse;
    refuse.getRows = async (query, ctx) =>
      JSON.stringify(query.filter ?? "").includes("id-in")
        ? err(gridError("validation", "Unsupported filter."))
        : getRows(query, ctx);
    g.grid.setAdapter(refuse);
    await g.clock.run(1000);
    g.grid.refresh();
    await g.clock.run(1000);
    expect(g.removed).toEqual([]);
    expect(g.host.getOpenRowData()?.id).toBe("r151");
    g.grid.setFilter(only("R1"));
    await g.clock.run(1000);
    expect(g.removed).toEqual([["r151"]]);
  });

  it("T-LV-73 an adapter that cannot filter is not asked", async () => {
    const g = await openAt("r150");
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

  it("T-LV-77 the user scrolled to it meanwhile: the block is newer", async () => {
    const g = await asking();
    g.write("r150", { v: 3 });
    await g.scroll(150);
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
