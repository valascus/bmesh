import type { AggregateValue } from "../aggregates/aggregates";
import type { AdapterCapabilities } from "./capabilities";
import type { AdapterResult } from "./errors";
import type { AdapterExportResult, ExportRequest } from "./export-request";
import type { OffsetRange, Query, Range } from "./query";
import type { ColumnDef } from "../columns/column-def";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { GroupRow, GroupScopePart } from "../grouping/group-rows";
import type { PatchObserver } from "../live/patch";
import type { ChildRowsModel } from "../rows/child-rows-model";
import type { RowIdResolverCapability } from "./selection-filter";

export interface GetRowsResponseBase<TRow> {
  /** Logical leaf-row count (in both flat and grouped responses). */
  totalCount?: number;
  /** Top-level group count; set only for grouped responses, capability-gated like {@link totalCount}. */
  groupCount?: number;
  nextCursor?: string;
  prevCursor?: string;
  pinnedTop?: readonly TRow[];
  pinnedBottom?: readonly TRow[];
  /** Aggregates over the FULL match (not the page), keyed by `AggregationClause.as` (master plan §7.10, D-20). */
  aggregates?: Readonly<Record<string, AggregateValue>>;
}

export interface FlatGetRowsResponse<TRow> extends GetRowsResponseBase<TRow> {
  kind: "flat";
  rows: readonly TRow[];
}

export interface GroupedGetRowsResponse<TRow> extends GetRowsResponseBase<TRow> {
  kind: "grouped";
  groups: readonly GroupRow<TRow>[];
}

export type GetRowsResponse<TRow> = FlatGetRowsResponse<TRow> | GroupedGetRowsResponse<TRow>;

export type GetRowsResult<TRow> = AdapterResult<GetRowsResponse<TRow>>;

/**
 * One page of a group's children (master plan §7.2, R-SRV-17). `TRange` is the range of the pagination that
 * the adapter declares: one with cursor pages takes a `GroupChildrenRequest<Row, CursorRange>`.
 */
export interface GroupChildrenRequest<TRow, TRange extends Range = OffsetRange> {
  /** The grid's full query (every `groupBy` level); its `range` equals `range`. */
  readonly query: Query<TRow>;
  /** Path of the group whose children are wanted, top level first; `[]` = the top-level groups. */
  readonly path: readonly GroupScopePart<TRow>[];
  /** Server offsets among the direct children, or a cursor of an answer of this method. */
  readonly range: TRange;
  readonly signal?: AbortSignal;
  readonly reason?: FetchReason;
}

export interface Adapter<TRow> extends RowIdResolverCapability<TRow> {
  readonly capabilities: AdapterCapabilities;
  readonly columns: readonly ColumnDef<TRow>[];
  /**
   * The adapter answers from memory: the grid searches with every key instead of waiting for a pause,
   * and may search columns that only have a value in the browser. An adapter that wraps another one
   * to make it slower or remote leaves this out.
   */
  readonly local?: boolean;
  /**
   * `ctx.reason` is informational: why the grid issued this request (INV-1, §7.4). Adapters may
   * log or ignore it; it never changes the query.
   */
  getRows(
    query: Query<TRow>,
    ctx?: { signal?: AbortSignal; reason?: FetchReason },
  ): Promise<GetRowsResult<TRow>>;
  /**
   * Pages the children of one group: groups (`kind: "grouped"`, with `groupCount`) above the last
   * `groupBy` level, rows (`kind: "flat"`, with `totalCount`) below it. Optional: without it the
   * grid calls `getRows` with the group's path added to the filter and the remaining `groupBy`, and does
   * not open a group whose path is no filter (`GroupingCapabilities.pathIsFilter`).
   */
  getGroupChildren?(req: GroupChildrenRequest<TRow>): Promise<GetRowsResult<TRow>>;
  /**
   * The group key of a row, when it differs from the value of the field (master plan §8.4.4b, R-APP-30):
   * what the path of its group has. The grid finds the group of a selected row with it. `row` is the whole
   * row, for a key that reads other fields too: the grid compares the keys before and after a live change
   * of a row that it knows, and reads the groups again when they differ. For a row that it does not know
   * the adapter sends a `row-update` with both versions, or `onInvalidate`. Without a row, `value` is a key.
   */
  normaliseGroupKey?(field: string, value: unknown, row?: TRow): unknown;
  /** @internal The id that the group of a saved id has now: `InMemoryAdapter` wrote other ones before. */
  readGroupId?(id: string): string;
  /**
   * Names the data behind this adapter: the same after a reload, another for another dataset, tenant
   * or entity. A saved select-all (or whole groups) is restored only over the same source. Without it
   * the grid can tell only that the adapter object is the same.
   */
  readonly sourceId?: string | undefined;
  /**
   * Lines of a parent row (tree rows, e.g. split items). Not part of the Query: never selected,
   * summed or counted. Used by a grid with the `childRows` option.
   */
  getChildren?(
    parentId: string,
    ctx: { readonly signal: AbortSignal },
  ): Promise<AdapterResult<readonly TRow[]>>;
  /** A row's number of child rows; default `row.childCount ?? 0`. */
  childCount?(row: TRow): number;
  subscribe?(observer: PatchObserver<TRow>): () => void;
  /**
   * @internal A model on the seam of the child rows that the first adapter of a grid brings along: the
   * edit channel of `@bmesh/editing` shows saved rows where the user edited them.
   */
  over?(rows: ChildRowsModel | undefined): ChildRowsModel;
  exportRows?(
    request: ExportRequest<TRow>,
    ctx?: { signal?: AbortSignal; reason?: FetchReason },
    /** The bare file, or what `AdapterExportResult` says: a file with its row count, or a job. */
  ): Promise<AdapterResult<Blob | string | Uint8Array | AdapterExportResult>>;
}
