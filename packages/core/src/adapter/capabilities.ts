import { allOperators, type Operator } from "../filtering/operators";

export type PaginationMode = "offset" | "cursor";
export type TotalCountPrecision = "exact" | "approximate" | "none";
export type AggregationFunction = "count" | "sum" | "avg" | "min" | "max";
export type ExportFormat = "csv" | "xlsx" | "pdf";

export interface FilteringCapabilities {
  enabled: boolean;
  operators: readonly Operator[];
}

export interface SortingCapabilities {
  enabled: boolean;
  multi: boolean;
  /** "last" honours `SortClause.nulls`; "db-default" never claims always-last (master plan §7.11, D-23, INV-23). */
  nulls?: "last" | "db-default";
}

export interface GroupingCapabilities {
  enabled: boolean;
  maxDepth?: number;
}

export interface AggregationCapabilities {
  enabled: boolean;
  functions: readonly AggregationFunction[];
  /** Per-dimension aggregation (`AggregationClause.by`) supported (master plan §7.10, D-20). */
  byDimension?: boolean;
  /** "inline": aggregates arrive with getRows block 0; "aux": one separate request per query key (master plan §7.10). */
  totalsDelivery?: "inline" | "aux";
}

/** Server-side quick search support (master plan §7.11, D-16). */
export interface SearchCapabilities {
  /** Searchable fields: any schema column, or an explicit list (master plan §7.11). */
  readonly fields: "any" | readonly string[];
  /** Capitals make no difference: the grid does not ask again for "ACME" after "acme". */
  readonly ignoresCase?: boolean;
}

export interface MutationCapabilities {
  writeCells: boolean;
  insertRows: boolean;
  deleteRows: boolean;
}

export interface AdapterCapabilities {
  pagination: PaginationMode;
  filtering: FilteringCapabilities;
  sorting: SortingCapabilities;
  grouping: GroupingCapabilities;
  aggregations: AggregationCapabilities;
  totalCount: TotalCountPrecision;
  dottedPaths: boolean;
  liveUpdates: boolean;
  mutations: MutationCapabilities;
  pinnedRows: boolean;
  exportFormats: readonly ExportFormat[];
  selectAllAcrossPages: boolean;
  /**
   * `exportRows` honours `ExportRequest.selectionFilter`. Without it, exporting a selection with
   * whole groups is refused instead of exporting other rows.
   */
  exportSelectionFilter?: boolean;
  /**
   * Reserved: the adapter takes the search and the params of a query as part of a select-all. Absent means
   * false. The grid does not read it yet: under a search of the adapter's own, or params, it selects the
   * loaded rows by their ids.
   */
  selectionSearchAndParams?: boolean;
  /** Present when the adapter executes `Query.search` itself; absent = grid lowers search into a filter (master plan §7.11). */
  search?: SearchCapabilities;
  /** "all": rows carry every field; "visible": `Query.projection` is honoured and keyed (master plan §7.11, D-17). */
  projection?: "all" | "visible";
  /** Adapter evaluates `Query.computedColumns` (master plan §7.11, D-17). */
  computedColumns?: boolean;
  /**
   * Server page size the grid aligns its row blocks to (master plan §7.3, D-7; server 50). Absent:
   * the grid's `blockCache.blockSize` (default 50), capped at the maximum page.
   */
  pageSize?: number;
  /**
   * Largest `Range.limit` the adapter accepts in one request (D-7 amended). One request may span
   * contiguous missing blocks up to this many rows. Absent: the grid's `maxRowsPerRequest`.
   */
  maxPageSize?: number;
}

export const defaultInMemoryCapabilities = (
  pagination: PaginationMode = "offset",
): AdapterCapabilities => ({
  pagination,
  filtering: {
    enabled: true,
    operators: allOperators,
  },
  sorting: {
    enabled: true,
    multi: true,
  },
  grouping: {
    enabled: true,
  },
  aggregations: {
    enabled: true,
    functions: ["count", "sum", "avg", "min", "max"],
  },
  totalCount: "exact",
  dottedPaths: false,
  liveUpdates: true,
  mutations: {
    writeCells: false,
    insertRows: false,
    deleteRows: false,
  },
  pinnedRows: true,
  exportFormats: ["csv"],
  selectAllAcrossPages: true,
  exportSelectionFilter: true,
});
