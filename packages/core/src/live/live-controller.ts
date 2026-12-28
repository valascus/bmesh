/**
 * Live controller (phase P1 stream d). Owns the adapter subscription, the patch queue, the
 * per-cell `lastChange` ledger and `applyPatchToCache`. Every other region it touches is reached
 * through a narrow dependency: the loaded rows (`fetch`), the projection (`projection`), the rows
 * kept outside the cache (`notePatch`) and the store notifications (`store`).
 */
import type { Query } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchScheduler, GridContext, LiveController } from "../grid/internal/seams";
import { changedFields } from "../grid/internal/equality";
import { mergeLastChange } from "../grid/last-change";
import { isValuePatch, rowAfter, type ValuePatch } from "./names-field";
import type { LastChange, LivePatch, PatchObserver } from "./patch";
import { reportContradictions } from "./patch-check";
import { createPatchQueue } from "./patch-queue";

declare const process: { readonly env: Record<string, string | undefined> };

export interface LivePatchQueueOptions {
  maxQueueSize?: number;
  maxQueueAge?: number;
  maxStructuralPerTick?: number;
}

/** What live patches ask of the projection. */
export interface LiveProjection<TRow> {
  /** A row was deleted: drop its detail expansion and measured detail height. */
  onRowDeleted(rowId: string): void;
  /** Re-project and publish the visible window after a structural patch. */
  republish(): void;
  hasRow(rowId: string): boolean;
  /** Patches a row of a group, or one that is only on screen until new rows are published. */
  patchRow(rowId: string, patch: (row: TRow) => TRow): TRow | undefined;
}

export interface LiveControllerDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  /** `true` once the grid was destroyed (queued patches are then dropped). */
  isDestroyed(): boolean;
  readonly patchQueue?: LivePatchQueueOptions | undefined;
  readonly query: {
    isGrouped(): boolean;
    rowKey(): string;
    /** The query is the one on screen; true for none. */
    shows?(of: Omit<Query<TRow>, "range"> | undefined): boolean;
  };
  readonly fetch: Pick<
    FetchScheduler<TRow>,
    "patchRow" | "patchGroup" | "applyStructural" | "outdateViews"
  > &
    Partial<Pick<FetchScheduler<TRow>, "askedFor" | "cache">>;
  readonly projection: LiveProjection<TRow>;
  /** Rows kept outside the cache (selected ids, the open row): every patch reaches them. */
  notePatch(patch: LivePatch<TRow>): void;
  /** The adapter has just said something, before the queue; without a patch anything may be different. */
  readonly announced: (patch?: LivePatch<TRow>) => void;
  readonly store: {
    notifyCell(rowId: string, columnId: string): void;
    notifyRow(rowId: string, field?: string): void;
  };
  /** A value patch changed a loaded row. */
  readonly rowPatched?: ((rowId: string, row: TRow) => void) | undefined;
  /**
   * A cell range ends when other rows are between its corners: `note` hears of a change before it is made,
   * `check` comes after changes in place.
   */
  readonly corners?:
    | { note(patch: LivePatch<TRow>): void; check(isInPlace: true): void }
    | undefined;
  /** Applies a `group-update`; false when the group is not loaded. */
  updateGroup(patch: Extract<LivePatch<TRow>, { kind: "group-update" }>): boolean;
  /**
   * Full invalidate + refetch of the current view (grouped patches, adapter invalidations). `paced`: at
   * most once a second.
   */
  invalidate(
    reason: string,
    source: Extract<FetchReason, { kind: "invalidate" }>["source"],
    paced?: boolean,
  ): unknown;
  whenClosed(rowId: string, run: () => void): void;
  /** An invalidate that needs no request of its own: what was counted before it is out of date. */
  countsStale(): void;
  demand(reason: FetchReason): void;
}

type Fields = Record<string, unknown>;

/** The user's own save: it says nothing about places. */
export const isSaved = <TRow>(patch: LivePatch<TRow>): patch is ValuePatch<TRow> =>
  "origin" in patch && patch.origin !== undefined;

