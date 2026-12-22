/**
 * Live controller (phase v2-01 stream d). Owns the adapter subscription, the patch queue, the
 * per-cell `lastChange` ledger and `applyPatchToCache`. Every other region it touches is reached
 * through a narrow dependency: the loaded rows (`fetch`), the projection (`projection`), the rows
 * kept outside the cache (`notePatch`) and the store notifications (`store`).
 */
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchScheduler, GridContext, LiveController } from "../grid/internal/seams";
import { mergeLastChange } from "../grid/last-change";
import type { LastChange, LivePatch, PatchObserver } from "./patch";
import { contradicts } from "./patch-check";
import { createPatchQueue } from "./patch-queue";

declare const process: { readonly env: Record<string, string | undefined> };

export interface LivePatchQueueOptions {
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

/** What live patches ask of the projection. */
export interface LiveProjection {
  /** A row was deleted: drop its detail expansion and measured detail height. */
  onRowDeleted(rowId: string): void;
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
  readonly fetch: Pick<FetchScheduler<TRow>, "patchRow" | "applyStructural" | "outdateViews"> &
    Partial<Pick<FetchScheduler<TRow>, "cache">>;
  readonly projection: LiveProjection;
  /** Rows kept outside the cache (selected ids, the open row): every patch reaches them. */
  notePatch(patch: LivePatch<TRow>): void;
  /**
   * The adapter has just said something, before the queue; without a patch anything may be different.
   * What `waits` is said again when it is applied: until then only what is being read depends on it.
   */
  announced(patch?: LivePatch<TRow>, waits?: boolean): void;
  readonly store: {
    notifyCell(rowId: string, columnId: string): void;
    notifyRow(rowId: string): void;
  };
  /** A value patch changed a loaded row. */
  readonly rowPatched?: ((rowId: string, row: TRow) => void) | undefined;
  /** Applies a `group-update`; false when the group is not loaded. */
  updateGroup(patch: Extract<LivePatch<TRow>, { kind: "group-update" }>): boolean;
  /** Full invalidate + refetch of the current view (grouped patches, adapter invalidations). */
  invalidate(
    reason: string,
    source: Extract<FetchReason, { kind: "invalidate" }>["source"],
  ): unknown;
  /** An invalidate that needs no request of its own: what was counted before it is out of date. */
  countsStale(): void;
  demand(reason: FetchReason): void;
}

const isValuePatch = <TRow>(
  patch: LivePatch<TRow>,
): patch is Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" }> =>
  patch.kind === "cell-update" || patch.kind === "row-update";

export const createLiveController = <TRow>(
  deps: LiveControllerDeps<TRow>,
): LiveController<TRow> => {
  const { ctx, fetch, projection, query, store } = deps;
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
  const forgetRow = (rowId: string): void => {
    clearLastChangeForRow(rowId);
    projection.onRowDeleted(rowId);
  };
  const recordChange = (key: string, previousValue: unknown, value: unknown): void => {
    const merged = mergeLastChange(lastChangeByCell.get(key), previousValue, value);
    if (merged === undefined) lastChangeByCell.delete(key);
    else lastChangeByCell.set(key, merged);
  };

  /** In development: patches that break the contract of `Patch`. */
  const report = (patches: readonly LivePatch<TRow>[], onlyIfTheyWait = false): void => {
    if (typeof process === "undefined") return;
    // An `if` of its own: a bundler drops the check with it.
    if (process.env.NODE_ENV !== "production") {
      const { deferred } = ctx;
      if (query.isGrouped() || (onlyIfTheyWait && !deferred?.waits())) return;
      const placeOf = (rowId: string) => {
        const at = fetch.cache?.locate(rowId).at(-1);
        if (!at) return undefined;
        const { block, index } = at;
        const place = block.start + index;
        const now = deferred?.placeNow(rowId, place, block) ?? place;
        return now < 0 ? undefined : { place: now, block };
      };
      if (!contradicts(patches, placeOf)) return;
      const message =
        "Live patches contradict each other: an index refers to the list after the patches before it, and a row that only shifts is not a move.";
      ctx.diagnostics.warn({ kind: "contradicting-patches", message });
    }
  };

  /** The query changed while patches were queued: their positions are those of the old view. */
  let positionsLost = false;

  const applyPatchToCache = (patch: LivePatch<TRow>): void => {
    const isValue = isValuePatch(patch);
    // A row that comes or goes is noted once the rows of a flat view and their count have changed.
    const inPlace =
      !isValue && !positionsLost && patch.kind !== "group-update" && !query.isGrouped();
    if (!inPlace) deps.notePatch(patch);
    if (positionsLost && !isValue) {
      // The new view is asked for after this patch; only what is cached may be out of date.
      fetch.outdateViews();
      if (patch.kind === "row-delete") forgetRow(patch.rowId);
      return;
    }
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
      fetch.outdateViews(); // the flat rows kept for an undone groupBy
      if (positionsLost) return;
      deps.invalidate("Live patch on a grouped view.", "grouped-row-move");
      return;
    }
    if (patch.kind === "cell-update" || patch.kind === "row-update") {
      const { rowId } = patch;
      const { row, awaited } = fetch.patchRow(patch, (before) =>
        patch.kind === "row-update"
          ? patch.row
          : ({ ...before, [patch.field]: patch.value } as TRow),
      );
      if (row === undefined) {
        if (awaited) return;
        ctx.events.diagnostic.emit({
          kind: "patch-dropped-unknown-row",
          details: { rowId, patchKind: patch.kind },
        });
        return;
      }
      if (patch.kind === "cell-update") {
        recordChange(lastChangeKey(rowId, patch.field), patch.previousValue, patch.value);
        store.notifyCell(rowId, patch.field);
      } else {
        // Diff fields to notify per-cell subscribers only on changed fields.
        const before = patch.previousRow as Record<string, unknown>;
        const after = patch.row as Record<string, unknown>;
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (before[key] === after[key]) continue;
          recordChange(lastChangeKey(rowId, key), before[key], after[key]);
          store.notifyCell(rowId, key);
        }
      }
      store.notifyRow(rowId);
      deps.rowPatched?.(rowId, row);
      return;
    }

