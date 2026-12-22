/** Independent review of P4 (2026-12-22): failing reproductions. Helpers copied from group-fetch.test.ts. */
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult, GroupChildrenRequest } from "../adapter/adapter";
import { err, gridError, type GridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { CreateGridOptions } from "../grid/grid-api";
import type { GridState } from "../grid/grid-state";
import type { Scheduler } from "../grid/scheduler";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, type FetchHarness } from "./fetch-determinism.harness";
import { createRequestScheduler } from "./request-scheduler";
import { encodePathKey } from "../group-tree/path-key";

interface Row {
  id: string;
  region: string;
  account: string;
  n: number;
}

const ROW_PX = 32;
const LATENCY = 100;
const columns = [
  { id: "region", field: "region", type: "string" },
  { id: "account", field: "account", type: "string" },
  { id: "n", field: "n", type: "number" },
] as const;

const pad = (i: number): string => String(i).padStart(5, "0");
/** `groups` regions of `size` rows; every row of a region has its own account. */
const makeRows = (groups: number, size: number | ((g: number) => number)): Row[] => {
  const rows: Row[] = [];
  for (let g = 0; g < groups; g += 1) {
    const count = typeof size === "number" ? size : size(g);
    for (let i = 0; i < count; i += 1) {
      rows.push({ id: `${g}-${i}`, region: `R${pad(g)}`, account: `A${pad(i)}`, n: i });
    }
  }
  return rows;
};
const memory = (
  rows: readonly Row[],
  options: Partial<ConstructorParameters<typeof InMemoryAdapter<Row>>[0]> = {},
): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({ rows, columns: [...columns], getRowId: (r) => r.id, ...options });

const regionId = (g: number): string => `group:region:string:"R${pad(g)}"`;
const accountId = (g: number, a: number): string => `${regionId(g)}|account:string:"A${pad(a)}"`;

interface Gate {
  /** Fails a request instead of answering it. `path` is empty for the group list. */
  failWith?: ((path: readonly unknown[], query: Query<Row>) => GridError | undefined) | undefined;
  /** Throws from the adapter (a rejected promise). */
  rejects?: boolean;
  /** Answers after an abort too, as a server that ignores cancellation does. */
  ignoresAbort?: boolean;
}

/** A network of `LATENCY` ms on the harness clock around any adapter. */
const overNetwork = (inner: Adapter<Row>, clock: () => Scheduler, gate: Gate): Adapter<Row> => {
  const send = (
    signal: AbortSignal | undefined,
    path: readonly unknown[],
    query: Query<Row>,
    answer: () => Promise<GetRowsResult<Row>>,
  ): Promise<GetRowsResult<Row>> =>
    new Promise((resolve, reject) => {
      const onAbort = (): void => {
        cancel();
        resolve(err(gridError("aborted", "aborted")));
      };
      const cancel = clock().scheduleAfter(LATENCY, () => {
        signal?.removeEventListener("abort", onAbort);
        if (gate.rejects) {
          reject(new Error("socket closed"));
          return;
        }
        const failure = gate.failWith?.(path, query);
        resolve(failure ? err(failure) : answer());
      });
      if (!gate.ignoresAbort) signal?.addEventListener("abort", onAbort, { once: true });
    });
  return {
    get capabilities() {
      return inner.capabilities;
    },
    columns: inner.columns,
    getRows: (query, ctx) => send(ctx?.signal, [], query, () => inner.getRows(query)),
    ...(inner.getGroupChildren
      ? {
          getGroupChildren: ({ signal, ...req }: GroupChildrenRequest<Row>) =>
            send(signal, req.path, req.query, () => inner.getGroupChildren!(req)),
        }
      : {}),
  };
};

