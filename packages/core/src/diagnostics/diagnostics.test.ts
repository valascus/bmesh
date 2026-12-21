import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import { Operator } from "../filtering/operators";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import {
  createAdapterChurnDetector,
  createDiagnostics,
  createNoOpQueryChangeDetector,
  detectRapidRebuild,
  trackedRequest,
  type TrackedRequestInit,
} from "./diagnostics";
import type { DevWarning, FetchDiagnostic, FetchReason, LifecycleDiagnostic } from "./fetch-reason";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
];

const makeRows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    status: i % 2 === 0 ? "open" : "closed",
    amount: i,
  }));

interface AdapterCall {
  op: "getRows" | "exportRows";
  reason: FetchReason | undefined;
}

/** Records every adapter call and its ctx.reason. Grouped responses drop inline children so a
 *  group expand must fetch its children. */
const spyAdapter = (rows: Row[]): { adapter: Adapter<Row>; calls: AdapterCall[] } => {
  const inner = new InMemoryAdapter<Row>({ rows, columns, getRowId: (r) => r.id });
  const calls: AdapterCall[] = [];
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    async getRows(query, ctx) {
      calls.push({ op: "getRows", reason: ctx?.reason });
      const result = await inner.getRows(query, ctx);
      if (!result.ok || result.value.kind !== "grouped") return result;
      return {
        ok: true,
        value: {
          ...result.value,
          groups: result.value.groups.map((g) => {
            const { children, ...rest } = g;
            void children;
            return rest;
          }),
        },
      };
    },
    exportRows(request, ctx) {
      calls.push({ op: "exportRows", reason: ctx?.reason });
      return inner.exportRows(request, ctx);
    },
  };
  return { adapter, calls };
};

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const isFetch = (e: FetchDiagnostic | LifecycleDiagnostic): e is FetchDiagnostic => "phase" in e;

