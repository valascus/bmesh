/** Fetch rules that hold for flat and grouped views alike (D-P3-10 to D-P3-13; P4 review, 2026-12-22). */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import { createFetchHarness, type FetchHarness } from "./fetch-determinism.harness";
import {
  type Row,
  ROW_PX,
  makeRows,
  memory,
  regionId,
  overNetwork,
  stateOf,
  mount,
  answer,
  goTo,
  kinds,
  ids,
  show,
  swappable,
  R,
} from "./group-fetch.harness";
import type { LivePatch } from "../live/patch";
import { scopedSelection } from "../selection/selection-store";
import { open, ROW, type Config, type Item } from "./soak.harness";
import { internalOf } from "../grid/internal-grid-api";

describe("rules shared by flat and grouped views (P4 review)", () => {
  it("T-BC-15 invalidations faster than the server still load the view, grouped", async () => {
    let observer: { onInvalidate?: (r?: string) => void } | undefined;
    const inner = memory(makeRows(3, 2));
    const net = overNetwork(inner, () => h.scheduler, {});
    const h: FetchHarness<Row> = createFetchHarness<Row>({
      adapter: {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: net.getRows,
        getGroupChildren: net.getGroupChildren!,
        subscribe: (o) => {
          observer = o;
          return () => {};
        },
      },
      getRowId: (r) => r.id,
      initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
      initialState: stateOf(),
    });
    await h.settle();
    for (let i = 0; i < 100; i += 1) {
      await h.advance(50);
      observer!.onInvalidate?.("changed");
    }
    expect(show(h)).toBe([0, 1, 2].map(regionId).join(","));
    h.destroy();
  });

  it("T-BC-15 invalidations faster than the server still load the view, flat", async () => {
    let observer: { onInvalidate?: (r?: string) => void } | undefined;
    const inner = memory(makeRows(3, 2));
    const net = overNetwork(inner, () => h.scheduler, {});
    const h: FetchHarness<Row> = createFetchHarness<Row>({
      adapter: {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: net.getRows,
        subscribe: (o) => {
          observer = o;
          return () => {};
        },
      },
      getRowId: (r) => r.id,
      initialState: stateOf({ groupBy: [] }),
    });
    await h.settle();
    for (let i = 0; i < 100; i += 1) {
      await h.advance(50);
      observer!.onInvalidate?.("changed");
    }
    expect(ids(h)).toHaveLength(6);
    h.destroy();
  });

  it.each([true, false])(
    "T-BC-15 refresh() faster than the server still updates the view (D-P3-12), grouped: %s",
    async (grouped) => {
      const s = swappable([R("a", 0, 1)]);
      const h = await mount(s.adapter, {
        network: {},
        initialState: stateOf({
          groupBy: grouped ? [{ field: "region" }] : [],
          expandedGroups: [regionId(0)],
        }),
      });
      await answer(h);
      expect(h.grid.getRow("a")).toMatchObject({ n: 1 });
      s.set([R("a", 0, 2)]);
      for (let i = 0; i < 40; i += 1) {
        h.grid.refresh();
        await h.advance(50);
      }
      expect(h.grid.getRow("a")).toMatchObject({ n: 2 });
      h.destroy();
    },
  );

  it.each([true, false])(
    "T-BC-15 cell patches faster than the server still load the view, grouped: %s",
    async (grouped) => {
      let push: ((p: unknown) => void) | undefined;
      const inner = memory(makeRows(3, 2));
      const net = overNetwork(inner, () => h.scheduler, {});
      const h: FetchHarness<Row> = createFetchHarness<Row>({
        adapter: {
          ...net,
          capabilities: inner.capabilities,
          subscribe: (o) => {
            push = (p) => o.onPatches?.([p as never]);
            return () => {};
          },
        },
        getRowId: (r) => r.id,
        initialState: stateOf({ groupBy: grouped ? [{ field: "region" }] : [] }),
      });
      await h.settle();
      for (let i = 0; i < 100; i += 1) {
        await h.advance(50);
        push!({ kind: "cell-update", rowId: "0-0", field: "n", value: i + 1, previousValue: i });
      }
      expect(h.grid.getSnapshot().queryState.kind).toBe("success");
      expect(ids(h).length).toBeGreaterThan(0);
      h.destroy();
    },
  );

  it.each([true, false])(
    "T-BC-16 a row inserted on the server between two pages is not shown twice, grouped: %s",
    async (grouped) => {
      const rows = makeRows(1, 400);
      const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
      const h = await mount(s.adapter, {
        network: {},
        prefetchRows: 0,
        initialState: stateOf({
          groupBy: grouped ? [{ field: "region" }] : [],
          expandedGroups: [regionId(0)],
        }),
      });
      await answer(h, 8);
      s.set([R("new", 0), ...rows]);
      await goTo(h, 35);
      await answer(h, 10);
      const list = ids(h);
      expect(list.filter((id, i) => list.indexOf(id) !== i)).toEqual([]);
      h.destroy();
    },
  );

  it.each([true, false])(
    "T-BC-17 an approximate count that is too high ends at the last row (D-P3-13), grouped: %s",
    async (grouped) => {
      const inner = memory(makeRows(1, 30), { capabilities: { totalCount: "approximate" } });
      const over = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
        r.ok && r.value.kind === "flat" ? { ok: true, value: { ...r.value, totalCount: 40 } } : r;
      const h = await mount(
        {
          capabilities: inner.capabilities,
          columns: inner.columns,
          getRows: async (q) => over(await inner.getRows(q)),
          getGroupChildren: async (q) => over(await inner.getGroupChildren(q)),
        },
        {
          initialState: stateOf({
            groupBy: grouped ? [{ field: "region" }] : [],
            expandedGroups: [regionId(0)],
          }),
        },
      );
      await answer(h, 8);
      await goTo(h, 25);
      await answer(h, 8);
      expect(kinds(h)).not.toContain("placeholder");
      h.destroy();
    },
  );

  it("T-BC-18 a server that caps its page leaves no slot loading for ever, grouped", async () => {
    const inner = memory(makeRows(1, 300));
    const cap = (q: Query<Row>): Query<Row> =>
      q.range.kind === "offset"
        ? { ...q, range: { ...q.range, limit: Math.min(30, q.range.limit) } }
        : q;
    const h = await mount({
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: (q, c) => inner.getRows(cap(q), c),
      getGroupChildren: (r) =>
        inner.getGroupChildren({ ...r, range: cap({ range: r.range }).range as never }),
    });
    h.grid.toggleGroup(regionId(0));
    await goTo(h, 25);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("T-BC-18 a server that caps its page leaves no slot loading for ever, flat", async () => {
    const inner = memory(makeRows(1, 300));
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: (q) =>
          inner.getRows({ ...q, range: { ...q.range, limit: Math.min(30, q.range.limit) } }),
      },
      { initialState: stateOf({ groupBy: [] }) },
    );
    await goTo(h, 25);
    await answer(h, 10);
    expect(kinds(h)).not.toContain("placeholder");
    expect(ids(h)).toContain("0-35");
    h.destroy();
  });

  it("T-BC-19 an invalidate keeps the pinned rows on screen, grouped", async () => {
    let observer: { onInvalidate?: (r?: string) => void } | undefined;
    const inner = memory(makeRows(3, 2), { pinnedBottom: [R("total", 9)] });
    const net = overNetwork(inner, () => h.scheduler, {});
    const h: FetchHarness<Row> = createFetchHarness<Row>({
      adapter: {
        ...net,
        capabilities: inner.capabilities,
        subscribe: (o) => {
          observer = o;
          return () => {};
        },
      },
      getRowId: (r) => r.id,
      initialState: stateOf(),
    });
    await answer(h);
    const seen = new Set<number>();
    h.grid.subscribe(() => seen.add(h.grid.getSnapshot().pinnedBottom.length));
    observer!.onInvalidate?.("changed");
    await answer(h);
    expect([...seen]).toEqual([1]);
    h.destroy();
  });

  it("T-BC-19 an invalidate keeps the pinned rows on screen, flat", async () => {
    let observer: { onInvalidate?: (r?: string) => void } | undefined;
    const inner = memory(makeRows(3, 2), { pinnedBottom: [R("total", 9)] });
    const net = overNetwork(inner, () => h.scheduler, {});
    const h: FetchHarness<Row> = createFetchHarness<Row>({
      adapter: {
        ...net,
        capabilities: inner.capabilities,
        subscribe: (o) => {
          observer = o;
          return () => {};
        },
      },
      getRowId: (r) => r.id,
      initialState: stateOf({ groupBy: [] }),
    });
    await answer(h);
    const seen = new Set<number>();
    h.grid.subscribe(() => seen.add(h.grid.getSnapshot().pinnedBottom.length));
    observer!.onInvalidate?.("changed");
    await answer(h);
    expect([...seen]).toEqual([1]);
    h.destroy();
  });

  /** Rows of one region (or none), changed by `alter` on their way out. */
  const altered = (
    rows: readonly Row[],
    alter: (r: GetRowsResult<Row>, offset: number) => GetRowsResult<Row>,
    options: Parameters<typeof memory>[1] = {},
  ): Adapter<Row> => {
    const inner = memory(rows, options);
    const offsetOf = (range: Query<Row>["range"]): number =>
      range.kind === "offset" ? range.offset : 0;
    return {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: async (q) => alter(await inner.getRows(q), offsetOf(q.range)),
      getGroupChildren: async (q) => alter(await inner.getGroupChildren(q), offsetOf(q.range)),
    };
  };
  const view = (grouped: boolean) => ({
    initialState: stateOf({
      groupBy: grouped ? [{ field: "region" }] : [],
      expandedGroups: [regionId(0)],
    }),
  });
  const unique = (h: FetchHarness<Row>): boolean => new Set(ids(h)).size === ids(h).length;

  it.each([true, false])(
    "T-BC-16 a server that repeats a row on two pages for ever causes no loop, grouped: %s",
    async (grouped) => {
      // Every page starts with the same row.
      const repeat = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
        r.ok && r.value.kind === "flat"
          ? { ok: true, value: { ...r.value, rows: [R("same", 0), ...r.value.rows.slice(1)] } }
          : r;
      const adapter = altered(makeRows(1, 400), repeat, { capabilities: { maxPageSize: 50 } });
      const h = await mount(adapter, { network: {}, prefetchRows: 0, ...view(grouped) });
      await answer(h, 8);
      h.adapter.resetCalls();
      await goTo(h, 40);
      await answer(h, 20);
      expect(h.adapter.calls.length).toBeLessThanOrEqual(4);
      expect(unique(h)).toBe(true);
      h.adapter.resetCalls();
      await answer(h, 20);
      expect(h.adapter.calls).toEqual([]);
      h.destroy();
    },
  );

  it.each([true, false])(
    "T-BC-18 a page that stays short is an error to retry, not a loop, grouped: %s",
    async (grouped) => {
      const cap = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
        r.ok && r.value.kind === "flat"
          ? { ok: true, value: { ...r.value, rows: r.value.rows.slice(0, 10) } }
          : r;
      const h = await mount(altered(makeRows(1, 300), cap), view(grouped));
      await answer(h, 10);
      const { queryState } = h.grid.getSnapshot();
      expect(JSON.stringify(queryState)).toContain("maxPageSize");
      h.adapter.resetCalls();
      await answer(h, 10);
      expect(h.adapter.calls).toEqual([]);
      h.destroy();
    },
  );

  it.each([true, false])(
    "T-BC-18 an exact count that is too high ends at the last row the server has, grouped: %s",
    async (grouped) => {
      const over = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
        r.ok && r.value.kind === "flat" ? { ok: true, value: { ...r.value, totalCount: 45 } } : r;
      const h = await mount(altered(makeRows(1, 30), over), view(grouped));
      await answer(h, 10);
      await goTo(h, 25);
      expect(kinds(h)).not.toContain("placeholder");
      expect(ids(h)).toContain("0-29");
      h.adapter.resetCalls();
      await answer(h, 10);
      expect(h.adapter.calls).toEqual([]);
      h.destroy();
    },
  );

  it("T-BC-18 cursor pages of a capping server are completed too", async () => {
    const inner = memory(makeRows(1, 300), { pagination: "cursor" });
    const cap = (q: Query<Row>): Query<Row> => ({
      ...q,
      range: { ...q.range, limit: Math.min(30, q.range.limit) },
    });
    for (const grouped of [true, false]) {
      const h = await mount(
        {
          capabilities: inner.capabilities,
          columns: inner.columns,
          getRows: (q) => inner.getRows(cap(q)),
        },
        view(grouped),
      );
      await answer(h, 10);
      await goTo(h, 70);
      await answer(h, 20);
      expect(kinds(h), `grouped ${grouped}`).not.toContain("placeholder");
      expect(ids(h), `grouped ${grouped}`).toContain("0-80");
      h.destroy();
    }
  });

  it.each([true, false])(
    "T-BC-15 a refresh that waits for another one is not lost by a stop or a scroll, grouped: %s",
    async (grouped) => {
      const rows = makeRows(1, 2_000);
      const renamed = (n: number): Row[] => rows.map((r) => ({ ...r, n }));
      const s = swappable(renamed(1));
      const h = await mount(s.adapter, { network: {}, ...view(grouped) });
      await answer(h, 8);
      s.set(renamed(2));
      h.grid.refresh();
      await h.advance(20);
      h.grid.refresh(); // waits for the first one
      s.set(renamed(3));
      h.grid.stop();
      await h.advance(20);
      h.grid.start();
      await answer(h, 8);
      expect(h.grid.getRow("0-3")).toMatchObject({ n: 3 });
      h.grid.refresh();
      await h.advance(20);
      h.grid.refresh();
      s.set(renamed(4));
      await goTo(h, 1_500); // the first one is dropped: its blocks left the window
      await answer(h, 8);
      await goTo(h, 0);
      await answer(h, 8);
      expect(h.grid.getRow("0-3")).toMatchObject({ n: 4 });
      h.destroy();
    },
  );
});

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("rules shared by flat and grouped views, second review", () => {
  it("T-BC-33 a block that failed outside the visible rows offers its retry once it is visible", async () => {
    const g = await open(many(300), { maxPage: 10 });
    const blockError = (): unknown => {
      const { queryState } = g.grid.getSnapshot();
      return "blockError" in queryState ? queryState.blockError : undefined;
    };
    g.server.rows = g.server.rows.map((r) => ({ ...r, v: 1 }));
    g.grid.refresh();
    await g.clock.run(20);
    // The visible rows are read; the overscan below them, sent later, is not.
    await g.clock.run(100);
    g.net.result = "error";
    g.grid.setViewport({ scrollTop: 12 * 32 });
    await g.clock.run(1000);
    g.net.result = "ok";
    expect(blockError()).toBeUndefined();
    for (let at = 14; at <= 60 && blockError() === undefined; at += 2) await g.scroll(at);
    expect(blockError()).toBeDefined();
    g.grid.retry();
    await g.clock.run(1000);
    expect(blockError()).toBeUndefined();
    expect(g.problems()).toEqual([]);
  });

  for (const groupBy of [[], ["region"]]) {
    const view = groupBy.length === 0 ? "flat" : "grouped";
    it(`T-BC-20 ${view}: a row that moves between two answers leaves no hole, every time`, async () => {
      // One block per request (maxPageSize = pageSize). Nobody scrolls: a wall display.
      const g = await open(many(200), { groupBy, maxPage: 10 });
      if (groupBy.length > 0) g.grid.toggleGroup(g.shown()[0]!);
      await g.clock.run(1000);
      expect(g.problems()).toEqual([]);
      for (let round = 0; round < 3; round += 1) {
        // The answers are read one after the other, and a row is inserted between the first two.
        g.net.late = true;
        let nth = 0;
        Object.defineProperty(g.net, "ms", { get: () => 50 + 20 * (nth += 1), configurable: true });
        const reads = g.log.length;
        g.grid.invalidate("server push");
        while (!g.log.slice(reads).some((r) => r.range.kind === "offset" && !r.open)) {
          await g.clock.run(5);
        }
        g.server.rows.unshift({ ...g.server.rows[0]!, id: `new${round}`, pos: -1 - round });
        await g.clock.run(3000);
        const holes = g.grid.getSnapshot().rows.filter((r) => r.kind === "placeholder");
        expect(
          holes.map((r) => r.rowId),
          `round ${round}`,
        ).toEqual([]);
        expect(new Set(g.shown()).size).toBe(g.shown().length);
      }
    });
  }

  for (const groupBy of [[], ["region"]]) {
    const view = groupBy.length === 0 ? "flat" : "grouped";
    const deep = async () => {
      const g = await open(
        many(400),
        { groupBy, pagination: "cursor", native: false, maxPage: 50 },
        { maxRowsPerRequest: 50 },
      );
      if (groupBy.length > 0) g.grid.toggleGroup(g.shown()[0]!);
      await g.clock.run(500);
      for (let at = 40; at <= 320; at += 40) await g.scroll(at);
      expect(g.problems()).toEqual([]);
      g.log.length = 0;
      return g;
    };

    it(`T-BC-30 ${view}: a refresh deep in a cursor view reads each page up to the window once`, async () => {
      const g = await deep();
      g.server.rows = g.server.rows.map((r) => ({ ...r, v: 1 }));
      g.grid.refresh();
      await g.clock.run(3000);
      expect(g.problems()).toEqual([]);
      // 360 rows of 50 per page, and the group list.
      expect(g.log.length).toBeLessThanOrEqual(9);
      await g.clock.run(5000);
      expect(g.log.length).toBeLessThanOrEqual(9);
    });

    it(`T-BC-30 ${view}: refreshes faster than that walk do not keep it from the window`, async () => {
      const g = await deep();
      g.server.rows = g.server.rows.map((r) => ({ ...r, v: 1 }));
      for (let i = 0; i < 40; i += 1) {
        g.grid.refresh();
        await g.clock.run(60);
      }
      const row = g.shown().find((id) => id.startsWith("r"))!;
      expect(g.grid.getCellValue(row, "v")).toBe(1);
    });

    it(`T-BC-31 ${view}: a page that fails on the way to the window offers a retry`, async () => {
      const g = await deep();
      g.net.result = "error";
      g.grid.refresh();
      await g.clock.run(1000);
      g.net.result = "ok";
      const { queryState } = g.grid.getSnapshot();
      expect("blockError" in queryState ? queryState.blockError : undefined).toBeDefined();
      const sent = g.log.length;
      await g.clock.run(3000);
      expect(g.log.length).toBe(sent); // never by itself (D-P3-4)
      g.grid.retry();
      await g.clock.run(3000);
      expect(g.problems()).toEqual([]);
    });
  }
});

