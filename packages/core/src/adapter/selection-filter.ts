import type { DimensionedAggregate } from "../aggregates/aggregates";
import type { AdapterResult } from "./errors";
import type {
  AggregationClause,
  ComputedColumnRequest,
  FilterExpr,
  OffsetRange,
  Query,
} from "./query";

/** Precision of a derived count (master plan §7.1). */
export type Precision = "exact" | "approximate" | "unknown";

/**
 * Server filter describing exactly the selected rows, as produced by `Sel.toFilter`
 * (master plan §7.1). `{ kind: "false" }` = nothing selected.
 */
export type SelectionFilter<TRow> =
  | { readonly kind: "false" }
  | {
      readonly kind: "expr";
      /** Filter over the selection scope, may contain `id-in`/`not` nodes (master plan §7.1). */
      readonly expr: FilterExpr<TRow>;
      /** True when the filter is an id list only (no scope predicate) (master plan §7.1). */
      readonly idsOnly: boolean;
      /** Computed columns the filter references; the server must evaluate them (master plan §7.1, D-17). */
      readonly computedColumns: readonly ComputedColumnRequest[];
    };

/** Bulk-bar summary of a selection (master plan §7.1, P-ACT-3). */
export interface SelectionSummary {
  /** Selected row count (master plan §7.1). */
  readonly count: number;
  /** Precision of `count` (master plan §7.1). */
  readonly precision: Precision;
  /** Include-mode ids not matching the current scope; undefined without `matches` (master plan §7.1, INV-23). */
  readonly hiddenCount: number | undefined;
  /** App-defined aggregates, e.g. per side × currency (master plan §7.1, §7.10). */
  readonly byDimension: readonly DimensionedAggregate[];
  /** Whether the summary came from resident rows or the adapter (master plan §7.1). */
  readonly source: "loaded" | "adapter";
}

/**
 * Optional adapter capability for id resolution and selection maths (master plan §7.5). Each member
 * is independent. Without `getRowIds`, shift-range is limited to resident rows (INV-23).
 */
export interface RowIdResolverCapability<TRow> {
  /** Row ids for an offset range of the query, in display order (master plan §7.5). */
  getRowIds?(req: {
    readonly query: Query<TRow>;
    readonly range: OffsetRange;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<readonly string[]>>;
  /** Row count matched by a selection filter (master plan §7.5). */
  countSelection?(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<number>>;
  /** Selection summary with per-dimension aggregates (master plan §7.5). */
  summariseSelection?(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly dimensions: readonly AggregationClause<TRow>[];
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<SelectionSummary>>;
  /** Which of these ids match `id-in(ids) ∧ filter ∧ search` of the query (master plan §7.5). */
  matches?(req: {
    readonly query: Omit<Query<TRow>, "range">;
    readonly ids: readonly string[];
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<ReadonlySet<string>>>;
}
