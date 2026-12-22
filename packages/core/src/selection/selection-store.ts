/**
 * SelectionStore (phase v2-01 §1 selection/selection-store.ts, stream a): a wrapper over the
 * legacy selection held in `snapshot.selection`. P5 replaces the internals with the `sel.ts`
 * algebra; the interface stays.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ExportSelectionPayload } from "../adapter/export-request";
import type { FilterExpr } from "../adapter/query";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { filtersCanonicallyEqual, selectionsEqual } from "../grid/internal/equality";
import type { GridContext, SelectionStore } from "../grid/internal/seams";
import { canonicalFilterKey } from "../query/canonical-key";
import { buildAllMatchingScope } from "./all-matching-scope";
import type { Selection } from "./selection";

export interface SelectionStoreDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "capabilities" | "events">;
  readonly store: {
    getSnapshot(): GridSnapshot<TRow>;
    update(updater: (prev: GridSnapshot<TRow>) => GridSnapshot<TRow>): void;
  };
  /** The committed effective filter (programmatic + column filters). */
  effectiveFilter(): FilterExpr<TRow> | undefined;
  /**
   * The rows on screen depend on more than that filter: a search of the adapter's own, or params. A
   * scope cannot say so yet. P5: replace this with `SelectionScope.search` and `.params`.
   */
  beyondFilter(): boolean;
  /** Commits a pending debounced query change (before an all-matching scope is checked). */
  flushQuery(): void;
  isDestroyed(): boolean;
}

export interface LegacySelectionStore<TRow> extends SelectionStore<TRow> {
  /** The export request's selection payload (T0.8: an all-matching scope must match the filter). */
  exportPayload(
    effectiveFilter: FilterExpr<TRow> | undefined,
  ): AdapterResult<ExportSelectionPayload>;
}

export const emptySelection = <TRow>(): Selection<TRow> => ({
  kind: "explicit",
  rowIds: new Set<string>(),
});

const BEYOND_FILTER = "All matching rows cannot be selected during a search or with params.";

export const createSelectionStore = <TRow>(
  deps: SelectionStoreDeps<TRow>,
): LegacySelectionStore<TRow> => {
  const { ctx, store } = deps;
  const destroyedErr = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;
  const selection: LegacySelectionStore<TRow> = {
    get: () => store.getSnapshot().selection,
    set(next, source) {
      const previousSelection = store.getSnapshot().selection;
      if (selectionsEqual(previousSelection, next)) return;
      store.update((s) => ({ ...s, selection: next }));
      ctx.events.selectionChange.emit({ selection: next, previousSelection, source });
    },
    pruneDeleted(deletedRowId) {
      const current = store.getSnapshot().selection;
      if (current.kind === "explicit") {
        if (!current.rowIds.has(deletedRowId) && current.rowAnchorId !== deletedRowId) return;
        const rowIds = new Set(current.rowIds);
        rowIds.delete(deletedRowId);
        const next: Selection<TRow> = { kind: "explicit", rowIds };
        if (current.ranges) next.ranges = current.ranges;
        if (current.rowAnchorId !== undefined && current.rowAnchorId !== deletedRowId) {
          next.rowAnchorId = current.rowAnchorId;
        }
        selection.set(next, "patch");
        return;
      }
      if (!current.excludedRowIds.has(deletedRowId)) return;
      const excludedRowIds = new Set(current.excludedRowIds);
      excludedRowIds.delete(deletedRowId);
      selection.set({ kind: "all-matching", scope: current.scope, excludedRowIds }, "patch");
    },
    // A view-query change auto-clears an all-matching selection ONLY when the effective filter
    // actually changes (T0.3 / ADR-0011): the matched set depends solely on the effective filter,
    // so sort/groupBy/aggregations changes must NOT drop a select-all-across-pages selection.
    // Explicit selections are kept untouched.
    onQueryCommitted(commit) {
      if (commit.filterChanged && selection.get().kind === "all-matching") {
        selection.set(emptySelection(), "view-change");
      }
    },
    // All-matching ingress invariant (T0.3 + design §5 Phase 12 edge c): a restored all-matching
    // scope is only honored when (1) the adapter supports `selectAllAcrossPages` AND (2) its
    // filter canonically equals the effective filter; otherwise the restore auto-clears.
    resolveRestored(restored, filter) {
      if (restored.kind === "all-matching" && deps.beyondFilter()) {
        ctx.events.warning.emit({ kind: "selection-dropped", message: BEYOND_FILTER });
        return emptySelection();
      }
      if (
        restored.kind === "all-matching" &&
        (!ctx.capabilities().selectAllAcrossPages ||
          !filtersCanonicallyEqual(restored.scope.filter, filter))
      ) {
        return emptySelection();
      }
      return restored;
    },
    exportPayload(effectiveFilter) {
      const current = selection.get();
      if (current.kind === "explicit") {
        return ok({ kind: "explicit", rowIds: [...current.rowIds] });
      }
      // All-matching: the matched set is defined by request.filter; assert the originating
      // selection scope filter canonically equals the effective filter (T0.8 invariant).
      // Same order-free definition as `filtersCanonicallyEqual`, but an invalid filter surfaces.
      const left = canonicalFilterKey(current.scope.filter);
      const right = canonicalFilterKey(effectiveFilter);
      if (!left.ok) return left;
      if (!right.ok) return right;
      if (left.value !== right.value) {
        return err(
          gridError(
            "validation",
            "Export selection scope filter does not match the active view filter.",
          ),
        );
      }
      return ok({ kind: "all-matching", excludedRowIds: [...current.excludedRowIds] });
    },
    api: {
      setSelection(next) {
        const guard = destroyedErr();
        if (guard) return guard;
        if (next.kind === "all-matching") {
          // The scope must match the filter the caller sees: a pending debounced filter commits.
          deps.flushQuery();
          if (!ctx.capabilities().selectAllAcrossPages) {
            return err(
              gridError(
                "validation",
                "Adapter does not support all-matching selection across pages.",
              ),
            );
          }
          if (deps.beyondFilter()) return err(gridError("validation", BEYOND_FILTER));
          if (!filtersCanonicallyEqual(next.scope.filter, deps.effectiveFilter())) {
            return err(
              gridError(
                "validation",
                "All-matching selection scope filter must equal the active filter.",
              ),
            );
          }
        }
        selection.set(next, "api");
        return ok(undefined);
      },
      selectAllMatching() {
        const guard = destroyedErr();
        if (guard) return guard;
        if (!ctx.capabilities().selectAllAcrossPages) {
          return err(
            gridError(
              "validation",
              "Adapter does not support all-matching selection across pages.",
            ),
          );
        }
        deps.flushQuery();
        const scope = buildAllMatchingScope<TRow>({
          getEffectiveFilter: () => deps.effectiveFilter(),
        });
        return selection.api.setSelection({
          kind: "all-matching",
          scope,
          excludedRowIds: new Set<string>(),
        });
      },
    },
  };
  return selection;
};
