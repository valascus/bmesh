/**
 * The read seam every v2 React hook goes through (phase v2-02 §2). Internal: not exported from the
 * package index.
 *
 * Today `gridSourceOf` builds a {@link createSnapshotSource} adapter over `GridSnapshot`. When core
 * grows the P1/P2 channels (`structure` with offsets, `subscribeRowState`, `subscribeScroll`), this
 * function feature-detects them and no hook has to change.
 */
import type {
  CellRef,
  ColumnLayoutState,
  FilterExpr,
  GridApi,
  GridQueryState,
  GroupClause,
  LiveState,
  Precision,
  RenderRow,
  RenderRowMetrics,
  RowState,
  SearchSpec,
  Selection,
  SortClause,
  TotalCountPrecision,
  TotalsState,
} from "@bmesh/core";
import type { Density, LookOptions } from "../types/v2-contracts";
import { createSnapshotSource } from "./snapshot-source";

/** Per-row render state (plan §3). The composer writes it to the row element without a render. */
/** Per-row render state (plan §3), from core's row-state channel. */
export type { RowState } from "@bmesh/core";

/**
 * The row window and column layout. Identity-stable while the window ids, offsets and the layout
 * are unchanged, so a same-window scroll or a selection change never re-renders the Body.
 */
export interface StructureView<TRow> {
  readonly windowRowIds: readonly string[];
  readonly rows: readonly RenderRow<TRow>[];
  /** Index of `rows[0]` in the row model. */
  readonly firstIndex: number;
  /** Pixel offset of `rows[0]`. */
  readonly startOffset: number;
  readonly scrollHeight: number;
  /** Heights of `rows` and their offsets from `startOffset`. */
  readonly metrics: RenderRowMetrics;
  readonly columnLayout: ColumnLayoutState<TRow>;
  /** Bumped whenever `columnLayout` changes identity. */
  readonly columnLayoutVersion: number;
}

/** Expanded groups and detail rows (§7.7 `expansion`). */
export interface ExpansionState {
  readonly expandedGroups: readonly string[];
  readonly expandedDetail: readonly string[];
}

/** The only state external code may read (§7.7). GridSnapshot is not public. */
export interface GridSelectorState<TRow> {
  readonly status: GridQueryState<TRow>["kind"];
  readonly totalCount: number | undefined;
  readonly totalCountPrecision: TotalCountPrecision;
  readonly selection: Selection<TRow>;
  readonly selectionCount: { readonly value: number; readonly precision: Precision };
  readonly focusedCell: CellRef | undefined;
  readonly openRowId: string | undefined;
  readonly columns: ColumnLayoutState<TRow>;
  readonly sort: readonly SortClause<TRow>[];
  readonly groupBy: readonly GroupClause<TRow>[];
  readonly expansion: ExpansionState;
  readonly search: SearchSpec | undefined;
  readonly effectiveFilter: FilterExpr<TRow> | undefined;
  readonly filterSlots: Readonly<Record<string, FilterExpr<TRow>>>;
  readonly density: Density;
  readonly look: LookOptions;
  readonly totals: TotalsState | undefined;
  readonly live: LiveState;
  readonly drafts: { readonly count: number; readonly forcedVisibleColumns: readonly string[] };
  readonly keepOnTopIds: readonly string[];
  /** Row ids in the mounted window; changes at most once per frame. */
  readonly windowRowIds: readonly string[];
}

export interface GridSource<TRow> {
  getStructure(): StructureView<TRow>;
  subscribeStructure(cb: () => void): () => void;
  getRowState(rowId: string): RowState;
  subscribeRowState(rowId: string, cb: () => void): () => void;
  subscribeCell(rowId: string, columnId: string, cb: () => void): () => void;
  getSelectorState(): GridSelectorState<TRow>;
  subscribeChrome(cb: () => void): () => void;
  /** Every publication, except one that only moves the focused cell. */
  subscribeSnapshot(cb: () => void): () => void;
  /** Another locale or other messages. Never a scroll: a component that only needs words listens here. */
  subscribeWords(cb: () => void): () => void;
  getScroll(): { readonly top: number; readonly left: number };
  subscribeScroll(cb: () => void): () => void;
}

const sources = new WeakMap<object, GridSource<unknown>>();

/** One source per api (WeakMap-cached: collected with the api). */
export function gridSourceOf<TRow>(api: GridApi<TRow>): GridSource<TRow> {
  let source = sources.get(api) as GridSource<TRow> | undefined;
  if (source === undefined) {
    source = createSnapshotSource(api);
    sources.set(api, source as GridSource<unknown>);
  }
  return source;
}
