import { describe, expect, it, vi } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import { createDiagnostics } from "../diagnostics/diagnostics";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { createGridEventChannels } from "../grid/internal/events";
import type { GridContext } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import type { LegacyProjection } from "../projection/projection";
import { createManualScheduler } from "../testing/manual-scheduler";
import { queryNames } from "../live/names-field";
import type { ViewportController } from "../virtualizer/viewport-controller";
import { createBlockCacheCore, DEFAULT_BLOCK_CACHE_POLICY } from "./block-cache";
import { createFetchScheduler } from "./fetch-scheduler";
import { flushMicrotasks } from "./fetch-determinism.harness";

interface Row {
  id: string;
  v: number;
}

const rowsFor = (q: Query<Row>): Row[] => {
  const offset = q.range.kind === "offset" ? q.range.offset : 0;
  return Array.from({ length: q.range.limit }, (_, i) => ({ id: `r${offset + i}`, v: offset + i }));
};

const setup = () => {
  const scheduler = createManualScheduler();
  const held: { query: Query<Row>; reason: FetchReason | undefined; release: () => void }[] = [];
  const adapter = {
    capabilities: { pagination: "offset", totalCount: "exact" },
    columns: [],
    getRows(query: Query<Row>, ctx?: { reason?: FetchReason }) {
      return new Promise<GetRowsResult<Row>>((resolve) => {
        held.push({
          query,
          reason: ctx?.reason,
          release: () =>
            resolve({ ok: true, value: { kind: "flat", rows: rowsFor(query), totalCount: 1_000 } }),
        });
      });
    },
  } as unknown as Adapter<Row>;
  const diagnostics = createDiagnostics();
  const ctx: GridContext<Row> = {
    adapter: () => adapter,
    capabilities: () => adapter.capabilities,
    schema: () => adapter.columns,
    getRowId: (r) => r.id,
    scheduler,
    diagnostics,
    events: createGridEventChannels<Row>(),
    isLive: () => true,
    named: () => undefined,
  };
  let key = "k1";
  let visible = { firstIndex: 0, lastIndex: 49, firstVisibleIndex: 0, lastVisibleIndex: 9 };
  const snapshot = {
    queryState: { kind: "loading", viewQueryKey: "k1" },
    rows: [],
    viewport: {
      scrollTop: 0,
      scrollLeft: 0,
      containerHeight: 320,
      containerWidth: 0,
      rowHeight: 32,
    },
  } as unknown as GridSnapshot<Row>;
  const fetch = createFetchScheduler<Row>({
    ctx,
    query: {
      rowKey: () => key,
      toQuery: (range) => ({ range }),
      isGrouped: () => false,
      names: () => queryNames<Row>({}, []),
      committed: () => ({}),
      shows: () => true,
    },
    tasks: createTaskScope(scheduler),
    store: { getSnapshot: () => snapshot, dispatch: () => {} },
    viewport: {
      withLive: (s: GridSnapshot<Row>) => s,
      planRange: () => visible,
      publishPending: () => {},
      toTop: () => {},
    } as unknown as ViewportController<Row>,
    projection: {
      scrollExtent: () => 1_000,
      setAdapterPinned: () => {},
      settle: () => {},
      republish: () => {},
      row: () => undefined,
    } as unknown as LegacyProjection<Row>,
    groups: () => {
      throw new Error("flat view");
    },
    moveFocus: () => {},
    rowReplaced: () => {},
    resetForRefetch: (kind) => fetch.reset(kind),
    isDestroyed: () => false,
    options: {
      maxRowsPerRequest: 100,
      blockPolicy: DEFAULT_BLOCK_CACHE_POLICY,
    },
  });
  return {
    fetch,
    /** Rows cached under a view key. */
    loaded: (k: string) =>
      fetch.blockCache.blocks(k, "root").reduce((n, block) => n + block.rows.length, 0),
    scheduler,
    held,
    diagnostics,
    setKey: (k: string) => void (key = k),
    setVisible: (first: number, last: number) =>
      void (visible = {
        firstIndex: first,
        lastIndex: last,
        firstVisibleIndex: first,
        lastVisibleIndex: last,
      }),
    /** One scroll frame, as the viewport controller asks for it. True when it made a plan. */
    scrollTo(top: number): boolean {
      (snapshot.viewport as { scrollTop: number }).scrollTop = top;
      fetch.demand(undefined, true);
      const pin = vi.spyOn(fetch.blockCache, "pin"); // every plan pins the blocks of its window
      scheduler.tick();
      const planned = pin.mock.calls.length > 0;
      pin.mockRestore();
      return planned;
    },
    async releaseAll() {
      for (const h of held.splice(0)) h.release();
      await flushMicrotasks();
    },
  };
};

