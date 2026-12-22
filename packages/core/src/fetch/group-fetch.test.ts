/**
 * Phase v2-04 stream (a2): grouped views on the paged group tree (§7.2, §8.5; INV-3, INV-4, INV-15,
 * INV-16, INV-19, INV-24; §9.4 E-32, E-41..E-46). Every scenario drives a real grid through the
 * fetch-determinism harness, so request counts are exact.
 */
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
const down = gridError("adapter", "down");

describe.each([
  { name: "in-memory adapter", network: undefined, wrap: (a: Adapter<Row>) => a },
  { name: "adapter with latency", network: {} as Gate, wrap: (a: Adapter<Row>) => a },
  { name: "getRows-only adapter with latency", network: {} as Gate, wrap: rowsOnly },
])("grouped views, $name", ({ network, wrap }) => {
  const options = network ? { network } : {};

  it("T-GT-01 pages a group of 12,000 rows and reaches the last one (INV-4)", async () => {
    const h = await mount(wrap(memory(makeRows(3, (g) => (g === 1 ? 12_000 : 2)))), options);
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(ranges(h)).toEqual(["0+100"]);
    expect(h.adapter.calls[0]!.reason).toMatchObject({ kind: "group-expand" });
    expect(h.grid.getSnapshot().scrollHeight).toBe((3 + 12_000) * ROW_PX);

    h.adapter.resetCalls();
    await goTo(h, 12_003 - 20);
    expect(ids(h).slice(-2)).toEqual(["1-11999", regionId(2)]);
    expect(kinds(h)).not.toContain("placeholder");
    expect(h.grid.getRenderRow("1-11999")).toMatchObject({ posInSet: 12_000, setSize: 12_000 });
    // The window, not the 11,900 rows in between.
    expect(ranges(h)).toEqual(["11900+100"]);
    expect(h.adapter.calls[0]!.reason).toMatchObject({ kind: "group-window" });
    h.destroy();
  });

  it("T-GT-01 pages child groups and their rows at every level", async () => {
    const state = stateOf({ groupBy: [{ field: "region" }, { field: "account" }] });
    const h = await mount(wrap(memory(makeRows(2, 1_200))), { ...options, initialState: state });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(ids(h).slice(0, 3)).toEqual([regionId(0), accountId(0, 0), accountId(0, 1)]);
    await goTo(h, 1_202);
    expect(ids(h).slice(-2)).toEqual([accountId(0, 1_199), regionId(1)]);
    h.grid.toggleGroup(accountId(0, 1_199));
    await answer(h);
    expect(ids(h).slice(-3)).toEqual([accountId(0, 1_199), "0-1199", regionId(1)]);
    expect(h.grid.getRenderRow("0-1199")).toMatchObject({ level: 2, posInSet: 1, setSize: 1 });
    h.destroy();
  });

  it("T-GT-15 expand-all over 5,000 groups loads the window only, and closed groups stay closed", async () => {
    const h = await mount(wrap(memory(makeRows(5_000, 4))), options);
    h.adapter.resetCalls();
    expect(h.grid.expandAllGroups().ok).toBe(true);
    await answer(h);
    // 20 visible rows + 50 of fetch overscan at 5 rows per group.
    expect(h.adapter.calls.length).toBeLessThanOrEqual(24);
    expect(ids(h).slice(0, 6)).toEqual([regionId(0), "0-0", "0-1", "0-2", "0-3", regionId(1)]);
    expect(h.grid.getState()).toMatchObject({
      expandedGroups: [],
      expansionDefaults: ["expanded"],
      collapsedGroups: [],
    });

    h.grid.toggleGroup(regionId(1));
    const closed = (): void => {
      expect(ids(h).slice(4, 8)).toEqual(["0-3", regionId(1), regionId(2), "2-0"]);
    };
    await answer(h);
    closed();
    h.grid.refresh({ mode: "reset" });
    await answer(h);
    closed();
    // Far enough for the first blocks to leave the cache (100 blocks).
    for (let i = 1; i <= 12; i += 1) await goTo(h, i * 1_500);
    await goTo(h, 0);
    closed();
    expect(h.grid.getState().collapsedGroups).toEqual([regionId(1)]);

    h.grid.setGroupBy([{ field: "account" }]);
    await answer(h);
    expect(new Set(kinds(h))).toEqual(new Set(["group"]));
    expect(h.grid.getState()).not.toHaveProperty("expansionDefaults");
    h.destroy();
    // About 1.4 s alone; over 5 s when the machine is busy.
  }, 20_000);

  it("refresh keeps grouped rows on screen and reloads the window first (D-P3-6, E-25)", async () => {
    const h = await mount(wrap(memory(makeRows(40, 200))), options);
    for (const g of [0, 30]) {
      const index = h.grid.getSnapshot().rows.length && g === 0 ? 0 : 200 + g;
      await goTo(h, index);
      h.grid.toggleGroup(regionId(g));
      await answer(h);
    }
    await goTo(h, 0);
    const before = ids(h);
    h.adapter.resetCalls();
    const seen: string[][] = [];
    const stop = h.grid.subscribe(() => seen.push(kinds(h)));
    h.grid.refresh();
    await answer(h);
    stop();
    expect(ids(h)).toEqual(before);
    for (const rows of seen) {
      expect(rows.length).toBe(before.length);
      expect(rows).not.toContain("placeholder");
    }
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    // The group list and the open group on screen; group 30 waits until it is scrolled to.
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toEqual(["refresh", "refresh"]);
    h.adapter.resetCalls();
    await goTo(h, 235);
    expect(new Set(h.adapter.calls.map((c) => c.reason?.kind))).toEqual(
      new Set(["stale-revalidate"]),
    );
    h.destroy();
  });
});

