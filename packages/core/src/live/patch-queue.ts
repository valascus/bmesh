import type { ValuePatch } from "./names-field";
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
 *
 * Of one row, what was queued after its last structural patch: the slot of each field's cell-update
 * and, without a field, that of the row-update.
 */
type RowSlots = Map<string | undefined, number>;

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
  // that slot indices held in `rowSlots` stay valid; tombstones are dropped at flush.
  let slots: (LivePatch<TRow> | undefined)[] = [];
  let liveCount = 0;
  let rowSlots = new Map<string, RowSlots>();
  let rawCount = 0;
  let structuralCount = 0;
  let tickStart: number | undefined;
  let pendingFlushCancel: (() => void) | undefined;
  let invalidateReason: string | undefined;
  let disposed = false;

  const clearQueue = (): void => {
    slots = [];
    liveCount = 0;
    rowSlots = new Map();
    rawCount = 0;
    structuralCount = 0;
  };

  /**
   * Too much came: all is read again, and until the next frame nothing is queued, since that request
   * goes out no earlier. It ends with the frame, or with whatever takes the place of that frame.
   */
  let backpressured = false;

  const cancelFlush = (): void => {
    pendingFlushCancel?.();
    pendingFlushCancel = undefined;
    backpressured = false;
  };

  const resetTick = (): void => {
    clearQueue();
    tickStart = undefined;
    invalidateReason = undefined;
  };

  const flush = (): void => {
    pendingFlushCancel = undefined;
    backpressured = false;
    if (disposed) return;
    const reason = invalidateReason;
    const toEmit = slots.filter((p): p is LivePatch<TRow> => p !== undefined);
    resetTick();
    if (reason !== undefined) onInvalidate?.(reason);
    else if (toEmit.length > 0) onFlush(toEmit);
  };

  const scheduleFlush = (): void => {
    if (pendingFlushCancel !== undefined) return;
    tickStart ??= scheduler.now();
    pendingFlushCancel = scheduler.scheduleFrame(flush);
  };

  const checkBackpressure = (): boolean => {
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
      cancelFlush();
      scheduleFlush();
      backpressured = true;
      onInvalidate?.("patch-queue-overwhelmed");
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

  // Removes the row's earlier cell-updates and row-update, stopping at the row's last structural
  // patch (those older patches are frozen: nothing after a structural barrier may touch them).
  const compactRow = (rowId: string): void => {
    rowSlots.get(rowId)?.forEach(removeSlot);
    rowSlots.delete(rowId);
  };

  // A structural patch freezes everything queued before it for this row.
  const pushStructural = (patch: LivePatch<TRow> & { rowId: string }): void => {
    pushPatch(patch);
    structuralCount += 1;
    rowSlots.delete(patch.rowId);
  };

  return {
    enqueue(patch) {
      if (disposed || backpressured || invalidateReason !== undefined) return;
      rawCount += 1;

      switch (patch.kind) {
        case "cell-update": {
          // Merge into the earlier cell-update for the same (rowId, field) unless a barrier
          // (structural patch for rowId OR row-update for rowId) was queued after it; barriers
          // drop the row's slots, so a hit is always a mergeable patch. The coalesced
          // patch keeps the EARLIEST previousValue so the net change of a burst is first-previous
          // vs last-value (ADR-0003 / design §5 Phase 13 edge (a)), and moves to the queue tail.
          const own: RowSlots = rowSlots.get(patch.rowId) ?? new Map();
          const previousSlot = own.get(patch.field);
          let coalesced = patch;
          if (previousSlot !== undefined) {
            const previous = slots[previousSlot];
            if (previous?.kind === "cell-update") {
              coalesced = { ...patch, previousValue: previous.previousValue };
            }
            removeSlot(previousSlot);
          }
          rowSlots.set(patch.rowId, own.set(patch.field, pushPatch(coalesced)));
          break;
        }
        case "row-update": {
          // Like a cell: the last row, with what was there before the first of the changes. A change that
          // one of them made and the last does not name would be lost otherwise.
          let before = {};
          rowSlots.get(patch.rowId)?.forEach((slot) => {
            const own = slots[slot] as ValuePatch<TRow>;
            const was =
              own.kind === "row-update" ? own.previousRow : { [own.field]: own.previousValue };
            before = { ...was, ...before };
          });
          compactRow(patch.rowId);
          const whole = { ...patch, previousRow: { ...patch.previousRow, ...before } };
          rowSlots.set(patch.rowId, new Map([[undefined, pushPatch(whole)]]));
          break;
        }
        case "row-delete":
          compactRow(patch.rowId);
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
      scheduleFlush();
    },
    flushNow() {
      cancelFlush();
      flush();
    },
    discard() {
      cancelFlush();
      resetTick();
    },
    dispose() {
      disposed = true;
      cancelFlush();
      resetTick();
    },
  };
};