describe("fetch scheduler (P1 b2)", () => {
  describe("X5: a scroll inside blocks that are here and up to date", () => {
    const loadedAround = async () => {
      const t = setup();
      t.setVisible(60, 80);
      t.fetch.demand();
      t.scheduler.tick();
      await t.releaseAll();
      // The first scroll reads ahead; then everything a slow scroll wants is here.
      for (let top = 1; top < 8 && (t.scrollTo(top) || t.held.length > 0); top += 1) {
        await t.releaseAll();
      }
      return t;
    };

    it("makes no plan", async () => {
      const t = await loadedAround();
      expect([20, 21, 22].map(t.scrollTo)).toEqual([false, false, false]);
      expect(t.held).toHaveLength(0);
    });

    it("plans again in another block, in the other direction and when a block is stale", async () => {
      const t = await loadedAround();
      t.setVisible(80, 101);
      expect(t.scrollTo(30)).toBe(true);
      await t.releaseAll();
      t.setVisible(60, 80);
      expect(t.scrollTo(29)).toBe(true);
      await t.releaseAll();
      t.scrollTo(28);
      expect(t.scrollTo(27)).toBe(false);
      t.fetch.blockCache.markRangeStale("k1", "root", 1, 1);
      expect(t.scrollTo(26)).toBe(true);
      expect(t.held.length).toBeGreaterThan(0);
    });

    it("plans again after any other cause, even when a scroll shares its frame", async () => {
      const t = await loadedAround();
      expect(t.scrollTo(20)).toBe(false);
      t.fetch.demand();
      expect(t.scrollTo(21)).toBe(true);
    });
  });

  it("demand merges every reason of a frame into one plan", () => {
    const t = setup();
    t.fetch.noteReason({ kind: "query-changed", facets: ["filter"] });
    t.fetch.demand({ kind: "query-changed", facets: ["sort"] });
    t.fetch.demand();
    t.fetch.demand({ kind: "invalidate", source: "row" }); // a query change outranks it
    t.scheduler.tick();
    expect(t.held.map((h) => h.reason)).toEqual([
      { kind: "query-changed", facets: ["filter", "sort"] },
    ]);
  });

  it("D-P1-1: a later plan of the same key never drops an in-flight response", async () => {
    const t = setup();
    t.fetch.demand();
    t.scheduler.tick();
    expect(t.held).toHaveLength(1);
    // Three more plan frames inside the in-flight block: no request, no generation bump.
    for (let i = 0; i < 3; i += 1) {
      t.setVisible(i, 40 + i);
      t.fetch.demand();
      t.scheduler.tick();
    }
    expect(t.held).toHaveLength(1);
    await t.releaseAll();
    expect(t.diagnostics.api.getCounters().staleDropped).toBe(0);
    expect(t.loaded("k1")).toBeGreaterThan(0);
    expect(t.fetch.totals()).toMatchObject({ known: 1_000 });
  });

  it("an epoch bump or a key change makes an in-flight response stale", async () => {
    const t = setup();
    t.fetch.demand();
    t.scheduler.tick();
    t.diagnostics.bumpEpoch();
    await t.releaseAll();
    expect(t.diagnostics.api.getCounters().staleDropped).toBe(1);
    expect(t.loaded("k1")).toBe(0);

    t.fetch.demand();
    t.scheduler.tick();
    t.setKey("k2");
    await t.releaseAll();
    expect(t.diagnostics.api.getCounters().staleDropped).toBe(2);
  });

  it("invalidate bumps the epoch, notes its reason and replans", async () => {
    const t = setup();
    t.fetch.demand();
    t.scheduler.tick();
    await t.releaseAll();
    const epoch = t.diagnostics.epoch();
    t.fetch.invalidate("x", "row");
    expect(t.diagnostics.epoch()).toBe(epoch + 1);
    // The rows stay on screen until the answer replaces them (D-P3-20).
    expect(t.loaded("k1")).toBeGreaterThan(0);
    expect(t.fetch.blockCache.blocks("k1").every((b) => b.state === "stale")).toBe(true);
    t.scheduler.tick();
    expect(t.held.map((h) => h.reason)).toEqual([
      { kind: "invalidate", source: "row", detail: "x" },
    ]);
  });

  it("rows of old queries are freed once the new query's rows land", async () => {
    const t = setup();
    for (let i = 1; i <= 13; i += 1) {
      t.setKey(`k${i}`);
      t.fetch.reset("query");
      t.fetch.demand({ kind: "query-changed", facets: ["sort"] });
      t.scheduler.tick();
      // The previous query's rows stay until the new ones land (undo, lastGood).
      if (i > 1) expect(t.loaded(`k${i - 1}`)).toBeGreaterThan(0);
      await t.releaseAll();
    }
    for (let i = 1; i <= 12; i += 1) expect(t.loaded(`k${i}`)).toBe(0);
    expect(t.loaded("k13")).toBeGreaterThan(0);
  });

  it("halt aborts in-flight requests and cancels the pending plan", () => {
    const t = setup();
    t.fetch.demand();
    t.scheduler.tick();
    t.fetch.demand();
    t.fetch.halt();
    expect(t.scheduler.pendingFrameCount()).toBe(0);
  });
});

