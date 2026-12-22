import type {
  Adapter,
  GetRowsResponse,
  GetRowsResponseBase,
  GroupChildrenRequest,
} from "../adapter/adapter";
import {
  defaultInMemoryCapabilities,
  type AdapterCapabilities,
  type ExportFormat,
  type PaginationMode,
} from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import type { AggregateValue } from "../aggregates/aggregates";
import type {
  AggregationClause,
  FilterExpr,
  OffsetRange,
  Query,
  Range,
  SearchSpec,
  SortClause,
} from "../adapter/query";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { evaluateFilter, validateFilter } from "../filtering/evaluate-filter";
import type { SelectionFilter, SelectionSummary } from "../adapter/selection-filter";
import { aggregateRows } from "../grouping/aggregate";
import { aggregateByDimension } from "../grouping/aggregate-by-dimension";
import { groupKeyId, groupRows, type GroupChildren, type GroupRow } from "../grouping/group-rows";
import type { Patch, PatchObserver } from "../live/patch";
import { decodeCursor, encodeCursor } from "./cursor";
import { diffRows } from "./diff-rows";
import { exportCsv } from "./export-csv";
import { canonicalizeViewQuery } from "../grid/query-key";
import {
  createColumnValuesModel,
  createSearchPredicate,
  sortRowsByKeys,
  type ColumnValuesModel,
  type ResolvedSortClause,
} from "../values/column-values-model";

/**
 * Default null placement for sort clauses without `nulls` (master plan §8.1.4, D-23):
 * - `"nulls-last"` (default): null, undefined and "" last in both directions;
 * - `"nulls-first"`: first in both directions;
 * - `"nulls-last-asc"` (legacy v1): last ascending, first descending. The adapter then declares
 *   `sorting.nulls: "db-default"`, so the grid never claims always-last (INV-23).
 * `SortClause.nulls` always wins over the policy (except under the legacy policy).
 */
export type NullSortPolicy = "nulls-last" | "nulls-last-asc" | "nulls-first";

export interface InMemoryAdapterOptions<TRow> {
  rows: readonly TRow[];
  columns: readonly ColumnDef<TRow>[];
  getRowId: (row: TRow) => string;
  capabilities?: Partial<AdapterCapabilities>;
  pagination?: PaginationMode;
  nullSortPolicy?: NullSortPolicy;
  pinnedTop?: readonly TRow[];
  pinnedBottom?: readonly TRow[];
  /**
   * What a grouped `getRows` returns per group. `"paged"` (default): the group with its counts;
   * its children are paged by `getGroupChildren`. `"inline"`: every descendant is attached as
   * `GroupRow.children`, the shape of servers that answer with the whole tree at once.
   */
  groupChildren?: "paged" | "inline";
}

interface MaterializedRows<TRow> {
  rows: readonly TRow[];
  groupedRows: readonly GroupRow<TRow>[];
  /** Top-level aggregates over the full match (master plan §7.10, D-20). */
  aggregates?: Readonly<Record<string, AggregateValue>>;
  /** Row ids of `rows`, computed lazily once per materialised view. */
  ids?: readonly string[];
}

interface MaterializedCacheEntry<TRow> {
  key: string;
  version: number;
  value: MaterializedRows<TRow>;
}

/** Current + previous view. */
const MATERIALIZE_CACHE_CAPACITY = 2;

interface PaginatedRows<TItem> {
  rows: readonly TItem[];
  nextCursor?: string;
  prevCursor?: string;
}

const supportedExportFormats = /* @__PURE__ */ new Set<ExportFormat>(["csv"]);

const mergeCapabilities = (
  defaults: AdapterCapabilities,
  override: Partial<AdapterCapabilities> | undefined,
): AdapterCapabilities => {
  const merged = {
    ...defaults,
    ...override,
    filtering: { ...defaults.filtering, ...override?.filtering },
    sorting: { ...defaults.sorting, ...override?.sorting },
    ...(override?.search !== undefined || defaults.search !== undefined
      ? { search: override?.search ?? defaults.search }
      : {}),
    grouping: { ...defaults.grouping, ...override?.grouping },
    aggregations: { ...defaults.aggregations, ...override?.aggregations },
    mutations: { ...defaults.mutations, ...override?.mutations },
  };

  return {
    ...merged,
    exportFormats: merged.exportFormats.filter((format) => supportedExportFormats.has(format)),
  };
};

