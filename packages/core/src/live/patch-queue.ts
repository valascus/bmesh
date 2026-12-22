import type { LivePatch } from "./patch";
import type { Scheduler } from "../grid/scheduler";
import type { GridDiagnosticEvent } from "../grid/diagnostic";

export interface CreatePatchQueueOptions<TRow> {
  scheduler: Scheduler;
  onFlush: (patches: readonly LivePatch<TRow>[]) => void;
  onInvalidate?: (reason: string) => void;
  onDiagnostic?: (event: GridDiagnosticEvent) => void;
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

export interface PatchQueue<TRow> {
  enqueue(patch: LivePatch<TRow>): void;
  enqueueInvalidate(reason: string): void;
  flushNow(): void;
  /** Drop every queued patch and cancel the pending flush; the queue stays usable (grid stop/setAdapter). */
  discard(): void;
  dispose(): void;
}

/**
 * Per-row coalescing state for the patches queued since the row's last structural patch. Slot
 * numbers index into the queue's slot array; they stay stable because removals leave tombstones.
 */
interface RowCoalesceState {
  /** field -> slot of the live cell-update queued after the row's last barrier. */
  cells: Map<string, number> | undefined;
  /** slot of the live row-update queued after the row's last structural patch, or -1. */
  rowUpdate: number;
}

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

  // Queued patches in arrival order. Coalesced-away patches leave an `undefined` tombstone so
  // that slot indices held in `rowStates` stay valid; tombstones are dropped at flush.
  let slots: (LivePatch<TRow> | undefined)[] = [];
  let liveCount = 0;
  let rowStates = new Map<string, RowCoalesceState>();
  let rawCount = 0;
  let structuralCount = 0;
  let tickStart: number | undefined;
  let pendingFlushCancel: (() => void) | undefined;
  let invalidateReason: string | undefined;
  let disposed = false;

  const clearQueue = (): void => {
    slots = [];
    liveCount = 0;
    rowStates = new Map();
  };

  const resetTick = (): void => {
    clearQueue();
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
    if (liveCount === 0) {
      resetTick();
      return;
    }
    const toEmit = slots.filter((p): p is LivePatch<TRow> => p !== undefined);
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
      liveCount >= Math.floor(maxQueueSize / 2) ||
      structuralCount >= maxStructuralPerTick;
    if (overSize || !ageOk) {
      const diag: GridDiagnosticEvent = {
        kind: "patch-queue-overwhelmed",
        details: {
          rawCount,
          coalescedCount: liveCount,
          structuralCount,
        },
      };
      onDiagnostic?.(diag);
      clearQueue();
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

  const pushPatch = (patch: LivePatch<TRow>): number => {
    slots.push(patch);
    liveCount += 1;
    return slots.length - 1;
  };

  const removeSlot = (slot: number): void => {
    slots[slot] = undefined;
    liveCount -= 1;
  };

  const rowState = (rowId: string): RowCoalesceState => {
    let state = rowStates.get(rowId);
    if (state === undefined) {
      state = { cells: undefined, rowUpdate: -1 };
      rowStates.set(rowId, state);
    }
    return state;
  };

  // Removes the row's earlier cell-updates and row-update, stopping at the row's last structural
  // patch (those older patches are frozen: nothing after a structural barrier may touch them).
  const compactRow = (state: RowCoalesceState): void => {
    if (state.cells !== undefined) {
      for (const slot of state.cells.values()) removeSlot(slot);
      state.cells = undefined;
    }
    if (state.rowUpdate !== -1) {
      removeSlot(state.rowUpdate);
      state.rowUpdate = -1;
    }
  };

  // A structural patch freezes everything queued before it for this row.
  const pushStructural = (patch: LivePatch<TRow> & { rowId: string }): void => {
    pushPatch(patch);
    structuralCount += 1;
    const state = rowState(patch.rowId);
    state.cells = undefined;
    state.rowUpdate = -1;
  };

  return {
    enqueue(patch) {
      if (disposed) return;
      if (invalidateReason !== undefined) return;
      rawCount += 1;
      if (tickStart === undefined) tickStart = scheduler.now();

      switch (patch.kind) {
        case "cell-update": {
          // Merge into the earlier cell-update for the same (rowId, field) unless a barrier
          // (structural patch for rowId OR row-update for rowId) was queued after it; barriers
          // reset the row's `cells` map, so a map hit is always a mergeable patch. The coalesced
          // patch keeps the EARLIEST previousValue so the net change of a burst is first-previous
          // vs last-value (ADR-0003 / design §5 Phase 13 edge (a)), and moves to the queue tail.
          const state = rowState(patch.rowId);
          const cells = (state.cells ??= new Map());
          const previousSlot = cells.get(patch.field);
          let coalesced = patch;
          if (previousSlot !== undefined) {
            const previous = slots[previousSlot];
            if (previous?.kind === "cell-update") {
              coalesced = { ...patch, previousValue: previous.previousValue };
            }
            removeSlot(previousSlot);
          }
          cells.set(patch.field, pushPatch(coalesced));
          break;
        }
        case "row-update": {
          const state = rowState(patch.rowId);
          compactRow(state);
          state.rowUpdate = pushPatch(patch);
          break;
        }
        case "row-delete":
          compactRow(rowState(patch.rowId));
          pushStructural(patch);
          break;
        case "group-update":
          pushPatch(patch);
          break;
        case "row-insert":
        case "row-move":
          pushStructural(patch);
          break;
      }

      if (checkBackpressure()) return;
      scheduleFlush();
    },
    enqueueInvalidate(reason) {
      if (disposed) return;
      invalidateReason = reason;
      clearQueue();
      rawCount = 0;
      structuralCount = 0;
      scheduleFlush();
    },
    flushNow() {
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = undefined;
      flush();
    },
    discard() {
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = undefined;
      resetTick();
    },
    dispose() {
      disposed = true;
      if (pendingFlushCancel) pendingFlushCancel();
      pendingFlushCancel = undefined;
      resetTick();
    },
  };
};
