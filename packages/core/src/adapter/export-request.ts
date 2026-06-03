import type { ExportFormat } from "./capabilities";
import type { AggregationClause, FilterExpr, GroupClause, SortClause } from "./query";

export type ExportSelectionPayload =
  | { kind: "explicit"; rowIds: readonly string[] }
  | { kind: "all-matching"; excludedRowIds: readonly string[] };

/**
 * Viewport-independent export descriptor. Reuses Query view fields but omits `range`:
 * an export targets a scope (all matching rows, or a selection), never a single page.
 */
export interface ExportRequest<TRow> {
  scope: "all-filtered" | "selection";
  format: ExportFormat;
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  /** Required when scope === "selection". For all-matching the matched set is request.filter. */
  selection?: ExportSelectionPayload;
  /** Default false: pinned rows are excluded unless explicitly requested. */
  includePinned?: boolean;
}

export const isAllFilteredRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "all-filtered" } => request.scope === "all-filtered";

export const isSelectionRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "selection" } => request.scope === "selection";