    // Structural patches.
    const result = fetch.applyStructural(patch);
    deps.notePatch(patch);
    if (patch.kind === "row-delete") forgetRow(patch.rowId);
    for (const rangeKey of result.invalidatedRangeKeys) {
      ctx.events.diagnostic.emit({
        kind: "structural-patch-invalidated-range",
        details: { viewKey: query.rowKey(), rangeKey, patchKind: patch.kind },
      });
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
      report(patches);
      lastChangeByCell.clear();
      for (const patch of patches) applyPatchToCache(patch);
    },
    onInvalidate: (reason) => {
      if (deps.isDestroyed()) return;
      if (positionsLost) {
        fetch.outdateViews(); // the new view is read from the start anyway
        deps.countsStale();
        return;
      }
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
      ctx.deferred?.start();
      if (adapterUnsubscribe || !currentAdapter.subscribe) return;
      const observer: PatchObserver<TRow> = {
        onPatches: (patches) => {
          report(patches, true);
          const waits = ctx.deferred?.patches(patches);
          for (const p of patches) {
            deps.announced(p, waits);
            if (waits) continue;
            // At once, and again from the queue (an older answer may land before): an invalidate or a
            // stop drops the queue, and the rows kept outside the view may not be read again.
            if (isValuePatch(p)) deps.notePatch(p);
            patchQueue.enqueue(p);
          }
        },
        onInvalidate: (reason) => {
          const waits = ctx.deferred?.invalidated();
          deps.announced(undefined, waits);
          if (waits) return;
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
    apply(patches) {
      lastChangeByCell.clear();
      for (const { patch } of patches) {
        deps.announced(patch);
        applyPatchToCache(patch);
      }
    },
    forgetRow,
    notePatch: deps.notePatch,
    queryChanged() {
      positionsLost = true;
      patchQueue.flushNow();
      positionsLost = false;
    },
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
