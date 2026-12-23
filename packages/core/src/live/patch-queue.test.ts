import { describe, expect, it, vi } from "vitest";
import type { LivePatch } from "./patch";
import type { GridDiagnosticEvent } from "../grid/diagnostic";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createPatchQueue } from "./patch-queue";

interface Row {
  id: string;
  amount: number;
}

describe("createPatchQueue (coalescing within a tick)", () => {
  it("keeps latest cell-update per (rowId, field)", () => {
    const scheduler = createManualScheduler();
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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

describe("createPatchQueue (coalescing order and barriers)", () => {
  const collect = () => {
    const scheduler = createManualScheduler();
    const flushed: LivePatch<Row>[] = [];
    const q = createPatchQueue<Row>({ scheduler, onFlush: (p) => flushed.push(...p) });
    return { scheduler, flushed, q };
  };
  const cell = (rowId: string, value: number, previousValue: number): LivePatch<Row> => ({
    kind: "cell-update",
    rowId,
    field: "amount",
    value,
    previousValue,
  });

  it("moves a coalesced cell-update to the queue tail", () => {
    const { scheduler, flushed, q } = collect();
    q.enqueue(cell("a", 1, 0));
    q.enqueue(cell("b", 1, 0));
    q.enqueue(cell("a", 2, 1));
    scheduler.tick();
    expect(
      flushed.map((p) => (p.kind === "cell-update" ? [p.rowId, p.value, p.previousValue] : p)),
    ).toEqual([
      ["b", 1, 0],
      ["a", 2, 0],
    ]);
  });

  it("does not merge a cell-update into slots before a structural patch for the same row", () => {
    const { scheduler, flushed, q } = collect();
    q.enqueue(cell("a", 1, 0));
    q.enqueue({ kind: "row-move", rowId: "a", fromIndex: 0, toIndex: 3 });
    q.enqueue(cell("a", 2, 1));
    q.enqueue(cell("a", 3, 2));
    scheduler.tick();
    expect(flushed.map((p) => p.kind)).toEqual(["cell-update", "row-move", "cell-update"]);
    expect(flushed[0]).toMatchObject({ value: 1, previousValue: 0 });
    expect(flushed[2]).toMatchObject({ value: 3, previousValue: 1 });
  });

  it("a structural patch for another row is not a barrier", () => {
    const { scheduler, flushed, q } = collect();
    q.enqueue(cell("a", 1, 0));
    q.enqueue({ kind: "row-move", rowId: "b", fromIndex: 0, toIndex: 3 });
    q.enqueue(cell("a", 2, 1));
    scheduler.tick();
    expect(flushed.map((p) => p.kind)).toEqual(["row-move", "cell-update"]);
    expect(flushed[1]).toMatchObject({ value: 2, previousValue: 0 });
  });

  it("row-update is a barrier for later cell-updates and supersedes earlier ones", () => {
    const { scheduler, flushed, q } = collect();
    const row = (amount: number): Row => ({ id: "a", amount });
    q.enqueue(cell("a", 1, 0));
    q.enqueue({ kind: "row-update", rowId: "a", row: row(5), previousRow: row(1) });
    q.enqueue(cell("a", 6, 5));
    q.enqueue(cell("a", 7, 6));
    scheduler.tick();
    expect(flushed.map((p) => p.kind)).toEqual(["row-update", "cell-update"]);
    expect(flushed[1]).toMatchObject({ value: 7, previousValue: 5 });
  });

  it("row-update does not remove patches queued before a structural patch", () => {
    const { scheduler, flushed, q } = collect();
    const row = (amount: number): Row => ({ id: "a", amount });
    q.enqueue(cell("a", 1, 0));
    q.enqueue({ kind: "row-insert", rowId: "a", row: row(1), index: 0 });
    q.enqueue(cell("a", 2, 1));
    q.enqueue({ kind: "row-update", rowId: "a", row: row(3), previousRow: row(2) });
    scheduler.tick();
    expect(flushed.map((p) => p.kind)).toEqual(["cell-update", "row-insert", "row-update"]);
  });

  it("matches a reference backward-scan implementation on random patch streams", () => {
    // Reference: the original O(K^2) algorithm, kept here to pin the exact semantics.
    const isStructural = (p: LivePatch<Row>): boolean =>
      p.kind === "row-insert" || p.kind === "row-delete" || p.kind === "row-move";
    const referenceEnqueue = (queue: LivePatch<Row>[], patch: LivePatch<Row>): void => {
      /** The row as it was before the first of the changes that are taken out. */
      const compactBefore = (rowId: string, previousRow: Row): Row => {
        let before = previousRow;
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          const p = queue[i]!;
          if (isStructural(p) && "rowId" in p && p.rowId === rowId) break;
          if (p.kind === "row-update" && p.rowId === rowId) {
            before = p.previousRow;
            queue.splice(i, 1);
          } else if (p.kind === "cell-update" && p.rowId === rowId) {
            before = { ...before, [p.field]: p.previousValue };
            queue.splice(i, 1);
          }
        }
        return before;
      };
      if (patch.kind === "cell-update") {
        let coalesced: LivePatch<Row> = patch;
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          const p = queue[i]!;
          if (isStructural(p) && "rowId" in p && p.rowId === patch.rowId) break;
          if (p.kind === "row-update" && p.rowId === patch.rowId) break;
          if (p.kind === "cell-update" && p.rowId === patch.rowId && p.field === patch.field) {
            coalesced = { ...patch, previousValue: p.previousValue };
            queue.splice(i, 1);
            break;
          }
        }
        queue.push(coalesced);
      } else if (patch.kind === "row-update") {
        queue.push({ ...patch, previousRow: compactBefore(patch.rowId, patch.previousRow) });
      } else if (patch.kind === "row-delete") {
        compactBefore(patch.rowId, patch.row);
        queue.push(patch);
      } else {
        queue.push(patch);
      }
    };

    let seed = 12345;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const rowIds = ["a", "b", "c"];
    for (let round = 0; round < 200; round += 1) {
      const { scheduler, flushed, q } = collect();
      const expected: LivePatch<Row>[] = [];
      const length = 1 + random(40);
      for (let i = 0; i < length; i += 1) {
        const rowId = rowIds[random(rowIds.length)]!;
        const r: Row = { id: rowId, amount: i };
        const roll = random(10);
        const patch: LivePatch<Row> =
          roll < 6
            ? {
                kind: "cell-update",
                rowId,
                field: random(2) ? "amount" : "id",
                value: i,
                previousValue: i - 1,
              }
            : roll < 7
              ? { kind: "row-update", rowId, row: r, previousRow: { ...r, amount: i - 1 } }
              : roll < 8
                ? { kind: "row-delete", rowId, row: r, index: i }
                : roll < 9
                  ? { kind: "row-insert", rowId, row: r, index: i }
                  : { kind: "row-move", rowId, fromIndex: i, toIndex: i + 1 };
        referenceEnqueue(expected, patch);
        q.enqueue(patch);
      }
      scheduler.tick();
      expect(flushed).toEqual(expected);
    }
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

describe("createPatchQueue (the pause after too much)", () => {
  const paused = () => {
    const scheduler = createManualScheduler();
    const flushed: LivePatch<Row>[] = [];
    const onInvalidate = vi.fn();
    const q = createPatchQueue<Row>({
      scheduler,
      onFlush: (p) => flushed.push(...p),
      onInvalidate,
      maxQueueSize: 4, // two rows that changed are too many
    });
    const add = (rowId: string): void =>
      q.enqueue({ kind: "cell-update", rowId, field: "amount", value: 1, previousValue: 0 });
    add("a");
    add("b");
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    add("c"); // the read that is on its way brings it
    return { q, add, flushed, onInvalidate, scheduler };
  };

  it.each(["frame", "flushNow", "discard"] as const)("T-LV-70 ends with %s", (how) => {
    const { q, add, flushed, onInvalidate, scheduler } = paused();
    if (how === "frame") scheduler.tick();
    else q[how]();
    expect(flushed).toEqual([]);
    add("d");
    scheduler.tick();
    expect(flushed.map((p) => "rowId" in p && p.rowId)).toEqual(["d"]);
    expect(onInvalidate).toHaveBeenCalledTimes(1);
  });
});

describe("createPatchQueue (invalidate co-emit precedence)", () => {
  it("drops all queued patches in the tick when enqueueInvalidate is called", () => {
    const scheduler = createManualScheduler();
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
    const flushed: LivePatch<Row>[] = [];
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