describe("patches that an earlier answer already contained (D-P3-30)", () => {
  const views: Record<string, Partial<Config>> = {
    "flat, approximate count": { count: "approximate" },
    "flat, no count": { count: "none" },
    "flat, exact count": {},
    "flat, cursor": { pagination: "cursor" },
    "grouped, approximate count": { groupBy: ["region"], count: "approximate" },
    "grouped, no count": { groupBy: ["region"], count: "none" },
    "grouped, cursor": { groupBy: ["region"], pagination: "cursor", native: false },
  };
  type Change = (rows: Item[], nth: number) => LivePatch<Item>;
  const changes: Record<string, Change> = {
    insert(rows, nth) {
      const row = { ...rows[2]!, id: `new${nth}`, pos: rows[2]!.pos - 0.1 };
      rows.splice(2, 0, row);
      return { kind: "row-insert", rowId: row.id, row, index: 2 };
    },
    delete(rows) {
      const [row] = rows.splice(2, 1);
      return { kind: "row-delete", rowId: row!.id, row: row!, index: 2 };
    },
    move(rows) {
      // Inside one block that is still loading.
      const [row] = rows.splice(42, 1);
      rows.splice(46, 0, row!);
      rows.forEach((r, i) => (r.pos = i));
      return { kind: "row-move", rowId: row!.id, fromIndex: 42, toIndex: 46 };
    },
  };

  /** The end is on its way, block 40 is slow, and the patches come before it. */
  const late = async (view: Partial<Config>, change: Change) => {
    const g = await open(many(64), { maxPage: 10, ...view });
    if (g.config.groupBy.length > 0) g.grid.toggleGroup(g.shown()[0]!);
    await g.clock.run(1000);
    if (g.config.pagination === "cursor") for (const at of [15, 25, 35]) await g.scroll(at);
    const slow = (): boolean => {
      const range = g.log.at(-1)?.range;
      return range?.kind === "offset" && range.offset === 40;
    };
    Object.defineProperty(g.net, "ms", { get: () => (slow() ? 200 : 20), configurable: true });
    const patches = [0, 1].map((nth) => change(g.server.rows, nth));
    g.grid.setViewport({ scrollTop: 52 * ROW });
    await g.clock.run(100);
    g.log.length = 0;
    for (const patch of patches) {
      g.server.emit([patch]);
      await g.clock.run(50);
    }
    await g.clock.run(3000);
    return g;
  };

  for (const [name, view] of Object.entries(views)) {
    for (const [kind, change] of Object.entries(changes)) {
      it(`T-BC-34 ${name}: no blank row after a late ${kind}, and no request at rest`, async () => {
        const g = await late(view, change);
        const sent = g.log.length;
        await g.clock.run(5000);
        expect(g.log.length).toBe(sent);
        await g.scroll(internalOf(g.grid)._displayRows().size());
        expect(g.problems()).toEqual([]);
        expect(g.shown().at(-1)).toBe(g.server.rows.at(-1)!.id);
        g.grid.destroy();
      });
    }
  }

  it("T-BC-34 the look past an outdated group count survives a page elsewhere in the group", async () => {
    const g = await open(many(90), { groupBy: ["region"], count: "none", maxPage: 10 });
    g.grid.toggleGroup(g.shown()[0]!);
    await g.scroll(58);
    g.server.rows.push({ ...g.server.rows[0]!, id: "last", pos: 90 });
    g.grid.refresh(); // the last full page is read, the group row above the window is not
    await g.clock.run(1000);
    await g.scroll(25);
    await g.scroll(internalOf(g.grid)._displayRows().size() - 12);
    await g.scroll(internalOf(g.grid)._displayRows().size() - 12);
    expect(g.shown().at(-1)).toBe("last");
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-BC-34 the end is read again once per burst, and only when it is on display", async () => {
    const g = await open(many(64), { maxPage: 10, count: "approximate" });
    await g.scroll(52);
    const ends = (): number =>
      g.log.filter((r) => r.range.kind === "offset" && r.range.offset >= 60).length;
    for (const top of [52, 0]) {
      await g.scroll(top);
      for (let burst = 0; burst < 5; burst += 1) {
        const patches = Array.from({ length: 20 }, (_, i) =>
          changes.insert!(g.server.rows, burst * 20 + i),
        );
        patches.push(...patches.map(() => changes.delete!(g.server.rows, 0)));
        g.log.length = 0;
        g.server.emit(patches);
        await g.clock.run(3000);
        expect(ends(), `top ${top}`).toBe(top === 0 ? 0 : 1);
        expect(g.problems()).toEqual([]);
      }
    }
    g.grid.destroy();
  });

  /** The user is at the end, and the page that starts at row 60 takes longer than the others. */
  const slowEnd = async (view: Partial<Config>, rows: number) => {
    const g = await open(many(rows), { maxPage: 10, ...view });
    const slow = (): boolean => {
      const range = g.log.at(-1)?.range;
      return range?.kind === "offset" && range.offset === 60;
    };
    Object.defineProperty(g.net, "ms", { get: () => (slow() ? 200 : 20), configurable: true });
    const deleteAt = (index: number): LivePatch<Item> => {
      const [row] = g.server.rows.splice(index, 1);
      return { kind: "row-delete", rowId: row!.id, row: row!, index };
    };
    return { g, deleteAt, toEnd: () => g.grid.setViewport({ scrollTop: 50 * ROW }) };
  };
  /** Nothing is missing, `asked` requests started at row 60, and none follow. */
  const expectWhole = async (g: Awaited<ReturnType<typeof open>>, asked: number) => {
    await g.clock.run(3000);
    expect(g.problems()).toEqual([]);
    expect(internalOf(g.grid)._displayRows().size()).toBe(61);
    expect(g.shown().at(-1)).toBe(g.server.rows.at(-1)!.id);
    const ends = g.log.filter((r) => r.range.kind === "offset" && r.range.offset === 60);
    expect(ends).toHaveLength(asked);
    const sent = g.log.length;
    await g.clock.run(5000);
    expect(g.log).toHaveLength(sent);
    g.grid.destroy();
  };

  it("T-BC-36 a late delete does not hide the last row of an exact count", async () => {
    const { g, deleteAt, toEnd } = await slowEnd({}, 62);
    const patch = deleteAt(60);
    toEnd();
    await g.clock.run(100); // the other pages told 61 rows, without the deleted one
    g.server.emit([patch]); // it leaves 60, the edge of a block, and drops the request for row 60
    await expectWhole(g, 2);
  });

  it("T-BC-37 an empty page that was read before an insert does not end the list", async () => {
    const { g, deleteAt, toEnd } = await slowEnd({ count: "approximate" }, 61);
    toEnd();
    await g.clock.run(60);
    g.server.emit([deleteAt(60)]); // the page is asked again, and is empty now
    await g.clock.run(60);
    g.server.emit([changes.insert!(g.server.rows, 0)]); // before that answer lands
    await expectWhole(g, 3);
  });
});