describe("diagnostics", () => {
  it("T-DG-01 every adapter request in a scripted session carries a reason, 1:1 with diagnostics", async () => {
    const scheduler = createManualScheduler();
    const { adapter, calls } = spyAdapter(makeRows(100));
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 10,
      filterDebounceMs: 0,
      sortDebounceMs: 0,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
      enabled: false,
    });
    const events: FetchDiagnostic[] = [];
    grid.diagnostics.subscribe((e) => {
      if (isFetch(e)) events.push(e);
    });
    grid.start();
    await drain(scheduler);

    // Scroll down far enough to need new blocks.
    grid.setViewport({ scrollTop: 60 * 32 });
    await drain(scheduler);
    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    await drain(scheduler);
    grid.setViewport({ scrollTop: 0 });
    await drain(scheduler);
    grid.setGroupBy([{ field: "status" }]);
    await drain(scheduler);
    const group = grid.getSnapshot().rows.find((r) => r.kind === "group");
    expect(group).toBeDefined();
    expect(grid.toggleGroup(group!.rowId).ok).toBe(true);
    await drain(scheduler);
    expect(grid.refetch().ok).toBe(true);
    await drain(scheduler);
    const exported = await grid.exportData({ format: "csv", scope: "all-filtered" });
    expect(exported.ok).toBe(true);
    await drain(scheduler);

    // Every adapter call carries a reason.
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.reason).toBeDefined();

    // queued/start/end match the adapter calls 1:1, in order.
    const starts = events.filter((e) => e.phase === "start");
    const queued = events.filter((e) => e.phase === "queued");
    const ends = events.filter((e) => e.phase === "end");
    expect(starts.map((e) => e.reason)).toEqual(calls.map((c) => c.reason));
    expect(queued).toHaveLength(calls.length);
    expect(ends).toHaveLength(calls.length);
    expect(new Set(ends.map((e) => e.requestId))).toEqual(new Set(starts.map((e) => e.requestId)));
    for (const end of ends) {
      expect(end.outcome).toBeDefined();
      expect(end.durationMs).toBeGreaterThanOrEqual(0);
    }

    const kinds = calls.map((c) => c.reason!.kind);
    expect(kinds[0]).toBe("initial");
    expect(kinds).toContain("window");
    expect(kinds).toContain("group-expand");
    expect(kinds).toContain("refresh");
    const queryChanged = calls
      .map((c) => c.reason)
      .filter(
        (r): r is Extract<FetchReason, { kind: "query-changed" }> => r?.kind === "query-changed",
      );
    expect(queryChanged.map((r) => r.facets)).toEqual(
      expect.arrayContaining([["sort"], ["filter"], ["groupBy"]]),
    );
    expect(calls.at(-1)).toEqual({ op: "exportRows", reason: { kind: "aux", op: "export" } });
    const refresh = calls.find((c) => c.reason?.kind === "refresh")!.reason;
    expect(refresh).toEqual({ kind: "refresh", mode: "reset", source: "api" });
    grid.destroy();
  });

  it("T-DG-02 dev warnings fire: no-op query change (grid) and duplicate fetch (controller)", async () => {
    const scheduler = createManualScheduler();
    const { adapter } = spyAdapter(makeRows(5_000));
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 0,
      enabled: false,
    });
    const warnings: DevWarning[] = [];
    grid.diagnostics.subscribeWarnings((w) => warnings.push(w));
    grid.start();
    await drain(scheduler);
    expect(warnings).toEqual([]);

    // A→B→A inside one frame: the query-changed fetch has the same canonical key as the last one.
    // Block cache (P3): the cached blocks of key A stay ready, so the frame also scrolls to
    // uncached blocks; otherwise the no-op change would (correctly) fetch nothing.
    grid.setViewport({ scrollTop: 32 * 3_000 });
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    grid.setFilter(undefined);
    await drain(scheduler);
    expect(warnings.map((w) => w.kind)).toEqual(["no-op-query-change"]);
    grid.destroy();

    // Duplicate: same (queryKey, scope, block) in flight at the same epoch, or resident.
    const diag = createDiagnostics();
    const dupWarnings: DevWarning[] = [];
    diag.api.subscribeWarnings((w) => dupWarnings.push(w));
    const init: TrackedRequestInit = {
      reason: { kind: "window", direction: "down" },
      queryKey: "q",
      scope: "root",
      block: 0,
      priority: "visible",
      dedupeKey: "q|root|0",
    };
    const first = trackedRequest(init);
    diag.beginRequest(first);
    diag.beginRequest(trackedRequest(init)); // in flight, same epoch
    expect(dupWarnings).toEqual([{ kind: "duplicate-fetch", queryKey: "q", block: 0 }]);
    diag.beginRequest(
      trackedRequest({ ...init, dedupeKey: "q|root|10", block: 10, resident: true }),
    );
    expect(dupWarnings).toHaveLength(2);
    // After an epoch bump the in-flight request is a previous epoch: not a duplicate.
    diag.bumpEpoch();
    const again = trackedRequest(init);
    diag.beginRequest(again);
    expect(dupWarnings).toHaveLength(2);
    // Completed ok → resident: a re-request in the same epoch is a duplicate (review fix).
    diag.endRequest(again, "ok");
    diag.beginRequest(trackedRequest(init));
    expect(dupWarnings).toHaveLength(3);
    // Evicted from the cache → a later re-request is a legitimate re-fetch.
    const block5 = { ...init, dedupeKey: "q|root|5", block: 5 };
    const r5 = trackedRequest(block5);
    diag.beginRequest(r5);
    diag.endRequest(r5, "ok");
    diag.noteEvicted("q|root|5");
    diag.beginRequest(trackedRequest(block5));
    expect(dupWarnings).toHaveLength(3);
    expect(diag.api.getCounters().refetchAfterEviction).toBeGreaterThanOrEqual(1);
  });

  it("T-DG-02 adapter-churn and rapid-rebuild detectors", () => {
    const churn = createAdapterChurnDetector();
    expect(churn(0)).toBeUndefined();
    expect(churn(400)).toEqual({ kind: "adapter-churn", swapsPerSecond: 2 });
    expect(churn(2000)).toBeUndefined();
    expect(detectRapidRebuild(100, 600)).toEqual({ kind: "rapid-rebuild", msSinceCreate: 500 });
    expect(detectRapidRebuild(100, 1100)).toBeUndefined();

    const noOp = createNoOpQueryChangeDetector();
    const qc: FetchReason = { kind: "query-changed", facets: ["filter"] };
    expect(noOp({ kind: "initial" }, "a")).toBeUndefined();
    expect(noOp(qc, "b")).toBeUndefined();
    expect(noOp(qc, "b")).toBeUndefined(); // second block of the same fetch
    expect(noOp({ kind: "query-changed", facets: ["filter"] }, "b")).toEqual({
      kind: "no-op-query-change",
      queryKey: "b",
    });

    const diag = createDiagnostics();
    const warnings: DevWarning[] = [];
    const events: (FetchDiagnostic | LifecycleDiagnostic)[] = [];
    diag.api.subscribeWarnings((w) => warnings.push(w));
    diag.api.subscribe((e) => events.push(e));
    diag.noteAdapterSwap(0);
    diag.noteAdapterSwap(10);
    diag.noteRebuild(0, 50);
    expect(warnings.map((w) => w.kind)).toEqual(["adapter-churn", "rapid-rebuild"]);
    expect(events).toEqual([
      { kind: "adapter-swapped", gridId: diag.gridId },
      { kind: "adapter-swapped", gridId: diag.gridId },
    ]);
  });

  it("T-DG-03 counters: row/group vs aux, refetchAfterEviction, staleDropped, aborted", async () => {
    const scheduler = createManualScheduler();
    const { adapter, calls } = spyAdapter(makeRows(50));
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 0,
    });
    await drain(scheduler);
    grid.refetch();
    await drain(scheduler);
    await grid.exportData({ format: "csv", scope: "all-filtered" });
    let c = grid.diagnostics.getCounters();
    expect(c.byReason.initial).toBe(1);
    expect(c.byReason.refresh).toBe(1);
    expect(c.byReason.aux).toBe(1);
    expect(c.rowAndGroupRequests).toBe(calls.filter((x) => x.op === "getRows").length);
    expect(c.auxRequests).toBe(1);
    // The refresh re-requested the block the initial load had made resident.
    expect(c.refetchAfterEviction).toBe(1);

    // A query change while a request is in flight: the old request ends aborted.
    grid.refetch();
    scheduler.tick(); // issue the refresh request
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    await drain(scheduler);
    c = grid.diagnostics.getCounters();
    expect(c.aborted + c.staleDropped).toBe(1);
    expect(c.byReason["query-changed"]).toBe(1);

    // The counters object is a snapshot.
    const snapshot = grid.diagnostics.getCounters();
    grid.refetch();
    await drain(scheduler);
    expect(snapshot.byReason.refresh).toBe(2);
    expect(grid.diagnostics.getCounters().byReason.refresh).toBe(3);
    grid.destroy();

    // Controller-level outcome accounting.
    const diag = createDiagnostics();
    const req = trackedRequest({
      reason: { kind: "initial" },
      queryKey: "q",
      scope: "root",
      block: 0,
      priority: "visible",
      dedupeKey: "k",
    });
    diag.beginRequest(req);
    diag.endRequest(req, "stale-dropped");
    const req2 = trackedRequest({ ...req, reason: { kind: "window", direction: "down" } });
    diag.beginRequest(req2);
    diag.endRequest(req2, "aborted");
    const counters = diag.api.getCounters();
    expect(counters.staleDropped).toBe(1);
    expect(counters.aborted).toBe(1);
    expect(counters.refetchAfterEviction).toBe(1);
  });

  it("T-BN-05 diagnostics overhead ≤ 0.1 ms per request (with one listener)", () => {
    const diag = createDiagnostics();
    let seen = 0;
    diag.api.subscribe(() => {
      seen += 1;
    });
    const reason: FetchReason = { kind: "window", direction: "down" };
    const N = 20_000;
    const t0 = performance.now();
    for (let i = 0; i < N; i += 1) {
      const r = trackedRequest({
        reason,
        queryKey: "q",
        scope: "root",
        block: i % 500,
        priority: "visible",
        dedupeKey: `q|${i % 500}`,
      });
      diag.beginRequest(r);
      diag.endRequest(r, "ok");
    }
    const perRequestMs = (performance.now() - t0) / N;
    expect(seen).toBe(N * 3);
    expect(perRequestMs).toBeLessThanOrEqual(0.1);
  });
});