describe("block cache patch map (P1 b2)", () => {
  const key = (blockIndex: number) => ({ queryKey: "k", scope: "root" as const, blockIndex });
  const build = () => {
    const cache = createBlockCacheCore<Row>({
      policy: DEFAULT_BLOCK_CACHE_POLICY,
      retained: () => false,
      getRowId: (r) => r.id,
    });
    const rows = Array.from({ length: 4 }, (_, i) => ({ id: `r${i}`, v: i }));
    cache.request(key(0), 1);
    cache.resolve(key(0), 1, rows, 0);
    return { cache, rows };
  };

  it("locate finds a row; writeRow writes in place, bumps the version and never mutates the response", () => {
    const { cache, rows } = build();
    const [loc] = cache.locate("r2");
    expect(loc?.index).toBe(2);
    const { version } = cache.get(key(0))!;
    expect(cache.writeRow("r2", { id: "r2", v: 99 })).toBe(true);
    const block = cache.get(key(0))!;
    expect(block.version).toBe(version + 1);
    expect(block.rows[2]).toEqual({ id: "r2", v: 99 });
    expect(rows[2]).toEqual({ id: "r2", v: 2 }); // the adapter's array is copied once
    const copied = block.rows;
    expect(cache.writeRow("r2", { id: "r2", v: 100 })).toBe(true);
    expect(cache.get(key(0))!.rows).toBe(copied); // later writes are in place
    expect(cache.writeRow("missing", { id: "missing", v: 0 })).toBe(false);
  });

  it("the map follows landings, edits and clears", () => {
    const { cache } = build();
    expect(cache.locate("r9")).toHaveLength(0);
    cache.request(key(2), 1);
    cache.resolve(key(2), 1, [{ id: "r9", v: 9 }], 8);
    expect(cache.locate("r9")).toMatchObject([{ index: 0, block: { start: 8 } }]);
    cache.setRows(key(0), 0, [{ id: "x", v: 0 }, ...cache.get(key(0))!.rows]);
    expect(cache.locate("r2")).toMatchObject([{ index: 3 }]);
    cache.clear("k");
    expect(cache.locate("r9")).toHaveLength(0);
  });

  it("the copy that landed last comes last, also after an edit of the other one", () => {
    const { cache } = build();
    cache.request(key(1), 1);
    cache.resolve(key(1), 1, [{ id: "r3", v: 1 }], 4);
    cache.setRows(key(0), 0, cache.get(key(0))!.rows.slice(1));
    expect(cache.locate("r3").map(({ block }) => block.key.blockIndex)).toEqual([0, 1]);
  });
});