export class InMemoryAdapter<TRow> implements Adapter<TRow> {
  readonly capabilities: AdapterCapabilities;

  readonly columns: readonly ColumnDef<TRow>[];

  #rows: readonly TRow[];
  #lastQuery: Query<TRow> | undefined;
  #lastViewIds: readonly string[] | undefined;
  /** Bumped on every change to `#rows`; cached views are only valid for their own version. */
  #dataVersion = 0;
  /** Most recently used first. */
  #materializeCache: MaterializedCacheEntry<TRow>[] = [];
  #observers = new Set<PatchObserver<TRow>>();
  readonly #getRowId: (row: TRow) => string;
  readonly #pinnedTop: readonly TRow[];
  readonly #pinnedBottom: readonly TRow[];
  readonly #nullSortPolicy: NullSortPolicy;
  readonly #inlineGroupChildren: boolean;
  /** Resolved value roles per column (master plan §7.15, D-24). */
  readonly #values: ColumnValuesModel<TRow>;
  readonly #fieldColumns: Set<string>;

  constructor(options: InMemoryAdapterOptions<TRow>) {
    this.#rows = [...options.rows];
    this.columns = [...options.columns];
    this.#getRowId = options.getRowId;
    this.#pinnedTop = [...(options.pinnedTop ?? [])];
    this.#pinnedBottom = [...(options.pinnedBottom ?? [])];
    this.#nullSortPolicy = options.nullSortPolicy ?? "nulls-last";
    this.#inlineGroupChildren = options.groupChildren === "inline";
    this.#values = createColumnValuesModel(this.columns);
    this.#fieldColumns = new Set(
      this.columns.filter(isFieldBackedColumn).map((column) => column.field as string),
    );
    const defaults = defaultInMemoryCapabilities(options.pagination);
    this.capabilities = mergeCapabilities(
      {
        ...defaults,
        sorting: {
          ...defaults.sorting,
          nulls: this.#nullSortPolicy === "nulls-last-asc" ? "db-default" : "last",
        },
        aggregations: { ...defaults.aggregations, byDimension: true, totalsDelivery: "inline" },
        search: { fields: "any" },
      },
      options.capabilities,
    );
  }

  async getRows(
    query: Query<TRow>,
    ctx: { signal?: AbortSignal } = {},
  ): Promise<AdapterResult<GetRowsResponse<TRow>>> {
    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The query was aborted."));
    }

    const rangeValidation = this.#validateRange(query);
    if (!rangeValidation.ok) {
      return rangeValidation;
    }

    const materialized = this.#materialize(query);
    if (!materialized.ok) {
      return materialized;
    }

    const base: GetRowsResponseBase<TRow> = {
      pinnedTop: [...this.#pinnedTop],
      pinnedBottom: [...this.#pinnedBottom],
    };

    if (query.groupBy?.length) {
      const paginated = this.#paginate(materialized.value.groupedRows, query);
      if (!paginated.ok) {
        return paginated;
      }
      const groupWindow = paginated.value.rows.map((group) => this.#groupForResponse(group));
      if (this.capabilities.totalCount !== "none") {
        base.totalCount = materialized.value.rows.length;
        base.groupCount = materialized.value.groupedRows.length;
      }
      const { rows: _window, ...page } = paginated.value;
      const groups = groupWindow;
      if (materialized.value.aggregates) base.aggregates = materialized.value.aggregates;
      const response: GetRowsResponse<TRow> = {
        kind: "grouped",
        ...base,
        ...page,
        groups,
      };
      this.#lastQuery = query;
      // Grouped views are represented by an invalidate on setData, not row-level view patches.
      this.#lastViewIds = undefined;
      return ok(response);
    }

    const paginated = this.#paginate(materialized.value.rows, query);
    if (!paginated.ok) {
      return paginated;
    }
    if (this.capabilities.totalCount !== "none") {
      base.totalCount = materialized.value.rows.length;
    }
    if (materialized.value.aggregates) base.aggregates = materialized.value.aggregates;

    this.#lastQuery = query;
    this.#lastViewIds = this.#queryShapesRows(query)
      ? this.#viewIds(materialized.value)
      : undefined;
    return ok({ kind: "flat", ...base, ...paginated.value });
  }

  /**
   * One page of a group's children, read from the materialised view of the whole query: paging a
   * large group, or many groups, filters and groups the rows once.
   */
  async getGroupChildren(
    req: GroupChildrenRequest<TRow>,
  ): Promise<AdapterResult<GetRowsResponse<TRow>>> {
    const { path, range, signal } = req;
    const query: Query<TRow> = { ...req.query, range };
    if (path.length === 0) return this.getRows(query, signal ? { signal } : {});
    if (signal?.aborted) return err(gridError("aborted", "The query was aborted."));
    const rangeValidation = this.#validateRange(query);
    if (!rangeValidation.ok) return rangeValidation;
    const materialized = this.#materialize(query);
    if (!materialized.ok) return materialized;
    this.#lastQuery = query;
    this.#lastViewIds = undefined;

    let children: GroupChildren<TRow> = {
      kind: "groups",
      groups: materialized.value.groupedRows,
    };
    for (const part of path) {
      const id = groupKeyId(part.key);
      const group: GroupRow<TRow> | undefined =
        children.kind === "groups"
          ? children.groups.find((g) => g.field === part.field && groupKeyId(g.key) === id)
          : undefined;
      // The group emptied since the caller saw it: it has no children any more.
      children = group?.children ?? { kind: "rows", rows: [] };
      if (group === undefined && path.length < (query.groupBy?.length ?? 0)) {
        children = { kind: "groups", groups: [] };
      }
    }
    const counted = this.capabilities.totalCount !== "none";
    if (children.kind === "rows") {
      const page = this.#paginate(children.rows, query);
      if (!page.ok) return page;
      const totalCount = children.rows.length;
      return ok({ kind: "flat", ...page.value, ...(counted ? { totalCount } : {}) });
    }
    const page = this.#paginate(children.groups, query);
    if (!page.ok) return page;
    const { rows, ...cursorInfo } = page.value;
    const groupCount = children.groups.length;
    return ok({
      kind: "grouped",
      ...cursorInfo,
      groups: rows.map((group) => this.#groupForResponse(group)),
      ...(counted ? { groupCount } : {}),
    });
  }

  /** Group rows are shared with the cached view: consumers get copies. */
  #groupForResponse(group: GroupRow<TRow>): GroupRow<TRow> {
    if (this.#inlineGroupChildren) return { ...group };
    const { children, ...rest } = group;
    return children?.kind === "groups" ? { ...rest, childCount: children.groups.length } : rest;
  }

  subscribe(observer: PatchObserver<TRow>): () => void {
    this.#observers.add(observer);
    return () => {
      this.#observers.delete(observer);
    };
  }

  setData(nextRows: readonly TRow[]): readonly Patch<TRow>[] {
    const previousRows = this.#rows;
    const dataPatches = [...diffRows(previousRows, nextRows, this.columns, this.#getRowId)];
    let patches: Patch<TRow>[] = dataPatches;
    this.#rows = [...nextRows];
    this.#dataVersion++;
    this.#materializeCache = [];

    if (this.#lastQuery) {
      if (this.#lastQuery.groupBy?.length) {
        for (const observer of this.#observers) {
          observer.onInvalidate?.("Grouped query changed.");
        }
        this.#lastViewIds = [];
        return [];
      } else if (this.#queryShapesRows(this.#lastQuery)) {
        const view = this.#materialize(this.#lastQuery);
        if (view.ok) {
          const nextViewRows = view.value.rows;
          const nextViewIds = this.#viewIds(view.value);
          const previousViewIds = this.#lastViewIds ?? previousRows.map(this.#getRowId);
          patches = this.#mergeActiveViewPatches(
            dataPatches,
            previousRows,
            previousViewIds,
            nextViewRows,
          );
          this.#lastViewIds = nextViewIds;
        }
      } else {
        this.#lastViewIds = undefined;
      }
    }

    if (patches.length > 0) {
      for (const observer of this.#observers) {
        observer.onPatches?.(patches);
      }
    }

    return patches;
  }

  async exportRows(
    request: ExportRequest<TRow>,
    ctx: { signal?: AbortSignal } = {},
  ): Promise<AdapterResult<string>> {
    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The export was aborted."));
    }

    if (request.format !== "csv" || !this.capabilities.exportFormats.includes(request.format)) {
      return err(gridError("validation", `Export format "${request.format}" is not supported.`));
    }

    // ExportRequest omits range; reuse the view-shaping query fields with a full-extent range
    // so #materialize validates filter/sort/groupBy but we keep ALL matching rows (no #paginate).
    // `selectionFilter` describes exactly the rows to export, in place of the view's filter.
    const { selectionFilter } = request;
    const filter: FilterExpr<TRow> | undefined = selectionFilter
      ? selectionFilter.kind === "expr"
        ? selectionFilter.expr
        : selectionFilter
      : request.filter;
    const query: Query<TRow> = {
      range: this.#fullRange(),
      ...(filter !== undefined ? { filter } : {}),
      ...(request.sort !== undefined ? { sort: request.sort } : {}),
      ...(request.groupBy !== undefined ? { groupBy: request.groupBy } : {}),
      ...(request.aggregations !== undefined ? { aggregations: request.aggregations } : {}),
      ...(request.search !== undefined && !selectionFilter ? { search: request.search } : {}),
    };

    const materialized = this.#materialize(query);
    if (!materialized.ok) {
      return materialized;
    }

    // Grouped views export LEAF ROWS IN GROUP ORDER: flatten the grouped tree depth-first so
    // leaves stay clustered by group even when the active sort would interleave them globally
    // (design §5 Phase 15 / T0.8). Flat views export the sorted flat rows.
    let rows = query.groupBy?.length
      ? this.#flattenGroupLeaves(materialized.value.groupedRows)
      : materialized.value.rows;
    if (request.scope === "selection" && request.selection) {
      rows = this.#applySelection(rows, request.selection);
    }

    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The export was aborted."));
    }

    const exportRows = request.includePinned
      ? [...this.#pinnedTop, ...rows, ...this.#pinnedBottom]
      : rows;

    return ok(exportCsv(exportRows, this.columns));
  }

  // ─── Selection (RowIdResolverCapability, master plan §7.5) ───────────────────

  /** Ids of an offset range of the flat view, in display order. */
  async getRowIds(req: {
    readonly query: Query<TRow>;
    readonly range: OffsetRange;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<readonly string[]>> {
    if (req.signal.aborted) return err(gridError("aborted", "The query was aborted."));
    const view = this.#materialize(req.query);
    if (!view.ok) return view;
    const { offset, limit } = req.range;
    return ok(view.value.rows.slice(offset, offset + limit).map(this.#getRowId));
  }

  async countSelection(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<number>> {
    const rows = this.#selectedRows(req.filter, req.signal);
    return rows.ok ? ok(rows.value.length) : rows;
  }

  /** `hiddenCount` depends on the view, which the filter does not name: the grid asks `matches`. */
  async summariseSelection(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly dimensions: readonly AggregationClause<TRow>[];
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<SelectionSummary>> {
    const rows = this.#selectedRows(req.filter, req.signal);
    if (!rows.ok) return rows;
    return ok({
      count: rows.value.length,
      precision: "exact",
      hiddenCount: undefined,
      byDimension: req.dimensions.flatMap((clause) =>
        aggregateByDimension(rows.value, clause, this.columns),
      ),
      source: "adapter",
    });
  }

  async matches(req: {
    readonly query: Omit<Query<TRow>, "range">;
    readonly ids: readonly string[];
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<ReadonlySet<string>>> {
    if (req.signal.aborted) return err(gridError("aborted", "The query was aborted."));
    const { filter, search } = req.query;
    const idIn: FilterExpr<TRow> = { kind: "id-in", ids: req.ids };
    const view = this.#materialize({
      range: this.#fullRange(),
      filter: filter ? { kind: "and", children: [idIn, filter] } : idIn,
      ...(search ? { search } : {}),
    });
    return view.ok ? ok(new Set(view.value.rows.map(this.#getRowId))) : view;
  }

  #selectedRows(
    filter: SelectionFilter<TRow>,
    signal: AbortSignal,
  ): AdapterResult<readonly TRow[]> {
    if (signal.aborted) return err(gridError("aborted", "The query was aborted."));
    if (filter.kind === "false") return ok([]);
    const view = this.#materialize({ range: this.#fullRange(), filter: filter.expr });
    return view.ok ? ok(view.value.rows) : view;
  }

  #fullRange(): Range {
    return this.capabilities.pagination === "offset"
      ? { kind: "offset", offset: 0, limit: Number.MAX_SAFE_INTEGER }
      : { kind: "cursor", direction: "next", limit: Number.MAX_SAFE_INTEGER };
  }

  /** Depth-first flatten of a grouped tree to its leaf rows, preserving group clustering. */
  #flattenGroupLeaves(groups: readonly GroupRow<TRow>[]): readonly TRow[] {
    const leaves: TRow[] = [];
    const visit = (nodes: readonly GroupRow<TRow>[]): void => {
      for (const node of nodes) {
        const children = node.children;
        if (!children) continue;
        if (children.kind === "groups") {
          visit(children.groups);
        } else {
          leaves.push(...children.rows);
        }
      }
    };
    visit(groups);
    return leaves;
  }

  #applySelection(
    rows: readonly TRow[],
    selection: NonNullable<ExportRequest<TRow>["selection"]>,
  ): readonly TRow[] {
    if (selection.kind === "explicit") {
      const ids = new Set(selection.rowIds);
      return rows.filter((row) => ids.has(this.#getRowId(row)));
    }
    const excluded = new Set(selection.excludedRowIds);
    return rows.filter((row) => !excluded.has(this.#getRowId(row)));
  }

  #materialize(query: Query<TRow>): AdapterResult<MaterializedRows<TRow>> {
    const validation = this.#validateQuery(query);
    if (!validation.ok) {
      return validation;
    }

    const cacheKey = this.#queryShapesRows(query) ? this.#materializeKey(query) : undefined;
    if (cacheKey !== undefined) {
      const index = this.#materializeCache.findIndex(
        (entry) => entry.key === cacheKey && entry.version === this.#dataVersion,
      );
      if (index !== -1) {
        const [hit] = this.#materializeCache.splice(index, 1);
        this.#materializeCache.unshift(hit as MaterializedCacheEntry<TRow>);
        return ok((hit as MaterializedCacheEntry<TRow>).value);
      }
    }

    let rows: readonly TRow[] =
      query.filter === undefined
        ? this.#rows
        : this.#rows.filter((row) =>
            evaluateFilter(query.filter, row, {
              columns: this.columns,
              capabilities: this.capabilities,
              getRowId: this.#getRowId,
            }),
          );
    const search = this.#searchPredicate(query.search);
    if (search) rows = rows.filter(search);
    rows = query.sort?.length ? this.#sortRows(rows, query.sort) : rows;
    const groupedRows = query.groupBy?.length
      ? groupRows(rows, query.groupBy, query.aggregations, this.columns)
      : [];
    const value: MaterializedRows<TRow> = { rows, groupedRows };
    if (query.aggregations?.length) {
      value.aggregates = aggregateRows(rows, query.aggregations, this.columns) as Readonly<
        Record<string, AggregateValue>
      >;
    }
    if (cacheKey !== undefined) {
      this.#materializeCache.unshift({ key: cacheKey, version: this.#dataVersion, value });
      this.#materializeCache.length = Math.min(
        this.#materializeCache.length,
        MATERIALIZE_CACHE_CAPACITY,
      );
    }
    return ok(value);
  }

  /**
   * Canonical view key (filter, sort incl. nulls, groupBy, aggregations incl. `by`, search), or
   * undefined when not cacheable.
   */
  #materializeKey(query: Query<TRow>): string | undefined {
    const view = canonicalizeViewQuery(query);
    if (!view.ok) return undefined;
    // The canonical form sorts aggregations; their order shapes the result objects, so keep it.
    const aggregations = query.aggregations?.map(
      (a) => `${a.function}:${a.field ?? ""}:${a.as}:${JSON.stringify(a.by ?? null)}`,
    );
    const nulls = query.sort?.map((clause) => clause.nulls ?? "").join(",") ?? "";
    const search = this.#activeSearch(query.search);
    const searchKey = search ? JSON.stringify([search.text, [...search.fields]]) : "";
    return `${view.value}|${aggregations?.join(",") ?? ""}|${nulls}|${searchKey}`;
  }

  /** The search to apply, or undefined when absent or blank after trim (master plan §8.2.1). */
  #activeSearch(search: SearchSpec | undefined): SearchSpec | undefined {
    return search && search.text.trim() !== "" ? search : undefined;
  }

  /**
   * Case-insensitive substring over the query's fields (master plan §8.2, OD-13). The adapter has
   * no notion of visibility: hidden searchable columns are searched when the query names them.
   */
  #searchPredicate(search: SearchSpec | undefined): ((row: TRow) => boolean) | undefined {
    const active = this.#activeSearch(search);
    if (!active) return undefined;
    const fields = active.fields.flatMap((field) => {
      const searchText = this.#values.get(field)?.searchText;
      return searchText ? [searchText] : [];
    });
    return createSearchPredicate(active.text, fields);
  }

  #viewIds(view: MaterializedRows<TRow>): readonly string[] {
    view.ids ??= view.rows.map(this.#getRowId);
    return view.ids;
  }

  /**
   * Sorts by each clause's resolved `sortValue` (master plan §7.15), keys precomputed once per
   * (rows, sort) (RK-16); nulls per `SortClause.nulls`, default last in both directions; ties by
   * row id (master plan §8.1.4, D-23).
   */
  #sortRows(rows: readonly TRow[], sort: readonly SortClause<TRow>[] = []): readonly TRow[] {
    if (sort.length === 0) return rows;
    const clauses = sort.map((clause): ResolvedSortClause<TRow> => {
      const sortValue = this.#values.get(clause.field)
        ?.sortValue as ResolvedSortClause<TRow>["sortValue"];
      const nulls =
        this.#nullSortPolicy === "nulls-last-asc"
          ? clause.direction === "asc"
            ? "last"
            : "first"
          : (clause.nulls ?? (this.#nullSortPolicy === "nulls-first" ? "first" : "last"));
      return { sortValue, direction: clause.direction, nulls };
    });
    return sortRowsByKeys(rows, clauses, this.#getRowId);
  }

  #queryShapesRows(query: Query<TRow>): boolean {
    return (
      query.filter !== undefined ||
      !!query.sort?.length ||
      !!query.groupBy?.length ||
      this.#activeSearch(query.search) !== undefined
    );
  }

  #paginate<TItem>(
    rows: readonly TItem[],
    query: Query<TRow>,
  ): AdapterResult<PaginatedRows<TItem>> {
    if (query.range.kind === "offset") {
      return ok({ rows: rows.slice(query.range.offset, query.range.offset + query.range.limit) });
    }

    const cursorOffset = query.range.cursor ? decodeCursor(query.range.cursor) : ok(0);
    if (!cursorOffset.ok) {
      return cursorOffset;
    }

    const start =
      query.range.direction === "next"
        ? cursorOffset.value
        : Math.max(0, cursorOffset.value - query.range.limit);
    const end = Math.min(rows.length, start + query.range.limit);

    const response: PaginatedRows<TItem> = {
      rows: rows.slice(start, end),
    };
    if (end < rows.length) {
      response.nextCursor = encodeCursor(end);
    }
    if (start > 0) {
      response.prevCursor = encodeCursor(start);
    }
    return ok(response);
  }

  #validateQuery(query: Query<TRow>): AdapterResult<void> {
    const filterValidation = validateFilter(query.filter, {
      columns: this.columns,
      capabilities: this.capabilities,
    });
    if (!filterValidation.ok) {
      return filterValidation;
    }

    if (query.sort?.length) {
      if (!this.capabilities.sorting.enabled) {
        return err(gridError("validation", "Sorting is not supported by this adapter."));
      }
      if (!this.capabilities.sorting.multi && query.sort.length > 1) {
        return err(gridError("validation", "Multi-sort is not supported by this adapter."));
      }
      for (const clause of query.sort) {
        if (!this.#values.get(clause.field)?.sortValue) {
          return err(gridError("validation", `Unknown sort field "${clause.field}".`));
        }
        if (clause.nulls === "first" && this.capabilities.sorting.nulls === "db-default") {
          return err(gridError("validation", "This adapter does not honour SortClause.nulls."));
        }
      }
    }

    const search = this.#activeSearch(query.search);
    if (search) {
      const supported = this.capabilities.search;
      if (!supported) {
        return err(gridError("validation", "Search is not supported by this adapter."));
      }
      for (const field of search.fields) {
        const resolved = this.#values.get(field);
        if (!resolved) {
          return err(gridError("validation", `Unknown search field "${field}".`));
        }
        if (!resolved.searchText) {
          return err(gridError("validation", `Field "${field}" is not searchable.`));
        }
        if (supported.fields !== "any" && !supported.fields.includes(field)) {
          return err(gridError("validation", `Search on "${field}" is not supported.`));
        }
      }
    }

    if (query.groupBy?.length) {
      if (!this.capabilities.grouping.enabled) {
        return err(gridError("validation", "Grouping is not supported by this adapter."));
      }
      if (
        this.capabilities.grouping.maxDepth !== undefined &&
        query.groupBy.length > this.capabilities.grouping.maxDepth
      ) {
        return err(gridError("validation", "Grouping depth exceeds adapter capabilities."));
      }
      for (const clause of query.groupBy) {
        if (!this.#fieldColumns.has(clause.field)) {
          return err(gridError("validation", `Unknown group field "${clause.field}".`));
        }
      }
    }

    if (query.aggregations?.length) {
      if (!this.capabilities.aggregations.enabled) {
        return err(gridError("validation", "Aggregations are not supported by this adapter."));
      }
      for (const aggregation of query.aggregations) {
        if (!this.capabilities.aggregations.functions.includes(aggregation.function)) {
          return err(
            gridError("validation", `Aggregation "${aggregation.function}" is not supported.`),
          );
        }
        if (
          aggregation.function !== "count" &&
          (!aggregation.field || !this.#fieldColumns.has(aggregation.field))
        ) {
          return err(
            gridError("validation", `Unknown aggregation field "${aggregation.field ?? ""}".`),
          );
        }
        if (aggregation.by !== undefined) {
          if (!this.capabilities.aggregations.byDimension) {
            return err(
              gridError(
                "validation",
                "Per-dimension aggregation is not supported by this adapter.",
              ),
            );
          }
          const dimensions = typeof aggregation.by === "string" ? [aggregation.by] : aggregation.by;
          for (const dimension of dimensions) {
            if (!this.#values.get(dimension)) {
              return err(gridError("validation", `Unknown aggregation dimension "${dimension}".`));
            }
          }
        }
      }
    }

    return ok(undefined);
  }

  #validateRange(query: Query<TRow>): AdapterResult<void> {
    if (query.range.kind !== this.capabilities.pagination) {
      return err(
        gridError("validation", `Adapter uses ${this.capabilities.pagination} pagination.`),
      );
    }

    if (query.range.limit < 0) {
      return err(gridError("validation", "Range limit must be greater than or equal to zero."));
    }

    if (query.range.kind === "offset" && query.range.offset < 0) {
      return err(gridError("validation", "Range offset must be greater than or equal to zero."));
    }

    return ok(undefined);
  }

  #mergeActiveViewPatches(
    dataPatches: readonly Patch<TRow>[],
    previousRows: readonly TRow[],
    previousViewIds: readonly string[],
    nextViewRows: readonly TRow[],
  ): Patch<TRow>[] {
    const previousViewSet = new Set(previousViewIds);
    const nextViewIds = nextViewRows.map(this.#getRowId);
    const nextViewSet = new Set(nextViewIds);
    const previousById = new Map(previousRows.map((row) => [this.#getRowId(row), row]));
    const previousIndexById = new Map(previousViewIds.map((rowId, index) => [rowId, index]));

    const patches = dataPatches.filter((patch) => {
      if (patch.kind === "cell-update" || patch.kind === "row-update") {
        return previousViewSet.has(patch.rowId) && nextViewSet.has(patch.rowId);
      }
      return false;
    });

    for (const [index, rowId] of previousViewIds.entries()) {
      if (!nextViewSet.has(rowId)) {
        patches.push({ kind: "row-delete", rowId, row: previousById.get(rowId) as TRow, index });
      }
    }

    for (const [index, row] of nextViewRows.entries()) {
      const rowId = this.#getRowId(row);
      if (!previousViewSet.has(rowId)) {
        patches.push({ kind: "row-insert", rowId, row, index });
      }
    }

    for (const [toIndex, rowId] of nextViewIds.entries()) {
      const fromIndex = previousIndexById.get(rowId) ?? -1;
      if (fromIndex !== -1 && fromIndex !== toIndex) {
        patches.push({ kind: "row-move", rowId, fromIndex, toIndex });
      }
    }

    return patches;
  }
}

export const aggregateInMemoryRows = aggregateRows;
