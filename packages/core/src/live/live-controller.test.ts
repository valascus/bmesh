import { describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { createDiagnostics } from "../diagnostics/diagnostics";
import { createGridEventChannels } from "../grid/internal/events";
import type { GridContext } from "../grid/internal/seams";
import { createManualScheduler } from "../testing/manual-scheduler";
import { namedBy, queryNames } from "./names-field";
import { createLiveController, type LiveControllerDeps } from "./live-controller";
import type { Patch, PatchObserver } from "./patch";

interface Row {
  id: string;
  amount: number;
}

/** A one-block view: `size` rows `r0..r{size-1}` cached under the view key `view`. */
const setup = (size = 8, patchQueue: LiveControllerDeps<Row>["patchQueue"] = {}) => {
  const scheduler = createManualScheduler();
  let observer: PatchObserver<Row> | undefined;
  let unsubscribed = 0;
  const adapter = {
    capabilities: {},
    columns: [],
    getRows: () => Promise.reject(new Error("unused")),
    subscribe(o: PatchObserver<Row>) {
      observer = o;
      return () => {
        unsubscribed += 1;
        observer = undefined;
      };
    },
  } as unknown as Adapter<Row>;
  const events = createGridEventChannels<Row>();
  const ctx = {
    adapter: () => adapter,
    capabilities: () => adapter.capabilities,
    schema: () => adapter.columns,
    getRowId: (r: Row) => r.id,
    scheduler,
    diagnostics: createDiagnostics(),
    events,
    isLive: () => true,
    named: (patch) =>
      namedBy(
        patch,
        queryNames<Row>(grouped ? { groupBy: [{ field: "amount" }] } : {}, []),
        (rowId) => rows.find((r) => r.id === rowId),
      ),
  } as GridContext<Row>;

  const rows: Row[] = Array.from({ length: size }, (_, i) => ({ id: `r${i}`, amount: i }));
  let forEachCalls = 0;
  const updated: string[] = [];
  const notifiedCells: string[] = [];
  const invalidate = vi.fn();
  let grouped = false;

  const live = createLiveController<Row>({
    ctx,
    isDestroyed: () => false,
    patchQueue,
    query: { isGrouped: () => grouped, rowKey: () => "view" },
    fetch: {
      // The patch map (b2): one lookup per coalesced cell application.
      patchRow({ rowId }, patch) {
        forEachCalls += 1;
        const index = rows.findIndex((r) => r.id === rowId);
        if (index === -1) return { row: undefined, awaited: false };
        updated.push(rowId);
        return { row: (rows[index] = patch(rows[index]!)), awaited: false };
      },
      patchGroup: () => {},
      applyStructural: () => ({ invalidatedRangeKeys: [] }),
      outdateViews: () => {},
    },
    projection: {
      onRowDeleted: () => {},
      republish: () => {},
      patchRow: () => undefined,
      hasRow: () => true,
    },
    notePatch: () => {},
    updateGroup: () => false,
    store: {
      notifyCell: (id, col) => void notifiedCells.push(`${id}|${col}`),
      notifyRow: () => {},
    },
    invalidate,
    countsStale: () => {},
    announced: () => {},
    demand: () => {},
    whenClosed: (_, run) => run(),
  });
  return {
    live,
    scheduler,
    emit: (patches: readonly Patch<Row>[]) => observer?.onPatches?.(patches),
    emitInvalidate: (reason?: string) => observer?.onInvalidate?.(reason),
    isAttached: () => observer !== undefined,
    unsubscribed: () => unsubscribed,
    forEachCalls: () => forEachCalls,
    updated,
    notifiedCells,
    invalidate,
    setGrouped: (g: boolean) => void (grouped = g),
  };
};

const cellPatch = (rowId: string, value: number, previousValue = 0): Patch<Row> => ({
  kind: "cell-update",
  rowId,
  field: "amount" as never,
  value,
  previousValue,
});

describe("createLiveController", () => {
  it("attaches once, detaches and discards queued patches", () => {
    const h = setup();
    h.live.attach();
    h.live.attach();
    expect(h.isAttached()).toBe(true);
    h.emit([cellPatch("r1", 10)]);
    h.live.detach();
    expect(h.unsubscribed()).toBe(1);
    expect(h.isAttached()).toBe(false);
    h.scheduler.tick();
    expect(h.updated).toEqual([]);
  });

  it("applies a flush to the cache, records the delta and notifies the cell", () => {
    const h = setup();
    h.live.attach();
    h.emit([cellPatch("r1", 5, 1), cellPatch("r1", 9, 5)]);
    h.scheduler.tick();
    expect(h.updated).toEqual(["r1"]);
    expect(h.notifiedCells).toEqual(["r1|amount"]);
    expect(h.live.lastChange("r1", "amount")).toMatchObject({
      previousValue: 1,
      value: 9,
      direction: "up",
    });
  });

  it("keeps the ledger to a single flush window and clears it on reset (but not refresh)", () => {
    const h = setup();
    h.live.attach();
    h.emit([cellPatch("r1", 5, 1)]);
    h.scheduler.tick();
    h.live.reset("refresh");
    expect(h.live.lastChange("r1", "amount")).toBeDefined();
    h.emit([cellPatch("r2", 7, 2)]);
    h.scheduler.tick();
    expect(h.live.lastChange("r1", "amount")).toBeUndefined();
    expect(h.live.lastChange("r2", "amount")).toBeDefined();
    h.live.reset("invalidate");
    expect(h.live.lastChange("r2", "amount")).toBeUndefined();
  });

  it("a value patch on a grouped view changes the row and reads the groups again", () => {
    const h = setup();
    h.setGrouped(true);
    h.live.attach();
    h.emit([cellPatch("r1", 5, 1)]);
    h.scheduler.tick();
    expect(h.invalidate).toHaveBeenCalledWith("amount (groupBy)", "grouped-row-move", true);
    expect(h.updated).toEqual(["r1"]);
  });

  it("an adapter invalidation reaches invalidate with source 'adapter'", () => {
    const h = setup();
    h.live.attach();
    h.emitInvalidate("server says so");
    h.scheduler.tick();
    expect(h.invalidate).toHaveBeenCalledWith("server says so", "adapter", false);
  });

  it("flushNow drains the queue synchronously", () => {
    const h = setup();
    h.live.attach();
    h.emit([cellPatch("r3", 1)]);
    h.live.flushNow();
    expect(h.updated).toEqual(["r3"]);
  });
});

describe("T-BN-03 live patch coalescing", () => {
  const BIG = { maxQueueSize: 1_000_000 };

  it("coalesces repeated updates of one cell into a single cache application", () => {
    const h = setup(8, BIG);
    h.live.attach();
    for (let i = 0; i < 5_000; i += 1) h.emit([cellPatch("r1", i, i - 1)]);
    h.scheduler.tick();
    expect(h.forEachCalls()).toBe(1);
    expect(h.updated).toEqual(["r1"]);
    expect(h.live.lastChange("r1", "amount")).toMatchObject({ value: 4_999 });
  });

  it("enqueue cost is O(1): 5k and 50k enqueues scale linearly", () => {
    const run = (n: number): number => {
      const h = setup(8, BIG);
      h.live.attach();
      // 8 distinct cells: heavy coalescing per cell, constant slot count.
      const batch: Patch<Row>[] = [];
      for (let i = 0; i < n; i += 1) batch.push(cellPatch(`r${i % 8}`, i, i - 1));
      const start = performance.now();
      for (const patch of batch) h.emit([patch]);
      const elapsed = performance.now() - start;
      h.scheduler.tick();
      expect(h.forEachCalls()).toBe(8);
      return elapsed;
    };
    // Warm the JIT, then take the best of three runs per size to damp scheduler noise.
    run(5_000);
    const best = (n: number): number => Math.min(run(n), run(n), run(n));
    const small = Math.max(best(5_000), 0.05);
    const large = best(50_000);
    // Linear: ratio ~10. Quadratic would be ~100. The bound leaves room for noise.
    expect(large / small).toBeLessThan(40);
  });
});
