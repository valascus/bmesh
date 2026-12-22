import type { ExportFormat } from "./capabilities";
import type {
  AggregationClause,
  ComputedColumnRequest,
  FilterExpr,
  GroupClause,
  JsonValue,
  SearchSpec,
  SortClause,
} from "./query";
import type { SelectionFilter } from "./selection-filter";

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
  /**
   * The selection when it is a list of ids, or every match except some. For all-matching the
   * matched set is `request.filter`. With a list of ids there is no `filter`: ticked rows that the
   * grid's filter hides are part of the selection, and of its count. Absent when `selectionFilter`
   * describes it.
   */
  selection?: ExportSelectionPayload;
  /** Default false: pinned rows are excluded unless explicitly requested. */
  includePinned?: boolean;
  /** Ordered column ids to export (master plan §7.17, D-29). */
  columns?: readonly string[];
  /** Quick search to apply, kept separate from `filter` (master plan §7.17, §7.11). */
  search?: SearchSpec;
  /** Query-shaping parameters of the exported view (master plan §7.17, §7.11). */
  params?: Readonly<Record<string, JsonValue>>;
  /** Computed columns the export must evaluate (master plan §7.17, D-17). */
  computedColumns?: readonly ComputedColumnRequest[];
  /**
   * The exact rows to export, set instead of `selection` when the selection contains whole groups.
   * It replaces `filter`. Sent only to adapters with `capabilities.exportSelectionFilter`.
   */
  selectionFilter?: SelectionFilter<TRow>;
}

/** Result of a server-side `Adapter.exportRows`: a file now, or a queued job (master plan §7.17, D-29). */
export type AdapterExportResult =
  | {
      readonly kind: "download";
      readonly data: Blob | string | Uint8Array;
      readonly fileName?: string;
    }
  | { readonly kind: "job"; readonly status: "queued"; readonly jobId?: string };

/** Result of `api.exportData` in v2: a file now, or a queued job (master plan §7.17, D-29). */
export type ExportDataResult =
  | {
      readonly kind: "download";
      readonly format: ExportFormat;
      readonly content: string | Blob | Uint8Array;
      readonly rowCount: number;
      readonly fileName?: string;
    }
  | {
      readonly kind: "job";
      readonly format: ExportFormat;
      readonly status: "queued";
      readonly jobId?: string;
    };

export const isAllFilteredRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "all-filtered" } => request.scope === "all-filtered";

export const isSelectionRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "selection" } => request.scope === "selection";
