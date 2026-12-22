/**
 * Live controller (phase v2-01 stream d). Owns the adapter subscription, the patch queue, the
 * per-cell `lastChange` ledger and `applyPatchToCache`. Every other region it touches is reached
 * through a narrow dependency: the block cache (`cache`), the projection (`projection`), the
 * selection (`selection`) and the store notifications (`store`).
 */
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { BlockCacheView, GridContext, LiveController } from "../grid/internal/seams";
import { mergeLastChange } from "../grid/last-change";
import type { LastChange, LivePatch, PatchObserver } from "./patch";
import { createPatchQueue } from "./patch-queue";

export interface LivePatchQueueOptions {
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

/**
 * The projection writes live needs. The projection region owns `rowById`/`renderRowById`, the
 * detail expansion and the published snapshot window; until it is extracted these are routed
 * through a small facade in `create-grid.ts`.
 */
export interface LiveProjection<TRow> {
  /** A cached row changed in place: refresh `rowById` and the cached render rows. */
  updateRow(rowId: string, row: TRow): void;
  /** A row was deleted: drop its detail expansion and measured detail height. */
  onRowDeleted(rowId: string): void;
  /** A structural patch changed the cache: recompute detail runtime state from it. */
  refreshDetail(): void;
  /** Re-project and publish the visible window after a structural patch. */
  republish(): void;
}

export interface LiveControllerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  /** `true` once the grid was destroyed (queued patches are then dropped). */
  isDestroyed(): boolean;
  readonly patchQueue?: LivePatchQueueOptions | undefined;
  readonly query: {
    isGrouped(): boolean;
    rowKey(): string;
  };
  readonly cache: Pick<BlockCacheView<TRow>, "locate" | "writeRow" | "applyStructural">;
  readonly projection: LiveProjection<TRow>;
  readonly selection: { pruneDeleted(rowId: string): void };
  readonly store: {
    notifyCell(rowId: string, columnId: string): void;
    notifyRow(rowId: string): void;
  };
  /** Applies a `group-update`; false when the group is not loaded. */
  updateGroup(patch: Extract<LivePatch<TRow>, { kind: "group-update" }>): boolean;
  /** Full invalidate + refetch of the current view (grouped patches, adapter invalidations). */
  invalidate(
    reason: string,
    source: Extract<FetchReason, { kind: "invalidate" }>["source"],
  ): unknown;
  demand(reason: FetchReason): void;
}

