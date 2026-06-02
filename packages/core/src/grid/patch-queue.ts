import type { Patch } from "../live/patch";
import type { Scheduler } from "./scheduler";
import type { GridDiagnosticEvent } from "./diagnostic";

export interface CreatePatchQueueOptions<TRow> {
  scheduler: Scheduler;
  onFlush: (patches: readonly Patch<TRow>[]) => void;
  onInvalidate?: (reason: string) => void;
  onDiagnostic?: (event: GridDiagnosticEvent) => void;
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

export interface PatchQueue<TRow> {
  enqueue(patch: Patch<TRow>): void;
  enqueueInvalidate(reason: string): void;
  flushNow(): void;
  dispose(): void;
}

const isStructural = <TRow>(patch: Patch<TRow>): boolean =>
  patch.kind === "row-insert" || patch.kind === "row-delete" || patch.kind === "row-move";

export const createPatchQueue = <TRow>(opts: CreatePatchQueueOptions<TRow>): PatchQueue<TRow> => {
  const {
    scheduler,
    onFlush,
    onInvalidate,
    onDiagnostic,
    maxQueueSize = 10_000,
    maxQueueAge = 1_000,
    maxStructuralPerTick = 1_000,
  } = opts;

  let patches: Patch<TRow>[] = [];
  let rawCount = 0;
  let structuralCount = 0;
  let tickStart: number | undefined;
  let pendingFlushCancel: (() => void) | undefined;
  let invalidateReason: string | undefined;
  let disposed = false;

  const resetTick = (): void => {
    patches = [];
    rawCount = 0;
    structuralCount = 0;
    tickStart = undefined;
    invalidateReason = undefined;
  };

  const flush = (): void => {
    pendingFlushCancel = undefined;
    if (disposed) return;
    if (invalidateReason !== undefined) {
      const reason = invalidateReason;
      resetTick();
      onInvalidate?.(reason);
      return;
    }
    if (patches.length === 0) {
      resetTick();
      return;
    }
    const toEmit = patches;
    resetTick();
    onFlush(toEmit);
  };

  const scheduleFlush = (): void => {
    if (pendingFlushCancel !== undefined) return;
    if (tickStart === undefined) tickStart = scheduler.now();
    pendingFlushCancel = scheduler.scheduleFrame(flush);
  };

  let backpressured = false;
  const resetBackpressureNextTick = () => {
    backpressured = false;
  };

  const checkBackpressure = (): boolean => {
    if (backpressured) return true;
    const ageOk = tickStart === undefined || scheduler.now() - tickStart < maxQueueAge;
    const overSize =
      rawCount >= maxQueueSize ||
      patches.length >= Math.floor(maxQueueSize / 2) ||
      structuralCount >= maxStructuralPerTick;
    if (overSize || !ageOk) {
      const diag: GridDiagnosticEvent = {
        kind: "patch-queue-overwhelmed",
        details: {
          rawCount,
          coalescedCount: patches.length,
          structuralCount,
        },
      };
      onDiagnostic?.(diag);
      patches = [];
      rawCount = 0;
      structuralCount = 0;
      backpressured = true;
      onInvalidate?.("patch-queue-overwhelmed");
      // Schedule a tick boundary to reset the backpressure latch so future enqueues can resume.
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = scheduler.scheduleFrame(() => {
        pendingFlushCancel = undefined;
        resetBackpressureNextTick();
        resetTick();
      });
      return true;
    }
    return false;
  };

  // Removes earlier cell-updates/row-updates for `rowId` (and optional `field`) up to but not
  // crossing a structural barrier with `rowId === barrierRowId`.
  const compactBefore = (
    rowId: string,
    options: { field?: string; alsoRowUpdate: boolean },
  ): void => {
    for (let i = patches.length - 1; i >= 0; i -= 1) {
      const p = patches[i];
      if (!p) continue;
      if (isStructural(p) && p.rowId === rowId) break;
      if (p.kind === "row-update" && p.rowId === rowId) {
        if (options.alsoRowUpdate) patches.splice(i, 1);
        else break; // row-update is a per-row barrier for cell-updates of same row+field
      } else if (p.kind === "cell-update" && p.rowId === rowId) {
        if (options.field === undefined || p.field === options.field) patches.splice(i, 1);
      }
    }
  };

  return {
    enqueue(patch) {
      if (disposed) return;
      if (invalidateReason !== undefined) return;
      rawCount += 1;
      if (tickStart === undefined) tickStart = scheduler.now();

      switch (patch.kind) {
        case "cell-update": {
          // Walk back, drop any earlier cell-update for same (rowId, field) before hitting any
          // barrier (structural patch for rowId OR row-update for rowId). The coalesced patch
          // keeps the EARLIEST previousValue so the net change of a burst is first-previous vs
          // last-value (ADR-0003 / design §5 Phase 13 edge (a)).
          let coalesced = patch;
          for (let i = patches.length - 1; i >= 0; i -= 1) {
            const p = patches[i];
            if (!p) continue;
            if (isStructural(p) && p.rowId === patch.rowId) break;
            if (p.kind === "row-update" && p.rowId === patch.rowId) break;
            if (p.kind === "cell-update" && p.rowId === patch.rowId && p.field === patch.field) {
              coalesced = { ...patch, previousValue: p.previousValue };
              patches.splice(i, 1);
              break;
            }
          }
          patches.push(coalesced);
          break;
        }
        case "row-update":
          compactBefore(patch.rowId, { alsoRowUpdate: true });
          patches.push(patch);
          break;
        case "row-delete":
          compactBefore(patch.rowId, { alsoRowUpdate: true });
          patches.push(patch);
          structuralCount += 1;
          break;
        case "row-insert":
        case "row-move":
          patches.push(patch);
          structuralCount += 1;
          break;
      }

      if (checkBackpressure()) return;
      scheduleFlush();
    },
    enqueueInvalidate(reason) {
      if (disposed) return;
      invalidateReason = reason;
      patches = [];
      rawCount = 0;
      structuralCount = 0;
      scheduleFlush();
    },
    flushNow() {
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = undefined;
      flush();
    },
    dispose() {
      disposed = true;
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = undefined;
      resetTick();
    },
  };
};
