/**
 * Structural mirror of the DevExtreme.AspNet.Data `loadOptions` request and
 * `LoadResultObject` response. Declared locally so there is no hard `devextreme`
 * dependency — the real package's types are structurally compatible, and this
 * shape matches the `POST /load` endpoint of the `@bmesh/core/testing` fixture.
 */

export interface SortDescriptor {
  selector: string;
  desc?: boolean;
}

export interface GroupDescriptor {
  selector: string;
  desc?: boolean;
  isExpanded?: boolean;
}

export type SummaryType = "sum" | "avg" | "min" | "max" | "count";

export interface SummaryDescriptor {
  selector?: string;
  summaryType: SummaryType;
}

/**
 * DevExtreme array filter DSL: a binary `[selector, operator, value]`, a unary
 * negation `["!", filter]`, or a combinator array `[filter, "and"|"or", filter, ...]`.
 */
export type LoadFilter =
  | readonly [string, string, unknown]
  | readonly ["!", LoadFilter]
  | readonly (LoadFilter | "and" | "or")[];

export interface LoadOptions {
  skip?: number;
  take?: number;
  sort?: readonly SortDescriptor[];
  filter?: LoadFilter;
  group?: readonly GroupDescriptor[];
  groupSummary?: readonly SummaryDescriptor[];
  totalSummary?: readonly SummaryDescriptor[];
  requireTotalCount?: boolean;
  requireGroupCount?: boolean;
}

export interface GroupItem {
  key: unknown;
  count?: number;
  /** Per-group `groupSummary` results, in `groupSummary` request order. */
  summary?: readonly (number | string | boolean | null)[];
  /** Leaf rows when expanded; nested `GroupItem[]` for multi-level; `null` when collapsed. */
  items: readonly unknown[] | readonly GroupItem[] | null;
}

export interface LoadResultObject {
  data: readonly unknown[] | readonly GroupItem[];
  totalCount?: number;
  groupCount?: number;
  /** Fields of the server's own: rows that stay above and below the list, with `capabilities.pinnedRows`. */
  pinnedTop?: readonly unknown[];
  pinnedBottom?: readonly unknown[];
  /** Top-level `totalSummary` results, in request order: the `aggregates` of the response. */
  summary?: readonly (number | string | boolean | null)[];
}

/**
 * The store seam the adapter calls. The default impl is HTTP-over-`loadOptions`
 * (see `createHttpDataSourceLoaderStore`), but any DevExtreme-compatible
 * back-end can be plugged in here.
 */
export interface DataSourceLoaderStore {
  load(loadOptions: LoadOptions, ctx?: { signal?: AbortSignal }): Promise<LoadResultObject>;
}

export const isGroupItem = (item: unknown): item is GroupItem =>
  typeof item === "object" && item !== null && "key" in item && "items" in item;