export const createLiveController = <TRow>(
  deps: LiveControllerDeps<TRow>,
): LiveController<TRow> => {
  const { ctx, cache, projection, query, selection, store } = deps;
  const queueOptions = deps.patchQueue ?? {};

  // Transient per-(rowId, field) live-update delta ledger. Never serialized.
  const lastChangeByCell = new Map<string, LastChange>();
  const lastChangeKey = (rowId: string, field: string): string => `${rowId}|${field}`;
  const clearLastChangeForRow = (rowId: string): void => {
    const prefix = `${rowId}|`;
    for (const key of lastChangeByCell.keys()) {
      if (key.startsWith(prefix)) lastChangeByCell.delete(key);
    }
  };
  const recordChange = (key: string, previousValue: unknown, value: unknown): void => {
    const merged = mergeLastChange(lastChangeByCell.get(key), previousValue, value);
    if (merged === undefined) lastChangeByCell.delete(key);
    else lastChangeByCell.set(key, merged);
  };

  const applyPatchToCache = (patch: LivePatch<TRow>): void => {
    if (patch.kind === "group-update") {
      if (!deps.updateGroup(patch)) return;
      projection.republish();
      // A group that grew has slots to load; what is loaded is not asked again (D-3).
      deps.demand({ kind: "invalidate", source: "row", detail: patch.kind });
      return;
    }
    // Grouped views cannot be patched in place — the group tree and aggregations
    // are adapter-authoritative (ADR-0003/0007). Any live patch on a grouped view
    // is invalidate-only: drop the patch and refetch the grouped result.
    if (query.isGrouped()) {
      deps.invalidate("Live patch on a grouped view.", "grouped-row-move");
      return;
    }
    if (patch.kind === "cell-update") {
      // Patch map lookup (O(1)) and an in-place write: no copy of the block's rows array.
      let touchedRow = false;
      const located = cache.locate(patch.rowId)[0];
      const existingRow = located?.entry.rows?.[located.index];
      if (existingRow !== undefined) {
        const newRow = { ...existingRow, [patch.field]: patch.value } as TRow;
        touchedRow = cache.writeRow(patch.rowId, newRow);
        if (touchedRow) projection.updateRow(patch.rowId, newRow);
      }
      if (touchedRow) {
        recordChange(lastChangeKey(patch.rowId, patch.field), patch.previousValue, patch.value);
        store.notifyCell(patch.rowId, patch.field);
        store.notifyRow(patch.rowId);
      } else {
        ctx.events.diagnostic.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
      }
      return;
    }

    if (patch.kind === "row-update") {
      const previousRow = patch.previousRow;
      const newRow = patch.row;
      const touchedRow = cache.writeRow(patch.rowId, newRow);
      if (touchedRow) projection.updateRow(patch.rowId, newRow);
      if (!touchedRow) {
        ctx.events.diagnostic.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId: patch.rowId, patchKind: patch.kind },
        });
        return;
      }
      // Diff fields to notify per-cell subscribers only on changed fields.
      const prevRecord = previousRow as Record<string, unknown>;
      const newRecord = newRow as Record<string, unknown>;
      const keys = new Set([...Object.keys(prevRecord), ...Object.keys(newRecord)]);
      for (const key of keys) {
        if (prevRecord[key] !== newRecord[key]) {
          recordChange(lastChangeKey(patch.rowId, key), prevRecord[key], newRecord[key]);
          store.notifyCell(patch.rowId, key);
        }
      }
      store.notifyRow(patch.rowId);
      return;
    }

    // Structural patches.
    const result = cache.applyStructural(query.rowKey(), patch);
    if (patch.kind === "row-delete") {
      clearLastChangeForRow(patch.rowId);
      selection.pruneDeleted(patch.rowId);
      projection.onRowDeleted(patch.rowId);
    }
    projection.refreshDetail();
    if (result.invalidatedRangeKeys.length > 0) {
      for (const rangeKey of result.invalidatedRangeKeys) {
        ctx.events.diagnostic.emit({
          kind: "structural-patch-invalidated-range",
          details: { viewKey: query.rowKey(), rangeKey, patchKind: patch.kind },
        });
      }
      deps.demand({ kind: "invalidate", source: "row", detail: patch.kind });
    }
    store.notifyRow(patch.rowId);
    // Structural changes affect row identity and visible window — emit a snapshot update.
    projection.republish();
  };

  const patchQueue = createPatchQueue<TRow>({
    scheduler: ctx.scheduler,
    onFlush: (patches) => {
      if (deps.isDestroyed()) return;
      // Each RAF/flush is its own flash window (ADR-0003 / design §5 Phase 13 edge a):
      // the coalesced delta is first-previous vs last-value WITHIN a flush. Clear the
      // ledger before applying so getLastChange only ever reflects this flush's patches
      // and never a delta spanning earlier flush windows. (Per-(rowId,field) coalescing
      // that preserves the earliest previousValue lives in the patch queue, not here.)
      lastChangeByCell.clear();
      for (const patch of patches) applyPatchToCache(patch);
    },
    onInvalidate: (reason) => {
      if (deps.isDestroyed()) return;
      deps.invalidate(
        reason,
        reason === "patch-queue-overwhelmed" ? "patch-backpressure" : "adapter",
      );
    },
    onDiagnostic: (event) => {
      ctx.events.diagnostic.emit(event);
      if (event.kind === "patch-queue-overwhelmed") {
        ctx.events.liveBackpressure.emit({
          reason: "patch-queue-overwhelmed",
          rawCount: event.details.rawCount,
          coalescedCount: event.details.coalescedCount,
          structuralCount: event.details.structuralCount,
        });
      }
    },
    ...(queueOptions.maxQueueSize !== undefined ? { maxQueueSize: queueOptions.maxQueueSize } : {}),
    ...(queueOptions.maxQueueAge !== undefined ? { maxQueueAge: queueOptions.maxQueueAge } : {}),
    ...(queueOptions.maxStructuralPerTick !== undefined
      ? { maxStructuralPerTick: queueOptions.maxStructuralPerTick }
      : {}),
  });

  let adapterUnsubscribe: (() => void) | undefined;

  return {
    attach() {
      const currentAdapter = ctx.adapter();
      if (adapterUnsubscribe || !currentAdapter.subscribe) return;
      const observer: PatchObserver<TRow> = {
        onPatches: (patches) => {
          for (const p of patches) patchQueue.enqueue(p);
        },
        onInvalidate: (reason) => {
          patchQueue.enqueueInvalidate(reason ?? "adapter-invalidate");
        },
      };
      adapterUnsubscribe = currentAdapter.subscribe(observer);
    },
    detach() {
      adapterUnsubscribe?.();
      adapterUnsubscribe = undefined;
      patchQueue.discard();
    },
    // Asked once per mounted cell: no key is built while nothing has changed.
    lastChange: (rowId, col) =>
      lastChangeByCell.size === 0 ? undefined : lastChangeByCell.get(lastChangeKey(rowId, col)),
    flushNow: () => patchQueue.flushNow(),
    reset(kind) {
      // `refetch()` keeps the ledger: the rows are re-fetched, not replaced by a new view.
      if (kind === "refresh") return;
      lastChangeByCell.clear();
    },
    dispose() {
      lastChangeByCell.clear();
      patchQueue.dispose();
    },
  };
};