describe("an estimate that is too low (D-P3-34)", () => {
  type Grid = Awaited<ReturnType<typeof open>>;
  const size = (g: Grid): number => internalOf(g.grid)._displayRows().size();
  const low = { count: "approximate", estimate: 0.7, maxPage: 10 } as const;
  /**
   * To the end of the content, again and again, as with a scrollbar. The content only grows, the rows
   * on screen stay where they are, the number is never less than what is loaded, and no step asks for
   * anything once it is at rest.
   */
  const walk = async (g: Grid): Promise<number> => {
    for (let step = 1; step <= 20; step += 1) {
      const before = size(g);
      g.grid.setViewport({ scrollTop: Math.max(0, before - 12) * ROW });
      const { top } = g.grid.getScroll();
      await g.clock.run(1000);
      // `problems` compares the rows there. A last slot that was nothing takes its place with it.
      const gone = Math.max(0, before - size(g)) * ROW;
      expect([top, top - gone]).toContain(g.grid.getScroll().top);
      expect(g.problems()).toEqual([]);
      expect(size(g)).toBeGreaterThanOrEqual(before - 1); // the slot that was looked at
      expect(g.grid.getSnapshot().totalCount).toBeGreaterThanOrEqual(
        g.grid.getLoadedRowIds().length,
      );
      const sent = g.log.length;
      await g.clock.run(3000);
      expect(g.log).toHaveLength(sent);
      if (size(g) <= before) return step;
    }
    throw new Error("the end was not found");
  };

  for (const rows of [97, 100]) {
    it(`T-BC-38 flat: the end is where the rows end, ${rows} rows`, async () => {
      const g = await open(many(rows), low);
      expect(size(g)).toBe(Math.ceil(rows * 0.7));
      await walk(g);
      expect(g.shown().at(-1)).toBe(`r${rows - 1}`);
      expect(size(g)).toBe(rows);
      // A refresh there: the estimate is as low as before, and the rows stay on screen.
      const shown = g.shown();
      g.grid.refresh({ mode: "revalidate" });
      for (let i = 0; i < 20; i += 1) {
        await g.clock.run(16);
        expect(g.shown().slice(0, 12)).toEqual(shown.slice(0, 12));
      }
      await g.clock.run(1000);
      expect(size(g)).toBe(rows);
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }

  it("T-BC-39 a list whose estimate is right costs no request more, but one at its end", async () => {
    const asked = async (view: Partial<Config>, tops: readonly number[]): Promise<number[]> => {
      const g = await open(many(200), { maxPage: 50, ...view });
      const out: number[] = [];
      for (const top of tops) {
        await g.scroll(top);
        out.push(g.log.length);
      }
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
      return out;
    };
    const right = { count: "approximate", estimate: 1 } as const;
    const away = Array.from({ length: 27 }, (_, i) => i * 6); // with the overscan up to row 188
    expect(await asked(right, away)).toEqual(await asked({}, away));
    const [exact] = await asked({}, [188]);
    const [estimated] = await asked(right, [188]);
    expect(estimated! - exact!).toBeLessThanOrEqual(1);
  });

  it("T-BC-40 a list of groups, and the rows of a group", async () => {
    for (const native of [true, false]) {
      const view = { ...low, groupBy: ["region"], native };
      const region = (i: number) => `R${String(i).padStart(3, "0")}`;
      const lists = await open(
        many(60, (i) => ({ region: region(i) })),
        view,
      );
      await walk(lists);
      expect(size(lists)).toBe(60);
      lists.grid.destroy();

      const g = await open(
        many(105, (i) => ({ region: region(i < 100 ? 0 : i) })),
        view,
      );
      g.grid.toggleGroup(g.shown()[0]!);
      await g.clock.run(1000);
      await walk(g);
      expect(size(g)).toBe(106);
      g.grid.destroy();
    }
  });

  it("T-BC-40 a group whose own row carries the estimate, and its rows come without a count", async () => {
    const inner = memory(makeRows(1, 200), { capabilities: { totalCount: "approximate" } });
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (q) => {
          const r = await inner.getRows(q);
          if (!r.ok || r.value.kind !== "grouped") return r;
          const groups = r.value.groups.map((group) => ({ ...group, rowCount: 90 }));
          return { ok: true, value: { ...r.value, groups } };
        },
        getGroupChildren: async (q) => {
          const r = await inner.getGroupChildren(q);
          if (!r.ok) return r;
          const { totalCount: _, ...value } = r.value;
          return { ok: true, value };
        },
      },
      { initialState: stateOf({ expandedGroups: [regionId(0)] }) },
    );
    for (let i = 0; i < 8; i += 1) await goTo(h, internalOf(h.grid)._displayRows().size() - 20);
    expect(internalOf(h.grid)._displayRows().size()).toBe(201);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("T-BC-41 the numbers never say less than what is loaded", async () => {
    for (const view of [{}, { groupBy: ["region"] }, { pagination: "cursor" }] as const) {
      const g = await open(
        many(100),
        { ...low, ...view } as Partial<Config>,
        { selection: scopedSelection() } as never,
      );
      if ("groupBy" in view) g.grid.toggleGroup(g.shown()[0]!);
      await g.clock.run(1000);
      for (let i = 0; i < 12; i += 1) await g.scroll(Math.max(0, size(g) - 12));
      const { totalCount } = g.grid.getSnapshot();
      expect(totalCount, JSON.stringify(view)).toBe(100);
      g.grid.selectAllMatching();
      expect(g.grid.getSelectionCount(), JSON.stringify(view)).toEqual({
        value: 100,
        precision: "approximate",
      });
      g.grid.destroy();
    }
  });
});

describe("found by the soak after the live modes", () => {
  it("T-BC-45 children that come with their group load when reading the list of groups fails", async () => {
    // Two groups of 60 rows, both open: the window has the end of the first and the second one.
    const g = await open(
      many(120, (i) => ({ region: i < 60 ? "R0" : "R1" })),
      { groupBy: ["region"], inline: true },
    );
    for (const id of g.shown()) g.grid.toggleGroup(id);
    await g.clock.run(1000);
    g.log.length = 0;
    g.net.result = "error";
    g.grid.refresh({ mode: "revalidate" });
    await g.clock.run(20); // the list is being read, and its answer will fail
    g.net.result = "ok";
    g.grid.setViewport({ scrollTop: 56 * ROW });
    await g.clock.run(2000);
    expect(g.log[0]).toMatchObject({ path: "" });
    const states = g.grid.getSnapshot().rows.map((row) => row.kind);
    expect(states).not.toContain("placeholder");
    const sent = g.log.length;
    await g.clock.run(5000);
    expect(g.log).toHaveLength(sent);
    // The list itself still offers its retry (D-P3-4).
    g.grid.retry();
    await g.clock.run(1000);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });

  it("T-BC-47 a scroll position past the end goes to the last row, not to the one before it", async () => {
    // About 440 rows, 400 in fact. The new order is read at the end of the old extent.
    const g = await open(
      many(400),
      { count: "approximate", maxPage: 70 },
      { scrollOnQueryChange: "keep" },
    );
    g.grid.setViewport({ scrollTop: 429 * ROW });
    g.grid.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(3000);
    expect(internalOf(g.grid)._displayRows().size()).toBe(400);
    expect(g.grid.getScroll().top).toBe((400 - 12) * ROW);
    expect(g.shown().at(-1)).toBe("r0");
    expect(g.problems()).toEqual([]);
    const sent = g.log.length;
    await g.clock.run(5000);
    expect(g.log).toHaveLength(sent);
    g.grid.destroy();
  });
});
