import type {
  AdapterCapabilities,
  AggregationCapabilities,
  ExportFormat,
  FilteringCapabilities,
  GroupingCapabilities,
  MutationCapabilities,
  PaginationMode,
  SearchCapabilities,
  SortingCapabilities,
  TotalCountPrecision,
} from "@bmesh/core";

/**
 * Deep-partial input describing the capabilities an adapter honors. Every field
 * is optional; anything omitted falls back to the conservative default
 * (read-only, offset-paginated, no count).
 */
export interface CallbackCapabilitiesInput {
  pagination?: PaginationMode;
  filtering?: Partial<FilteringCapabilities>;
  sorting?: Partial<SortingCapabilities>;
  grouping?: Partial<GroupingCapabilities>;
  aggregations?: Partial<AggregationCapabilities>;
  totalCount?: TotalCountPrecision;
  dottedPaths?: boolean;
  liveUpdates?: boolean;
  mutations?: Partial<MutationCapabilities>;
  pinnedRows?: boolean;
  exportFormats?: readonly ExportFormat[];
  selectAllAcrossPages?: boolean;
  /** Only when the server searches by itself. Without it the grid sends a search as a filter. */
  search?: SearchCapabilities;
  /** Only when the server computes the `computedColumns` of a query. */
  computedColumns?: boolean;
}

const conservativeDefaults = (): AdapterCapabilities => ({
  pagination: "offset",
  filtering: { enabled: false, operators: [] },
  sorting: { enabled: false, multi: false },
  grouping: { enabled: false },
  aggregations: { enabled: false, functions: [] },
  totalCount: "none",
  dottedPaths: false,
  liveUpdates: false,
  mutations: { writeCells: false, insertRows: false, deleteRows: false },
  pinnedRows: false,
  exportFormats: [],
  selectAllAcrossPages: false,
});

/**
 * Resolve a deep-partial capability input into a fully-defined
 * {@link AdapterCapabilities}. Nested groups are rebuilt from a complete default
 * before applying the declared fields, so `exactOptionalPropertyTypes` never sees
 * a partially-defined nested object.
 */
export const resolveCapabilities = (input: CallbackCapabilitiesInput = {}): AdapterCapabilities => {
  const defaults = conservativeDefaults();
  return {
    ...defaults,
    ...input,
    filtering: { ...defaults.filtering, ...input.filtering },
    sorting: { ...defaults.sorting, ...input.sorting },
    grouping: { ...defaults.grouping, ...input.grouping },
    aggregations: { ...defaults.aggregations, ...input.aggregations },
    mutations: { ...defaults.mutations, ...input.mutations },
    exportFormats: input.exportFormats ? [...input.exportFormats] : defaults.exportFormats,
  };
};
