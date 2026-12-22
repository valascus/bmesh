import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import { createDiagnostics } from "../diagnostics/diagnostics";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { createGridEventChannels } from "../grid/internal/events";
import type { GridContext } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import { createRowCache } from "../grid/row-cache";
import type { LegacyProjection } from "../projection/projection";
import { createManualScheduler } from "../testing/manual-scheduler";
import type { ViewportController } from "../virtualizer/viewport-controller";
import { createBlockCacheView } from "./block-cache-view";
import { DEFAULT_BLOCK_CACHE_POLICY } from "./block-cache";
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
    getRowId: (r) => r.id,
    scheduler,
    diagnostics,
    events: createGridEventChannels<Row>(),
    isLive: () => true,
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
      committed: () => ({}),
    },
    tasks: createTaskScope(scheduler),
    store: { getSnapshot: () => snapshot, dispatch: () => {} },
    viewport: {
      withLive: (s: GridSnapshot<Row>) => s,
      planRange: () => visible,
      publishPending: () => {},
    } as unknown as ViewportController<Row>,
    projection: {
      scrollExtent: () => 1_000,
      setAdapterPinned: () => {},
      refresh: () => {},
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
      maxCachedRanges: 8,
      prefetchRows: 0,
      blockPolicy: DEFAULT_BLOCK_CACHE_POLICY,
    },
  });
  return {
    fetch,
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
    async releaseAll() {
      for (const h of held.splice(0)) h.release();
      await flushMicrotasks();
    },
  };
};

describe("fetch scheduler (P1 b2)", () => {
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
    expect(t.fetch.cache.loadedRowCount("k1")).toBeGreaterThan(0);
    expect(t.fetch.totals()).toEqual({ estimated: 1_000 });
  });

  it("an epoch bump or a key change makes an in-flight response stale", async () => {
    const t = setup();
    t.fetch.demand();
    t.scheduler.tick();
    t.diagnostics.bumpEpoch();
    await t.releaseAll();
    expect(t.diagnostics.api.getCounters().staleDropped).toBe(1);
    expect(t.fetch.cache.loadedRowCount("k1")).toBe(0);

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
    expect(t.fetch.cache.loadedRowCount("k1")).toBe(0);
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
      if (i > 1) expect(t.fetch.cache.loadedRowCount(`k${i - 1}`)).toBeGreaterThan(0);
      await t.releaseAll();
    }
    for (let i = 1; i <= 12; i += 1) expect(t.fetch.cache.loadedRowCount(`k${i}`)).toBe(0);
    expect(t.fetch.cache.loadedRowCount("k13")).toBeGreaterThan(0);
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

describe("block cache view patch map (P1 b2)", () => {
  const build = () => {
    const cache = createRowCache<Row>({ mode: "random-access" });
    const rows = Array.from({ length: 4 }, (_, i) => ({ id: `r${i}`, v: i }));
    cache.markLoading("k", "0", { kind: "offset", offset: 0, limit: 4 }, 0);
    cache.commitSuccess("k", "0", { rows, rowIdByIndex: rows.map((r) => r.id), fetchedAt: 0 });
    const view = createBlockCacheView<Row>({ cache: () => cache, viewKey: () => "k" });
    return { cache, view, rows };
  };

  it("locate finds a row; writeRow writes in place, bumps entry.version and never mutates the response", () => {
    const { view, rows } = build();
    const [loc] = view.locate("r2");
    expect(loc?.index).toBe(2);
    const entry = loc!.entry;
    expect(view.writeRow("r2", { id: "r2", v: 99 })).toBe(true);
    expect(entry.version).toBe(1);
    expect(entry.rows?.[2]).toEqual({ id: "r2", v: 99 });
    expect(rows[2]).toEqual({ id: "r2", v: 2 }); // the adapter's array is copied once
    const copied = entry.rows;
    expect(view.writeRow("r2", { id: "r2", v: 100 })).toBe(true);
    expect(entry.rows).toBe(copied); // later writes are in place
    expect(entry.version).toBe(2);
    expect(view.writeRow("missing", { id: "missing", v: 0 })).toBe(false);
  });

  it("the map rebuilds after a structural change", () => {
    const { cache, view } = build();
    expect(view.locate("r9")).toHaveLength(0);
    const more = [{ id: "r9", v: 9 }];
    cache.markLoading("k", "9", { kind: "offset", offset: 9, limit: 1 }, 9);
    cache.commitSuccess("k", "9", { rows: more, rowIdByIndex: ["r9"], fetchedAt: 0 });
    expect(view.locate("r9")).toHaveLength(1);
    cache.clear("k");
    expect(view.locate("r9")).toHaveLength(0);
  });
});