export const createLiveController = <TRow>(
  deps: LiveControllerDeps<TRow>,
): LiveController<TRow> => {
  const { ctx, fetch, projection, query, store } = deps;

  // Transient per-(rowId, field) live-update delta ledger. Never serialized.
  const lastChanges = new Map<string, Map<string, LastChange>>();
  const forgetRow = (rowId: string): void => {
    lastChanges.delete(rowId);
    projection.onRowDeleted(rowId);
  };

  /** The query changed while patches were queued: their positions are those of the old view. */
  let positionsLost = false;

  /** A changed value, in every copy of the row: loaded, in a group, or held on screen by a reset. */
  const applyValue = (patch: ValuePatch<TRow>): TRow | undefined => {
    const { rowId } = patch;
    const isCell = patch.kind === "cell-update";
    const before = (isCell ? { [patch.field]: patch.previousValue } : patch.previousRow) as Fields;
    const after = (isCell ? { [patch.field]: patch.value } : patch.row) as Fields;
    const change = (row: TRow): TRow => rowAfter(patch, row)!;
    const held = projection.patchRow(rowId, change);
    const { row = held, awaited } = fetch.patchRow(patch, change);
    if (row === undefined) {
      const own = isCell ? undefined : { ...patch, rowId: ctx.getRowId(patch.row) };
      if (own && own.rowId !== rowId && projection.hasRow(own.rowId)) {
        // The row has its new id here already. A save that took longer than that change cannot tell the
        // value: the editing knew the row by the old one.
        if (isSaved(own)) return own.row;
        applyValue(own);
        return undefined;
      }
      if (awaited || query.isGrouped()) return undefined;
      ctx.events.diagnostic.emit({
        kind: "patch-dropped-unknown-row",
        details: { rowId, patchKind: patch.kind },
      });
      return undefined;
    }
    const changes = lastChanges.get(rowId) ?? new Map<string, LastChange>();
    lastChanges.set(rowId, changes);
    // A row says which fields it changed; a cell patch is news, whatever it calls the old value.
    for (const field of isCell ? [patch.field as string] : changedFields(before, after)) {
      const merged = mergeLastChange(changes.get(field), before[field], after[field]);
      if (merged === undefined) changes.delete(field);
      else changes.set(field, merged);
      store.notifyCell(rowId, field);
    }
    // The whole row for a row patch: what it says was there before may not be what is on screen.
    store.notifyRow(rowId, isCell ? patch.field : undefined);
    deps.rowPatched?.(rowId, row);
    return row;
  };

  /** Rows of a flat view have other places than the published ones. */
  let isMoved = false;
  /** Shows what a push changed in one step: the view goes by what was on screen before all of it (INV-24). */
  const publishMoved = (): void => {
    if (isMoved) {
      deps.corners?.check(true);
      projection.republish();
    }
    isMoved = false;
  };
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
      fetch.patchGroup(patch);
      if (!deps.updateGroup(patch)) return;
      projection.republish();
      // A group that grew has slots to load; what is loaded is not asked again (D-3).
      deps.demand({ kind: "invalidate", source: "row", detail: patch.kind });
      return;
    }
    // The group tree and the aggregations are the adapter's (ADR-0003): a live patch that may change them
    // has the view read again. Until that answer, a changed value shows in the rows on screen.
    const isGrouped = query.isGrouped();
    const reason = isGrouped && ctx.named(patch); // before the row has the new value
    const row = isValue ? applyValue(patch) : undefined;
    if (positionsLost) return;
    // The user's own save does not wait for the reads of a stream.
    const paced = !isSaved(patch);
    if (reason) {
      deps.corners?.note(patch);
      deps.invalidate(reason, "grouped-row-move", paced);
    } else if (row !== undefined && ctx.getRowId(row) !== patch.rowId) {
      // Another row is there now: a change of the list, and no new value. Its editor stays until the user
      // is done (INV-20). When another read has brought the row by then, there is nothing to read.
      deps.whenClosed(patch.rowId, () => {
        deps.notePatch(patch); // the old row can have been ticked since
        if (projection.hasRow(patch.rowId) || isSaved(patch))
          deps.invalidate("row id", "row", paced);
      });
    } else if (isGrouped) ctx.diagnostics.noteSkippedRead();
    if (isGrouped || isValue) return;

    // Structural patches.
    deps.corners?.note(patch);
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
    isMoved = true;
  };

  const patchQueue = createPatchQueue<TRow>({
    ...deps.patchQueue,
    scheduler: ctx.scheduler,
    onFlush: (patches) => {
      if (deps.isDestroyed()) return;
      // Each RAF/flush is its own flash window (ADR-0003 / design §5 Phase 13 edge a):
      // the coalesced delta is first-previous vs last-value WITHIN a flush. Clear the
      // ledger before applying so getLastChange only ever reflects this flush's patches
      // and never a delta spanning earlier flush windows. (Per-(rowId,field) coalescing
      // that preserves the earliest previousValue lives in the patch queue, not here.)
      if (typeof process !== "undefined") {
        // An `if` of its own: a bundler drops the check with it.
        if (process.env.NODE_ENV !== "production") reportContradictions(deps, patches);
      }
      lastChanges.clear();
      patches.forEach(applyPatchToCache);
      publishMoved();
    },
    onInvalidate: (reason) => {
      if (deps.isDestroyed()) return;
      if (positionsLost) {
        fetch.outdateViews(); // the new view is read from the start anyway
        deps.countsStale();
        return;
      }
      // Too many patches at once are still patches: a grouped view is read for them once a second.
      const isFlood = reason === "patch-queue-overwhelmed";
      const source = isFlood ? "patch-backpressure" : "adapter";
      deps.invalidate(reason, source, isFlood && query.isGrouped());
    },
    onDiagnostic: (event) => {
      ctx.events.diagnostic.emit(event);
      if (event.kind === "patch-queue-overwhelmed") {
        ctx.events.liveBackpressure.emit({ reason: event.kind, ...event.details });
      }
    },
  });

  let adapterUnsubscribe: (() => void) | undefined;

  return {
    attach() {
      const currentAdapter = ctx.adapter();
      if (adapterUnsubscribe || !currentAdapter.subscribe) return;
      const observer: PatchObserver<TRow> = {
        onPatches: (patches) => {
          for (const p of patches) {
            deps.announced(p);
            // The user's own save does not wait for the frame: an invalidate would drop it there.
            if (isSaved(p)) {
              patchQueue.flushNow();
              applyPatchToCache(p);
              continue;
            }
            // At once, and again from the queue (an older answer may land before): an invalidate or a
            // stop drops the queue, and the rows kept outside the view may not be read again.
            if (isValuePatch(p)) deps.notePatch(p);
            patchQueue.enqueue(p);
          }
          publishMoved();
        },
        onInvalidate: (reason) => {
          deps.announced();
          patchQueue.enqueueInvalidate(reason ?? "adapter-invalidate");
        },
      };
      const target = ctx.deferred?.observe(observer) ?? observer;
      adapterUnsubscribe = currentAdapter.subscribe({
        onPatches(patches, of) {
          // About another query: a new value holds here too, unless it can change which rows this view
          // has or their order. A place never does, and an empty push says that rows changed that the
          // other query does not show.
          const isOther = query.shows?.(of ?? fetch.askedFor?.()) === false;
          if (
            isOther &&
            (patches.length === 0 || patches.some((patch) => !isSaved(patch) && ctx.named(patch)))
          ) {
            // It reads the rows of the list again, and not those that are kept besides it.
            patches.forEach(deps.announced);
            target.onInvalidate!();
          } else target.onPatches!(patches);
        },
        onInvalidate: target.onInvalidate!,
      });
    },
    detach() {
      adapterUnsubscribe?.();
      adapterUnsubscribe = undefined;
      patchQueue.discard();
    },
    lastChange: (rowId, col) => lastChanges.get(rowId)?.get(col),
    flushNow: () => patchQueue.flushNow(),
    apply(patches) {
      for (const patch of patches) {
        deps.announced(patch);
        applyPatchToCache(patch);
      }
      publishMoved();
    },
    applyValue,
    forgetRow,
    notePatch: deps.notePatch,
    queryChanged() {
      positionsLost = true;
      patchQueue.flushNow();
      positionsLost = false;
    },
    reset(kind) {
      // A reset refresh keeps the ledger: the rows are re-fetched, not replaced by a new view.
      if (kind === "refresh") return;
      lastChanges.clear();
    },
    dispose() {
      lastChanges.clear();
      patchQueue.dispose();
    },
  };
};
