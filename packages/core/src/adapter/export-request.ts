import type { CsvBuilderOptions } from "../export/build-csv";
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
   * matched set is `request.filter`. With a list of ids there is no `filter`, `search` or `params`: ticked
   * rows that these hide are part of the selection, and of its count. Never an empty list. Absent when `selectionFilter`
   * describes it.
   */
  selection?: ExportSelectionPayload;
  /** Default false: pinned rows are excluded unless explicitly requested. */
  includePinned?: boolean;
  /** How a CSV file is to be written; a server that cannot do it makes its own. */
  csv?: CsvBuilderOptions;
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
      /** The number of rows in the file, when the server says it. */
      readonly rowCount?: number;
    }
  | ({ readonly kind: "job"; readonly status: "queued"; readonly jobId?: string } & JobLimits);

export interface JobLimits {
  /**
   * The server applies the filter of the grid to a list of ticked rows too: those that the filter hides
   * are not in the file, although the selection counts them.
   */
  readonly omitsHiddenRows?: true;
}

/** Result of `api.exportData`: a file now, or a queued job (master plan §7.17, D-29). */
export type ExportDataResult =
  | {
      readonly kind: "download";
      readonly format: ExportFormat;
      readonly content: string | Blob | Uint8Array;
      /** The number of rows in the file, without the header; -1 when the server did not say it. */
      readonly rowCount: number;
      readonly fileName?: string;
      /** The ids of its columns, in order. Not for a file that the server made. */
      readonly columnIds?: readonly string[];
      /**
       * Live changes wait (`live` option): the file has the rows of the server, which are newer than those
       * on screen.
       */
      readonly newerThanScreen?: true;
      /**
       * When the last answer of the server came, in ms since 1970. The file has what was changed, and told,
       * until then; what the server changed and did not tell yet may be missing.
       */
      readonly readAt?: number;
      /** Amounts that are text in a workbook: they have more digits than a number cell keeps. */
      readonly textAmounts?: readonly { readonly rowId: string; readonly columnId: string }[];
      /** Ticked rows that the server does not have any more: they are not in the file. */
      readonly missingRowIds?: readonly string[];
      /**
       * Cells of the file that show something else on screen, or may: a value that is not saved, is being
       * saved, or of which nobody knows whether it was. The file has the value of the grid's row.
       */
      readonly unsavedCells?: number;
    }
  | ({
      readonly kind: "job";
      readonly format: ExportFormat;
      readonly status: "queued";
      readonly jobId?: string;
      /** A job has no file yet, and its rows are not counted. */
      readonly content?: undefined;
      readonly rowCount?: -1;
    } & JobLimits);

export const isAllFilteredRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "all-filtered" } => request.scope === "all-filtered";

export const isSelectionRequest = <TRow>(
  request: ExportRequest<TRow>,
): request is ExportRequest<TRow> & { scope: "selection" } => request.scope === "selection";
