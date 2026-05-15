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
}

export interface GroupingCapabilities {
  enabled: boolean;
  maxDepth?: number;
}

export interface AggregationCapabilities {
  enabled: boolean;
  functions: readonly AggregationFunction[];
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
});
