import type { RangeResult } from "../selection/range-resolver";
import type { AggregationClause, GroupClause, SortClause } from "../adapter/query";
import type { ExpansionDefault } from "../group-tree/group-tree";
import type { QueryClauseFacet, QueryMisfit } from "../query/check-query";
import type { SelectionDroppedPart, Selection } from "../selection/sel";
import type { RangeSelection } from "../selection/selection";

export interface Observable<T> {
  subscribe(listener: (event: T) => void): () => void;
}

export interface Channel<T> {
  observable: Observable<T>;
  emit(event: T): void;
  hasSubscribers(): boolean;
}

export const createChannel = <T>(): Channel<T> => {
  const listeners = new Set<(event: T) => void>();
  return {
    observable: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit(event) {
      // Iterate over a snapshot so unsubscribes inside listeners don't break iteration.
      const snapshot = Array.from(listeners);
      for (const l of snapshot) l(event);
    },
    hasSubscribers() {
      return listeners.size > 0;
    },
  };
};

export interface KeyModifiers {
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
}

export interface RowClickEvent {
  rowId: string;
  modifiers: KeyModifiers;
}

// TRow generic kept for future shell integrations; the payload itself only needs rowId+source today.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export interface RowFocusEvent<_TRow> {
  rowId: string;
  source: "keyboard" | "mouse" | "api";
}

export interface GridScrollEvent {
  scrollTop: number;
  scrollLeft: number;
  viewportRows: { firstIndex: number; lastIndex: number };
  /** "user" for DOM-driven viewport scrolls; "api" for programmatic scrolls. */
  source: "user" | "api";
}

export interface SelectionChangeEvent<TRow> {
  selection: Selection<TRow>;
  previousSelection: Selection<TRow>;
  source: "api" | "state" | "patch" | "view-change";
}

/**
 * A part of the selection was dropped: by a query change (`SelectionPolicy.onQueryChange`, D-11), or
 * because a restored state describes rows of another query. With `ids`: select-all or a ticked group
 * replaced these ticked rows, which the filter hides, so it does not cover them.
 */
export interface SelectionNarrowedEvent {
  readonly dropped: readonly SelectionDroppedPart[];
  readonly ids?: readonly string[];
  /**
   * `other-source`: a saved select-all, or whole groups, of other data, or of data that cannot be told
   * (`Adapter.sourceId`). `search-or-params`: a select-all or whole groups under a search of the
   * adapter's own or under params, which would stand for rows that are not on screen. `new-id`: a live
   * change gave another id to these rows (`ids`), which are not loaded. They were ticked, or left out of a
   * select-all, and are not any more.
   */
  readonly reason?: "other-source" | "search-or-params" | "new-id";
}

/** Selected ids that `materialiseSelection` did not find any more (E-57). */
/** A Shift-range ended (`selectRange`): an app may say that it was `capped` (E-62), or that it failed. */
export interface RangeSelectEvent {
  /** The row the gesture was made on. */
  readonly rowId: string;
  readonly result: RangeResult;
}

export interface SelectionPrunedEvent {
  readonly ids: readonly string[];
}

export interface CellRangesChangeEvent {
  readonly cellRanges: readonly RangeSelection[];
}

export interface SortChangeEvent<TRow> {
  sort: readonly SortClause<TRow>[] | undefined;
  previousSort: readonly SortClause<TRow>[] | undefined;
  source: "api" | "state";
}

export interface GroupByChangeEvent<TRow> {
  groupBy: readonly GroupClause<TRow>[] | undefined;
  previousGroupBy: readonly GroupClause<TRow>[] | undefined;
  source: "api" | "state";
}

export interface AggregationsChangeEvent<TRow> {
  aggregations: readonly AggregationClause<TRow>[] | undefined;
  previousAggregations: readonly AggregationClause<TRow>[] | undefined;
  source: "api" | "state";
}

export interface GroupExpansionChangeEvent {
  expandedGroups: readonly string[];
  previousExpandedGroups: readonly string[];
  /** Present while some level is expanded by default (`expandAllGroups`). */
  expansionDefaults?: readonly ExpansionDefault[];
  /** Groups closed at a level that is expanded by default. */
  collapsedGroups?: readonly string[];
  source: "api" | "state";
}

export interface DetailExpansionChangeEvent {
  expandedDetail: readonly string[];
  previousExpandedDetail: readonly string[];
  source: "api" | "state";
}

/**
 * Who changed the columns: `user` for the individual setters (what the UI calls), `api` for a whole
 * state (`applyColumnState`, `applyState`, `applyViewState`), `link` for a linked grid's copy.
 */
export type ColumnsChangeOrigin = "user" | "api" | "link";

/** One committed column change (master plan §7.7); one event per facet that changed. */
export interface ColumnsChangeEvent {
  /** The columns whose order position, width, visibility or pin changed. */
  readonly columnIds: readonly string[];
  readonly kind: "order" | "width" | "hidden" | "pinned";
  readonly origin: ColumnsChangeOrigin;
}

export interface LiveBackpressureEvent {
  /** Why the patch queue shed its buffer; mirrors the diagnostic reason. */
  reason: "patch-queue-overwhelmed";
  /** Patch counts at the moment the queue shed its buffer. */
  rawCount: number;
  coalescedCount: number;
  structuralCount: number;
}

export interface ContextMenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CellContextMenuEvent {
  rowId: string;
  columnId: string;
  anchor: ContextMenuAnchor;
  /** Set by a listener to suppress the default browser context menu. */
  preventDefault: boolean;
}

export interface RowContextMenuEvent {
  rowId: string;
  anchor: ContextMenuAnchor;
  preventDefault: boolean;
}

export interface HeaderContextMenuEvent {
  columnId: string;
  anchor: ContextMenuAnchor;
  preventDefault: boolean;
}

export type GridWarningEvent =
  | {
      /** A clause of a state, or of the query when the adapter changed, that the grid cannot have. */
      kind: "column-filter-dropped";
      facet: QueryClauseFacet;
      /** The column or field that the clause names, of a slot its name. */
      columnId: string;
      reason: QueryMisfit["kind"] | (string & {});
      message: string;
    }
  | {
      kind: "adapter-pinned-rows-unsupported";
      reason: "capability-disabled";
      message: string;
    }
  | {
      kind: "action-failed";
      actionId: string;
      scope: "row" | "bulk";
      /** `row-locked`: `unlessRowLocked` refused it, and `message` is its reason. */
      reason: "rejected" | "row-locked";
      message: string;
    }
  | {
      /**
       * An action that was chosen did not run. `not-allowed`: the row does not show it, or has it disabled, by
       * now.
       */
      kind: "action-confirm-dismissed";
      actionId: string;
      reason: "target-removed" | "not-allowed";
      message: string;
    }
  | {
      kind: "state-url-restore-failed";
      reason: "decode" | "parse" | "version" | "oversize" | "apply";
      message: string;
    };