describe("grouped requests", () => {
  it("T-GT-08 a failed child block waits for a retry and leaves the rest alone (INV-15, E-44)", async () => {
    const gate: Gate = { failWith: (path) => (path.length > 0 ? down : undefined) };
    const h = await mount(memory(makeRows(3, 5)), { network: gate });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "success", blockError: down });
    expect(ids(h).filter((id) => id.startsWith("group:"))).toEqual([0, 1, 2].map(regionId));
    expect(h.grid.getSnapshot().rows[1]).toMatchObject({ kind: "placeholder", state: "error" });

    // Neither time, scrolling nor collapsing asks again.
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(0));
    h.grid.setViewport({ scrollTop: 1 });
    await answer(h, 10);
    expect(h.adapter.calls).toHaveLength(1);

    h.adapter.resetCalls();
    for (let i = 0; i < 3; i += 1) {
      h.grid.retry();
      await answer(h);
    }
    expect(h.adapter.calls.map((c) => c.reason?.kind)).toEqual(["retry", "retry", "retry"]);
    gate.failWith = undefined;
    h.grid.retry();
    await answer(h);
    expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    expect(kinds(h)).toEqual(["group", "data", "data", "data", "data", "data", "group", "group"]);
    h.destroy();
  });

  it("T-GT-09 loading slots are keyed placeholders, and focus follows the row that lands (E-45)", async () => {
    const h = await mount(memory(makeRows(2, 5)), { network: {} });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    const placeholders = h.grid.getSnapshot().rows.filter((r) => r.kind === "placeholder");
    expect(placeholders).toHaveLength(5);
    expect(new Set(placeholders.map((r) => r.rowId.replace(/^.*#/, "")))).toEqual(
      new Set(["0", "1", "2", "3", "4"]),
    );
    const third = placeholders[2]!.rowId;
    expect(h.grid.getRow(third)).toBeUndefined();
    expect(h.grid.getLoadedRowIds()).toEqual([]);
    h.grid.focusCell(third, "n");
    await answer(h);
    expect(h.grid.getSnapshot().focusedCell).toEqual({ rowId: "0-2", columnId: "n" });
    h.destroy();
  });

  it("T-GT-09 drops the answer of a query that is gone (INV-3)", async () => {
    const h = await mount(memory(makeRows(2, 5)), { network: { ignoresAbort: true } });
    h.grid.toggleGroup(regionId(0));
    await h.settle();
    h.grid.setGroupBy([{ field: "account" }]);
    await answer(h);
    expect(kinds(h)).toEqual(Array.from({ length: 5 }, () => "group"));
    expect(h.grid.getState().expandedGroups).toEqual([]);
    h.destroy();
  });

  it("T-GT-16 a collapse drops the queued request and keeps the running one (E-46)", async () => {
    const h = await mount(memory(makeRows(3, 5)), {
      network: {},
      requestScheduler: createRequestScheduler({ maxConcurrent: 1 }),
    });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    await h.settle(); // running
    h.grid.toggleGroup(regionId(1)); // queued behind it
    h.grid.toggleGroup(regionId(0));
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(kinds(h)).toEqual(["group", "group", "group"]);
    // The answer was cached: opening the group again is synchronous and free.
    h.grid.toggleGroup(regionId(0));
    expect(ids(h).slice(0, 3)).toEqual([regionId(0), "0-0", "0-1"]);
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    h.destroy();
  });

  it("T-VZ-11 rows inserted above the viewport keep the first visible row in place (INV-24)", async () => {
    const h = await mount(memory(makeRows(200, 7)), { network: {}, detailRows: true });
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await goTo(h, 60);
    const topRow = (): { id: string | undefined; delta: number } => {
      const s = h.grid.getSnapshot();
      for (let i = 0; i < s.rows.length; i += 1) {
        const top = s.rowsStartOffset! + s.renderRowMetrics!.offsets[i]!;
        if (top >= s.viewport.scrollTop) {
          return { id: s.rowIdByIndex[i], delta: top - s.viewport.scrollTop };
        }
      }
      return { id: undefined, delta: 0 };
    };
    h.grid.setViewport({ scrollTop: 60 * ROW_PX + 10 });
    await answer(h);
    const before = topRow();
    expect(before).toEqual({ id: regionId(54), delta: ROW_PX - 10 });
    const block = h.grid.getRenderRow("0-3");

    // A detail row, a group and its loaded rows all appear above the viewport.
    h.grid.toggleDetail("0-3");
    expect(topRow()).toEqual(before);
    h.grid.toggleGroup(regionId(2));
    await answer(h);
    expect(h.grid.getRow("2-6")).toBeDefined();
    expect(topRow()).toEqual(before);
    h.grid.toggleGroup(regionId(2));
    h.grid.toggleDetail("0-3");
    await answer(h);
    expect(topRow()).toEqual(before);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(60 * ROW_PX + 10);
    expect(h.grid.getRenderRow("0-3")).toBe(block);
    h.destroy();
  });

  it("a stopped grid records expansions at every level and loads them on start (INV-2)", async () => {
    const state = stateOf({ groupBy: [{ field: "region" }, { field: "account" }] });
    const h = await mount(memory(makeRows(2, 3)), { network: {}, initialState: state });
    h.grid.stop();
    h.adapter.resetCalls();
    h.grid.setGroupExpansion([regionId(0), accountId(0, 1)]);
    await answer(h);
    expect(h.adapter.calls).toHaveLength(0);
    expect(h.grid.getRenderRow(regionId(0))).toMatchObject({ expanded: true });
    h.grid.start();
    await answer(h);
    expect(ids(h).slice(0, 5)).toEqual([
      regionId(0),
      accountId(0, 0),
      accountId(0, 1),
      "0-1",
      accountId(0, 2),
    ]);
    h.destroy();
  });

  it("a saved expand-all state restores its closed groups before they are loaded", async () => {
    const source = await mount(memory(makeRows(3, 2)));
    source.grid.expandAllGroups();
    source.grid.toggleGroup(regionId(1));
    const saved = source.grid.getState();
    source.destroy();
    const h = await mount(memory(makeRows(3, 2)), { initialState: saved });
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1", regionId(1), regionId(2), "2-0", "2-1"]);
    expect(h.grid.getState()).toEqual(saved);
    // The same state applied to a running grid, and the old form that has no defaults.
    h.grid.collapseAllGroups();
    expect(kinds(h)).toEqual(["group", "group", "group"]);
    expect(h.grid.applyState(saved).ok).toBe(true);
    await answer(h);
    expect(ids(h)).toHaveLength(7);
    expect(h.grid.applyState(stateOf({ expandedGroups: [regionId(2)] })).ok).toBe(true);
    await answer(h);
    expect(ids(h)).toEqual([regionId(0), regionId(1), regionId(2), "2-0", "2-1"]);
    h.destroy();
  });

  it("pages a cursor adapter's groups and rows in order", async () => {
    const h = await mount(memory(makeRows(130, 120), { pagination: "cursor" }));
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await goTo(h, 119);
    expect(ids(h)).toContain("0-119");
    await goTo(h, 249);
    expect(ids(h).at(-1)).toBe(regionId(129));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("pages groups and rows of an adapter that reports no totals", async () => {
    const source = memory(makeRows(120, 100));
    const h = await mount(
      memory(makeRows(120, 100), {
        capabilities: { ...source.capabilities, totalCount: "none" },
      }),
    );
    await goTo(h, 60);
    await goTo(h, 110);
    await goTo(h, 119);
    expect(ids(h).at(-1)).toBe(regionId(119));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("uses children sent inline without a request, and pages what they do not cover (INV-4)", async () => {
    const inner = memory(makeRows(2, 120), { groupChildren: "inline" });
    const h = await mount({
      ...rowsOnly(inner),
      async getRows(query, ctx) {
        const result = await inner.getRows(query, ctx);
        if (!result.ok || result.value.kind !== "grouped") return result;
        // Group 1 comes with its first 60 of 120 rows only.
        const groups = result.value.groups.map((g, i) =>
          i === 1 && g.children?.kind === "rows"
            ? { ...g, children: { ...g.children, rows: g.children.rows.slice(0, 60) } }
            : g,
        );
        return { ok: true, value: { ...result.value, groups } };
      },
    });
    h.adapter.resetCalls();
    h.grid.toggleGroup(regionId(0));
    expect(ids(h)[1]).toBe("0-0");
    await goTo(h, 115);
    expect(ids(h)).toContain("0-119");
    expect(h.adapter.calls).toHaveLength(0);
    h.grid.toggleGroup(regionId(1));
    await goTo(h, 241);
    expect(ids(h).at(-1)).toBe("1-119");
    expect(ranges(h).sort()).toEqual(["100+50", "50+50"]);
    h.destroy();
  });
});

describe("grouped requests, failure and timing (P3 review)", () => {
  it("a late answer of an aborted request does not touch the newer request of the block", async () => {
    const gate: Gate = { ignoresAbort: true };
    const h = await mount(memory(makeRows(3_000, 1)), { network: gate });
    // Leave block 40 while it loads, come back: a second request for the same block and epoch.
    const move = async (index: number): Promise<void> => {
      h.grid.setViewport({ scrollTop: index * ROW_PX });
      await h.settle();
    };
    h.scheduler.advance(200);
    await move(2_000);
    await h.advance(10);
    h.scheduler.advance(85);
    gate.failWith = () => down; // the first answer, due at 100 ms, fails
    h.adapter.resetCalls();
    await move(0);
    await move(2_000);
    expect(h.adapter.calls).toHaveLength(1);
    await h.advance(10); // the late failure
    gate.failWith = undefined;
    expect(h.grid.getSnapshot().queryState).not.toHaveProperty("blockError");
    await answer(h);
    expect(h.adapter.calls).toHaveLength(1);
    expect(ids(h)).toContain(regionId(2_010));
    expect(kinds(h)).not.toContain("placeholder");
    h.destroy();
  });

  it("a failure is judged against the window of its own query, adapter and run", async () => {
    const gate: Gate = {};
    const h = await mount(memory(makeRows(500, 3)), { network: gate });
    await goTo(h, 400);
    // Restarted before the group list was loaded again.
    gate.failWith = () => down;
    h.grid.stop();
    h.grid.setAdapter(overNetwork(memory(makeRows(500, 3)), () => h.scheduler, gate));
    h.grid.start();
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "error", error: down });

    gate.failWith = undefined;
    h.grid.retry();
    await answer(h);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(kinds(h)).toContain("group");

    // A query change that fails keeps the old rows and offers the retry.
    gate.failWith = () => down;
    h.grid.setSort([{ field: "n", direction: "desc" }]);
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "refreshing", blockError: down });
    h.destroy();
  });

  it("a rejected request is an error the user can retry, not an endless loading state", async () => {
    const gate: Gate = { rejects: true };
    const h = await mount(memory(makeRows(3, 5)), { network: gate });
    expect(h.grid.getSnapshot().queryState).toMatchObject({
      kind: "error",
      error: { kind: "network" },
    });
    gate.rejects = false;
    h.grid.retry();
    await answer(h);
    gate.rejects = true;
    h.grid.toggleGroup(regionId(1));
    await answer(h);
    expect(h.grid.getSnapshot().queryState).toMatchObject({
      kind: "success",
      blockError: { kind: "network" },
    });
    gate.rejects = false;
    h.grid.retry();
    await answer(h);
    expect(ids(h)).toContain("1-4");
    h.destroy();
  });

  it("one failed block hides neither the rows of its group nor the groups around it", async () => {
    const gate: Gate = {
      failWith: (path, query) =>
        path.length > 0 && query.range.kind === "offset" && query.range.offset >= 50
          ? down
          : undefined,
    };
    const inner = memory(makeRows(2, 60));
    const h = await mount(
      {
        ...inner,
        capabilities: { ...inner.capabilities, maxPageSize: 50 },
        columns: inner.columns,
        getRows: inner.getRows.bind(inner),
        getGroupChildren: inner.getGroupChildren.bind(inner),
      },
      { network: gate },
    );
    h.grid.toggleGroup(regionId(0));
    await goTo(h, 42);
    expect(ids(h)).toContain("0-49");
    expect(ids(h)).toContain(regionId(1));
    expect(kinds(h).filter((kind) => kind === "placeholder")).toHaveLength(10);
    expect(h.grid.getSnapshot().queryState).toMatchObject({ kind: "success", blockError: down });
    h.destroy();
  });

  it("a refresh grows the group list and an open group from 0, and shrinks both", async () => {
    let inner = memory([]);
    const live: Adapter<Row> = {
      capabilities: inner.capabilities,
      columns: inner.columns,
      getRows: (query, ctx) => inner.getRows(query, ctx),
      getGroupChildren: (req) => inner.getGroupChildren(req),
    };
    const h = await mount(live, { network: {} });
    const refresh = async (rows: readonly Row[]): Promise<void> => {
      inner = memory(rows);
      h.grid.refresh();
      await answer(h);
    };
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(ids(h)).toEqual([]);

    await refresh(makeRows(2, 3));
    expect(ids(h)).toEqual([regionId(0), regionId(1)]);
    h.grid.toggleGroup(regionId(0));
    await answer(h);
    await refresh(makeRows(2, (g) => (g === 0 ? 400 : 3)));
    expect(h.grid.getSnapshot().scrollHeight).toBe(402 * ROW_PX);
    expect(kinds(h)).not.toContain("placeholder");

    // Shrunk while the viewport is deep inside the rows that go away.
    await goTo(h, 380);
    await refresh(makeRows(2, 3));
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1", "0-2", regionId(1)]);
    expect(h.grid.getSnapshot()).toMatchObject({ scrollHeight: 5 * ROW_PX, totalCount: 6 });
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);

    await refresh([]);
    expect(ids(h)).toEqual([]);
    expect(h.grid.getSnapshot().totalCount).toBeUndefined();
    // Emptied and back: the group is still open (INV-19).
    await refresh(makeRows(1, 2));
    expect(ids(h)).toEqual([regionId(0), "0-0", "0-1"]);
    h.destroy();
  });
});