const stateOf = (patch: Partial<GridState<Row>> = {}): GridState<Row> => ({
  version: 3,
  columns: { order: [], widths: {}, hidden: [], pinned: {} },
  sort: undefined,
  groupBy: [{ field: "region" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
  ...patch,
});

type Options = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "getRowId">>;
const mount = async (
  inner: Adapter<Row>,
  options: Options & { network?: Gate } = {},
): Promise<FetchHarness<Row>> => {
  const { network, ...grid } = options;
  let h: FetchHarness<Row> | undefined;
  h = createFetchHarness<Row>({
    adapter: network ? overNetwork(inner, () => h!.scheduler, network) : inner,
    getRowId: (r) => r.id,
    initialViewport: { containerHeight: ROW_PX * 20, rowHeight: ROW_PX },
    initialState: stateOf(),
    filterDebounceMs: 0,
    ...grid,
  });
  await answer(h);
  return h;
};
/** Lets every outstanding request (and what its answer reveals) complete. */
const answer = async (h: FetchHarness<Row>, rounds = 4): Promise<void> => {
  await h.settle();
  for (let i = 0; i < rounds; i += 1) await h.advance(LATENCY);
};
/** A quiet jump (velocity 0). */
const goTo = async (h: FetchHarness<Row>, index: number): Promise<void> => {
  h.scheduler.advance(200);
  h.grid.setViewport({ scrollTop: index * ROW_PX });
  await answer(h);
};
const kinds = (h: FetchHarness<Row>): string[] => h.grid.getSnapshot().rows.map((r) => r.kind);
const ids = (h: FetchHarness<Row>): readonly string[] => h.grid.getSnapshot().rowIdByIndex;
const ranges = (h: FetchHarness<Row>): string[] =>
  h.adapter.calls.map(({ query: { range } }) =>
    range.kind === "offset" ? `${range.offset}+${range.limit}` : `cursor+${range.limit}`,
  );
const rowsOnly = (inner: Adapter<Row>): Adapter<Row> => ({
  capabilities: inner.capabilities,
  columns: inner.columns,
  getRows: (query, ctx) => inner.getRows(query, ctx),
});

const show = (h: FetchHarness<Row>): string => ids(h).join(",");
/** An adapter whose data can be swapped without telling the grid. */
const swappable = (rows: readonly Row[], options: Parameters<typeof memory>[1] = {}) => {
  let inner = memory(rows, options);
  const adapter: Adapter<Row> = {
    get capabilities() {
      return inner.capabilities;
    },
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    getGroupChildren: (req) => inner.getGroupChildren(req),
  };
  return { adapter, set: (next: readonly Row[]) => void (inner = memory(next, options)) };
};
const R = (id: string, g: number, n = 0): Row => ({ id, region: `R${pad(g)}`, account: "A", n });

describe("REVIEW P4", () => {
  it("REVIEW-01a stop() and start() while the group list loads", async () => {
    const h = await mount(memory(makeRows(3, 2)), { network: {}, enabled: false });
    h.grid.start();
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h);
    expect(show(h)).toBe([0, 1, 2].map(regionId).join(","));
    h.destroy();
  });

  it("REVIEW-01b stop() and start() while the rows of a group load", async () => {
    const h = await mount(memory(makeRows(3, 2)), { network: {} });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h, 10);
    expect(show(h)).toBe([regionId(0), "0-0", "0-1", regionId(1), regionId(2)].join(","));
    h.destroy();
  });

  it("REVIEW-02 a row that moved to another group reads its new values", async () => {
    const s = swappable([R("a", 0, 1), R("b", 0, 1), R("c", 1, 1)]);
    const h = await mount(s.adapter, { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    h.grid.toggleGroup(regionId(0)); // closed: its rows stay cached
    await answer(h);
    s.set([R("a", 0, 1), R("b", 1, 2), R("c", 1, 1)]);
    h.grid.refresh();
    await answer(h);
    expect(show(h)).toBe([regionId(0), regionId(1), "b", "c"].join(","));
    expect(h.grid.getRow("b")).toMatchObject({ region: "R00001", n: 2 });
    expect(h.grid.getRenderRow("b")).toBeDefined();
    h.destroy();
  });

  it("REVIEW-02b the detail row of a row that moved to another group opens", async () => {
    const s = swappable([R("a", 0, 1), R("b", 0, 1), R("c", 1, 1)]);
    const h = await mount(s.adapter, { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    s.set([R("a", 0, 1), R("b", 1, 2), R("c", 1, 1)]);
    h.grid.refresh();
    await answer(h);
    expect(h.grid.toggleDetail("b").ok).toBe(true);
    expect(kinds(h)).toEqual(["group", "group", "data", "detail", "data"]);
    h.destroy();
  });

  it("REVIEW-03a a refresh never shows one row twice when it moves between open groups", async () => {
    const s = swappable([R("a", 0), R("b", 0), R("c", 1), R("d", 1)]);
    const h = await mount(s.adapter, { network: {} });
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    const dup: string[] = [];
    h.grid.subscribe(() => {
      const list = ids(h);
      if (new Set(list).size !== list.length) dup.push(show(h));
    });
    s.set([R("a", 0), R("c", 0), R("b", 1), R("d", 1)]);
    h.grid.refresh();
    await answer(h);
    expect(dup).toEqual([]);
    h.destroy();
  });

  it("REVIEW-03b a refresh never shows one row twice when rows shift between blocks", async () => {
    const rows = makeRows(1, 300);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, {
      network: {},
      requestScheduler: createRequestScheduler({ maxConcurrent: 1 }),
    });
    h.grid.toggleGroup(regionId(0));
    await answer(h, 10);
    await goTo(h, 41);
    await answer(h, 10);
    const dup: string[] = [];
    h.grid.subscribe(() => {
      const list = ids(h);
      if (new Set(list).size !== list.length) dup.push(show(h));
    });
    s.set(rows.slice(1));
    h.grid.refresh();
    await answer(h, 10);
    expect(dup).toEqual([]);
    h.destroy();
  });

  it("REVIEW-05b rows that a group-update adds to an open group are loaded", async () => {
    let push: ((p: unknown) => void) | undefined;
    const s = swappable([R("a", 0), R("b", 1)]);
    const live: Adapter<Row> = {
      capabilities: s.adapter.capabilities,
      columns: s.adapter.columns,
      getRows: s.adapter.getRows,
      getGroupChildren: s.adapter.getGroupChildren!,
      subscribe: (o) => {
        push = (p) => o.onPatches?.([p as never]);
        return () => {};
      },
    };
    const h = await mount(live);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set([R("a", 0), R("a2", 0), R("b", 1)]);
    push!({
      kind: "group-update",
      pathKey: encodePathKey([{ field: "region", value: `R${pad(0)}` }]),
      rowCount: 2,
    });
    await answer(h, 10);
    expect(show(h)).toBe([regionId(0), "a", "a2", regionId(1)].join(","));
    h.destroy();
  });

  it("REVIEW-06 a sort right after a fast scroll keeps its reason", async () => {
    const h = await mount(memory(makeRows(3_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.scheduler.advance(16);
    h.grid.setViewport({ scrollTop: 1_000 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await answer(h, 8);
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toContain("query-changed");
    h.destroy();
  });
  it("REVIEW-06b refresh() right after a fast scroll keeps its reason", async () => {
    const h = await mount(memory(makeRows(3_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.scheduler.advance(16);
    h.grid.setViewport({ scrollTop: 1_000 * ROW_PX });
    await h.settle();
    await answer(h, 0);
    h.adapter.resetCalls();
    h.grid.refresh();
    await answer(h, 8);
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toContain("refresh");
    h.destroy();
  });

  it("REVIEW-07 a server that caps its page leaves no slot loading for ever", async () => {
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

  it("REVIEW-11 invalidations faster than the server do not keep a grouped view loading", async () => {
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

  it("REVIEW-13 the count a group shows and the rows it opens to agree after a group-update", async () => {
    let push: ((p: unknown) => void) | undefined;
    const rows = makeRows(2_000, 1);
    const s = swappable(rows);
    const h = await mount(
      {
        capabilities: s.adapter.capabilities,
        columns: s.adapter.columns,
        getRows: s.adapter.getRows,
        getGroupChildren: s.adapter.getGroupChildren!,
        subscribe: (o) => {
          push = (p) => o.onPatches?.([p as never]);
          return () => {};
        },
      },
      { blockCache: { maxBlocks: 6 } },
    );
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    s.set([{ id: "0-x", region: `R${pad(0)}`, account: "A", n: 9 }, ...rows]);
    push!({
      kind: "group-update",
      pathKey: encodePathKey([{ field: "region", value: `R${pad(0)}` }]),
      rowCount: 2,
    });
    await answer(h);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ group: { rowCount: 2 } });
    expect(ids(h).slice(0, 4)).toEqual([regionId(0), "0-x", "0-0", regionId(1)]);
    h.destroy();
  });

  it("REVIEW-16 stop() and start() during a refresh that keeps rows", async () => {
    const s = swappable([R("a", 0, 1)]);
    const h = await mount(s.adapter, { network: {} });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set([R("a", 0, 2)]);
    h.grid.refresh();
    await h.settle();
    h.grid.stop();
    await answer(h);
    h.grid.start();
    await answer(h, 8);
    expect(h.grid.getRow("a")).toMatchObject({ n: 2 });
    h.destroy();
  });

  it.each([true, false])(
    "REVIEW-11b polling refresh() faster than the server, grouped: %s",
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

  it("REVIEW-04b a cursor group loads a block whose predecessor is still cached", async () => {
    const h = await mount(memory(makeRows(1, 3_000), { pagination: "cursor" }), {
      blockCache: { maxBlocks: 6 },
    });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    h.grid.focusCell("0-3", "n"); // keeps block 0 (INV-8)
    for (let i = 0; i <= 900; i += 40) await goTo(h, i);
    await goTo(h, 60);
    h.adapter.resetCalls();
    await answer(h, 20);
    expect({ requests: ranges(h), ids: ids(h).filter((id) => id.includes("#")) }).toEqual({
      requests: [],
      ids: [],
    });
    h.destroy();
  });

  it("REVIEW-18 jumping to the end of an expanded group list asks a bounded number of times", async () => {
    const rows: Row[] = [];
    for (let a = 0; a < 2_000; a += 1)
      for (let i = 0; i < 8; i += 1)
        rows.push({ id: `${a}-${i}`, region: "R", account: `A${pad(a)}`, n: i });
    const h = await mount(memory(rows), {
      network: {},
      blockCache: { maxBlocks: 12 },
      initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
    });
    h.grid.expandAllGroups();
    await answer(h);
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 17_000 * ROW_PX });
    await answer(h, 60);
    const first = h.adapter.calls.length;
    h.adapter.resetCalls();
    await answer(h, 60);
    expect({ first, afterwards: h.adapter.calls.length }).toEqual({
      first: expect.any(Number),
      afterwards: 0,
    });
    expect(first).toBeLessThan(20);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  }, 60_000);

  it("REVIEW-06c a reply landing during a fling requests nothing for the rows passing by", async () => {
    const h = await mount(memory(makeRows(5_000, 1)), { network: {} });
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 100 * ROW_PX });
    await h.settle();
    h.adapter.resetCalls();
    for (let i = 1; i <= 20; i += 1) {
      h.scheduler.advance(16);
      h.grid.setViewport({ scrollTop: (100 + i * 200) * ROW_PX });
      await h.settle();
    }
    expect(h.adapter.calls.map((c) => c.query.range)).toEqual([]);
    h.destroy();
  });

  it("REVIEW-18b the same with the default cache: the requests never end", async () => {
    const rows: Row[] = [];
    for (let a = 0; a < 8_000; a += 1)
      for (let i = 0; i < 6; i += 1)
        rows.push({ id: `${a}-${i}`, region: "R", account: `A${pad(a)}`, n: i });
    const h = await mount(memory(rows), {
      network: {},
      initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
    });
    h.grid.expandAllGroups();
    await answer(h);
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 55_000 * ROW_PX });
    await answer(h, 400);
    h.adapter.resetCalls();
    await answer(h, 50);
    expect(h.adapter.calls.map((c) => c.query.range).slice(0, 3)).toEqual([]);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  }, 120_000);

  it("REVIEW-11c the same in the flat view under the same invalidations", async () => {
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

  it("REVIEW-25 posinset and setsize skip groups the server lists with no rows (INV-16)", async () => {
    const inner = memory(makeRows(4, 1));
    const h = await mount({
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: async (q) => {
        const r = await inner.getRows(q);
        return r.ok && r.value.kind === "grouped"
          ? {
              ok: true,
              value: {
                ...r.value,
                groups: r.value.groups.map((g, i) => (i < 2 ? { ...g, rowCount: 0 } : g)),
              },
            }
          : r;
      },
    });
    expect(
      h.grid.getSnapshot().rows.map((r) => (r.kind === "group" ? [r.posInSet, r.setSize] : [])),
    ).toEqual([
      [1, 2],
      [2, 2],
    ]);
    h.destroy();
  });

  it.each([
    { from: 2, to: 4 },
    { from: 4, to: 2 },
  ])("REVIEW-30 a refresh of inline children, $from to $to rows", async ({ from, to }) => {
    const rows = (n: number): Row[] => [
      ...Array.from({ length: n }, (_, i) => R(`a${i}`, 0)),
      R("z", 1),
    ];
    const s = swappable(rows(from), { groupChildren: "inline" });
    const h = await mount(rowsOnly(s.adapter));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set(rows(to));
    h.grid.refresh();
    await answer(h, 8);
    expect(ids(h)).toEqual([
      regionId(0),
      ...Array.from({ length: to }, (_, i) => `a${i}`),
      regionId(1),
    ]);
    h.destroy();
  });

  it("REVIEW-31 a group inserted on the server between two pages leaves no slot loading for ever", async () => {
    const rows = makeRows(400, 1);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, { network: {}, prefetchRows: 0 });
    s.set([{ id: "new", region: "Q", account: "A", n: 0 }, ...rows]);
    await goTo(h, 35);
    await answer(h, 10);
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it.each([true, false])(
    "REVIEW-32 a row inserted on the server between two pages is not shown twice, grouped: %s",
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
    "REVIEW-33 an approximate count that is too high ends at the last row, grouped: %s",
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

  it("REVIEW-34 small scrolls do not restart a cursor walk", async () => {
    const h = await mount(memory(makeRows(1_300, 1), { pagination: "cursor" }), {
      network: {},
      maxRowsPerRequest: 50,
    });
    h.adapter.resetCalls();
    h.scheduler.advance(200);
    h.grid.setViewport({ scrollTop: 600 * ROW_PX });
    await h.settle();
    for (let i = 1; i <= 100; i += 1) {
      await h.advance(20);
      h.grid.setViewport({ scrollTop: 600 * ROW_PX + (i % 2) });
      await h.settle();
    }
    const cursors = h.adapter.calls.map((c) => JSON.stringify(c.query.range));
    expect(cursors.length).toBe(new Set(cursors).size);
    h.destroy();
  });

  it("REVIEW-35 a live patch on a grouped view keeps the pinned rows on screen", async () => {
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

  it("REVIEW-36 focus on the loading row of a group moves to the row that lands", async () => {
    const inner = memory(makeRows(2, 2));
    const noCount = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
      r.ok && r.value.kind === "grouped"
        ? {
            ok: true,
            value: { ...r.value, groups: r.value.groups.map(({ childCount: _, ...g }) => g) },
          }
        : r;
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (q) => noCount(await inner.getRows(q)),
      },
      {
        network: {},
        initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }),
      },
    );
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    const loading = h.grid.getSnapshot().rows[1]!;
    expect(loading.kind).toBe("placeholder");
    expect(h.grid.focusCell(loading.rowId, "n")).toMatchObject({ ok: true });
    await answer(h);
    expect(h.grid.getSnapshot().focusedCell?.rowId).toBe(accountId(0, 0));
    h.destroy();
  });

  it("REVIEW-19 a groupBy change keeps the saved expansion of ids that contain a bar", async () => {
    const inner = memory(makeRows(2, 2));
    const rename = (r: GetRowsResult<Row>): GetRowsResult<Row> =>
      r.ok && r.value.kind === "grouped"
        ? {
            ok: true,
            value: {
              ...r.value,
              groups: r.value.groups.map((g) => ({ ...g, id: `desk|${String(g.key)}` })),
            },
          }
        : r;
    const h = await mount(
      {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async (q) => rename(await inner.getRows(q)),
        getGroupChildren: async (q) => rename(await inner.getGroupChildren(q)),
      },
      { initialState: stateOf({ groupBy: [{ field: "region" }, { field: "account" }] }) },
    );
    const id = `desk|R${pad(0)}`;
    h.grid.toggleGroup(id);
    await answer(h);
    h.grid.setGroupBy([{ field: "region" }, { field: "n" }]);
    await answer(h);
    expect(h.grid.getRenderRow(id)).toMatchObject({ expanded: true });
    expect(h.grid.getState().expandedGroups).toEqual([id]);
    h.destroy();
  });

  it.each([true, false])(
    "REVIEW-37 cell patches faster than the server still load the view, grouped: %s",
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

  it("REVIEW-07b the same in the flat view: a server that caps its page", async () => {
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

  it("REVIEW-35b the same in the flat view", async () => {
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

  it("REVIEW-31b where the hole is, and that nothing asks for it", async () => {
    const rows = makeRows(400, 1);
    const s = swappable(rows, { capabilities: { maxPageSize: 50 } });
    const h = await mount(s.adapter, { network: {}, prefetchRows: 0 });
    s.set([{ id: "new", region: "Q", account: "A", n: 0 }, ...rows]);
    await goTo(h, 35);
    h.adapter.resetCalls();
    await goTo(h, 36);
    await goTo(h, 35);
    await answer(h, 20);
    expect({ asked: ranges(h), holes: ids(h).filter((id) => id.includes("#")) }).toEqual({
      asked: [],
      holes: [],
    });
    h.destroy();
  });

  it("REVIEW-30b a second refresh of inline children catches up", async () => {
    const rows = (n: number): Row[] => [
      ...Array.from({ length: n }, (_, i) => R(`a${i}`, 0)),
      R("z", 1),
    ];
    const s = swappable(rows(2), { groupChildren: "inline" });
    const h = await mount(rowsOnly(s.adapter));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    s.set(rows(4));
    for (let i = 0; i < 3; i += 1) {
      h.grid.refresh();
      await answer(h, 8);
    }
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ group: { rowCount: 4 } });
    expect(show(h)).toBe([regionId(0), "a0", "a1", "a2", "a3", regionId(1)].join(","));
    h.destroy();
  });
});
