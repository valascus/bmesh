import { describe, expect, it, vi } from "vitest";
import type { Patch } from "../live/patch";
import type { GridDiagnosticEvent } from "./diagnostic";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createPatchQueue } from "./patch-queue";

interface Row {
  id: string;
  amount: number;
}

describe("createPatchQueue (coalescing within a tick)", () => {
  it("keeps latest cell-update per (rowId, field)", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 2, previousValue: 1 });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]).toMatchObject({
      kind: "cell-update",
      rowId: "r1",
      field: "amount",
      value: 2,
    });
  });

  it("coalescing preserves the EARLIEST previousValue (net change = first-previous vs last-value)", () => {
    // ADR-0003 / design §5 Phase 13 edge a: a burst of cell-updates for the same
    // (rowId, field) coalesces to a single patch whose previousValue is the FIRST
    // patch's previousValue and whose value is the LAST patch's value.
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 10, previousValue: 1 });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 20, previousValue: 10 });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 30, previousValue: 20 });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]).toMatchObject({
      kind: "cell-update",
      rowId: "r1",
      field: "amount",
      previousValue: 1,
      value: 30,
    });
  });

  it("does not coalesce cell-updates for different fields", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "id", value: "x", previousValue: "y" });
    scheduler.tick();
    expect(flushed.length).toBe(2);
  });

  it("later row-update supersedes earlier cell-updates for the same row", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({
      kind: "row-update",
      rowId: "r1",
      row: { id: "r1", amount: 99 },
      previousRow: { id: "r1", amount: 0 },
    });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]?.kind).toBe("row-update");
  });

  it("row-delete drops queued non-structural patches for the same row", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "row-delete", rowId: "r1", row: { id: "r1", amount: 0 }, index: 0 });
    scheduler.tick();
    expect(flushed.length).toBe(1);
    expect(flushed[0]?.kind).toBe("row-delete");
  });

  it("structural patches preserve emission order; no net-no-op optimization", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "row-insert", rowId: "r1", row: { id: "r1", amount: 1 }, index: 5 });
    q.enqueue({ kind: "row-delete", rowId: "r1", row: { id: "r1", amount: 1 }, index: 5 });
    scheduler.tick();
    expect(flushed.length).toBe(2);
    expect(flushed[0]?.kind).toBe("row-insert");
    expect(flushed[1]?.kind).toBe("row-delete");
  });

  it("structural patches act as ordering barriers", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "row-insert", rowId: "r2", row: { id: "r2", amount: 5 }, index: 0 });
    q.enqueue({ kind: "cell-update", rowId: "r2", field: "amount", value: 7, previousValue: 5 });
    scheduler.tick();
    expect(flushed.length).toBe(2);
    expect(flushed[0]?.kind).toBe("row-insert");
    expect(flushed[1]?.kind).toBe("cell-update");
  });
});

describe("createPatchQueue (backpressure)", () => {
  it("triggers internal invalidate and emits diagnostic when maxQueueSize is exceeded", () => {
    const scheduler = createManualScheduler();
    const onInvalidate = vi.fn();
    const diagnostics: GridDiagnosticEvent[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: () => {},
      onInvalidate,
      onDiagnostic: (e) => diagnostics.push(e),
      maxQueueSize: 4,
    });
    for (let i = 0; i < 5; i += 1) {
      q.enqueue({
        kind: "cell-update",
        rowId: `r${i}`,
        field: "amount",
        value: i,
        previousValue: 0,
      });
    }
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    expect(onInvalidate).toHaveBeenCalledWith("patch-queue-overwhelmed");
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0]?.kind).toBe("patch-queue-overwhelmed");
  });

  it("triggers internal invalidate when the queue age exceeds maxQueueAge (max-lag threshold)", () => {
    const scheduler = createManualScheduler();
    const onInvalidate = vi.fn();
    const diagnostics: GridDiagnosticEvent[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: () => {},
      onInvalidate,
      onDiagnostic: (e) => diagnostics.push(e),
      maxQueueAge: 100,
    });
    // First enqueue stamps tickStart at virtualNow=0; well under the threshold.
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    expect(onInvalidate).not.toHaveBeenCalled();
    // Advance virtual time past the max-lag threshold, then enqueue again.
    scheduler.advance(150);
    q.enqueue({ kind: "cell-update", rowId: "r2", field: "amount", value: 2, previousValue: 0 });
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    expect(onInvalidate).toHaveBeenCalledWith("patch-queue-overwhelmed");
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0]?.kind).toBe("patch-queue-overwhelmed");
  });

  it("does not invalidate while the queue age stays under maxQueueAge", () => {
    const scheduler = createManualScheduler();
    const onInvalidate = vi.fn();
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: () => {},
      onInvalidate,
      maxQueueAge: 100,
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    scheduler.advance(50);
    q.enqueue({ kind: "cell-update", rowId: "r2", field: "amount", value: 2, previousValue: 0 });
    expect(onInvalidate).not.toHaveBeenCalled();
  });

  it("triggers internal invalidate when maxStructuralPerTick is exceeded", () => {
    const scheduler = createManualScheduler();
    const onInvalidate = vi.fn();
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: () => {},
      onInvalidate,
      maxStructuralPerTick: 2,
    });
    for (let i = 0; i < 3; i += 1) {
      q.enqueue({
        kind: "row-insert",
        rowId: `r${i}`,
        row: { id: `r${i}`, amount: i },
        index: i,
      });
    }
    expect(onInvalidate).toHaveBeenCalledTimes(1);
  });
});

describe("createPatchQueue (invalidate co-emit precedence)", () => {
  it("drops all queued patches in the tick when enqueueInvalidate is called", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const onInvalidate = vi.fn();
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
      onInvalidate,
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.enqueue({ kind: "row-insert", rowId: "r2", row: { id: "r2", amount: 0 }, index: 0 });
    q.enqueueInvalidate("server-says-so");
    scheduler.tick();
    expect(flushed.length).toBe(0);
    expect(onInvalidate).toHaveBeenCalledWith("server-says-so");
  });

  it("ignores enqueues after enqueueInvalidate within the same tick", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const onInvalidate = vi.fn();
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
      onInvalidate,
    });
    q.enqueueInvalidate("first");
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    scheduler.tick();
    expect(flushed.length).toBe(0);
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    expect(onInvalidate).toHaveBeenCalledWith("first");
  });
});

describe("createPatchQueue (dispose)", () => {
  it("dispose cancels pending flush", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.dispose();
    scheduler.tick();
    expect(flushed.length).toBe(0);
  });
});

describe("createPatchQueue (flushNow)", () => {
  it("flushes the queued patches immediately", () => {
    const scheduler = createManualScheduler();
    const flushed: Patch<Row>[] = [];
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
    });
    q.enqueue({ kind: "cell-update", rowId: "r1", field: "amount", value: 1, previousValue: 0 });
    q.flushNow();
    expect(flushed.length).toBe(1);
    // Subsequent tick must not double-flush.
    scheduler.tick();
    expect(flushed.length).toBe(1);
  });
});
