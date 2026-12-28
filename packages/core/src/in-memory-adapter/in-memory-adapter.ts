import { viewFacets } from "../query/view-facets";
import type {
  Adapter,
  GetRowsResponse,
  GetRowsResponseBase,
  GroupChildrenRequest,
} from "../adapter/adapter";
import {
  defaultInMemoryCapabilities,
  type AdapterCapabilities,
  type PaginationMode,
} from "../adapter/capabilities";
import { listProblem } from "../adapter/check-answer";
import { err, gridError, invalid, ok, type AdapterResult, type GridError } from "../adapter/errors";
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
import {
  isFieldBackedColumn,
  type ColumnDef,
  type FieldBackedColumnDef,
} from "../columns/column-def";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { rowTest } from "../filtering/evaluate-filter";
import type { SelectionFilter, SelectionSummary } from "../adapter/selection-filter";
import { aggregateRows } from "../grouping/aggregate";
import { aggregateByDimension } from "../grouping/aggregate-by-dimension";
import {
  groupColumnOf,
  groupKeyId,
  groupRows,
  type GroupChildren,
  type GroupRow,
} from "../grouping/group-rows";
import type { Patch, PatchObserver } from "../live/patch";
import { decodeCursor, encodeCursor, type CursorPayload } from "./cursor";
import { structuralSteps } from "../live/structural-steps";
import { changedCells } from "./diff-rows";
import { exportCsv } from "./export-csv";
import { fitClauses, partMisfit, type QueryMisfit } from "../query/check-query";
import { queryKeyOf } from "../query/canonical-key";
import type { ColumnComputer, RowSource } from "./compute-columns";
import { groupKeyReader } from "../values/read-value";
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
 * - `"nulls-last-asc"` (legacy): last ascending, first descending. The adapter then declares
 *   `sorting.nulls: "db-default"`, so the grid never claims always-last (INV-23).
 * `SortClause.nulls` always wins over the policy (except under the legacy policy).
 */
export type NullSortPolicy = "nulls-last" | "nulls-last-asc" | "nulls-first";

export interface InMemoryAdapterOptions<TRow> {
  /**
   * Each row has an id of its own. Rows that do not are not shown: every read answers with a
   * `validation` error that says what is wrong, until `setData` brings good ones.
   */
  rows: readonly TRow[];
  columns: readonly ColumnDef<TRow>[];
  /** A text that is not empty, and another one for each row. */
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
  /**
   * Answers `Query.computedColumns`: `computeColumns((column, row) => …)`. Without it the adapter
   * declares no `computedColumns` capability.
   */
  computedColumns?: ColumnComputer<TRow>;
}

interface MaterializedRows<TRow> {
  rows: readonly TRow[];
  groupedRows: readonly GroupRow<TRow>[];
  /** Top-level aggregates over the full match (master plan §7.10, D-20). */
  aggregates?: Readonly<Record<string, AggregateValue>>;
}

interface MaterializedCacheEntry<TRow> {
  key: string;
  value: MaterializedRows<TRow>;
}

/** Current + previous view. */
const MATERIALIZE_CACHE_CAPACITY = 2;

interface PaginatedRows<TItem> {
  rows: readonly TItem[];
  nextCursor?: string;
  prevCursor?: string;
}

/** Changes that are kept for the cursors of the current view. */
const MAX_STEPS = 10_000;

const mergeCapabilities = (
  defaults: AdapterCapabilities,
  override: Partial<AdapterCapabilities> | undefined,
): AdapterCapabilities => ({
  ...defaults,
  ...override,
  filtering: { ...defaults.filtering, ...override?.filtering },
  sorting: { ...defaults.sorting, ...override?.sorting },
  search: override?.search ?? defaults.search!,
  grouping: { ...defaults.grouping, ...override?.grouping },
  aggregations: { ...defaults.aggregations, ...override?.aggregations },
  exportFormats: (override?.exportFormats ?? defaults.exportFormats).filter((f) => f === "csv"),
});

export class InMemoryAdapter<TRow> implements Adapter<TRow> {
  readonly capabilities: AdapterCapabilities;

  readonly columns: readonly ColumnDef<TRow>[];

  /** Answers at once: the grid does not debounce a search. */
  readonly local = true;

  #rows: readonly TRow[];
  /**
   * The rows of a list by their ids: the check that each has one of its own makes it, and `setData`
   * compares two lists with it. Kept for as long as the list itself is.
   */
  readonly #ids = new WeakMap<readonly TRow[], ReadonlyMap<string, TRow>>();
  readonly #computer: ColumnComputer<TRow> | undefined;
  #lastQuery: Query<TRow> | undefined;
  /** The view of `#lastQuery`, and what came, went and moved in it: a cursor follows these steps. */
  #view = { key: "", first: 0, steps: [] as Patch<TRow>[] };
  /** Bumped on every change to `#rows`, for the cursors of before; the cached views go with it. */
  #dataVersion = 0;
  /** Most recently used first. */
  #materializeCache: MaterializedCacheEntry<TRow>[] = [];
  /** @internal The grids that listen. */
  protected readonly _observers = new Set<PatchObserver<TRow>>();
  readonly #getRowId: (row: TRow) => string;
  readonly #pinnedTop: readonly TRow[];
  readonly #pinnedBottom: readonly TRow[];
  readonly #nullSortPolicy: NullSortPolicy;
  readonly #inlineGroupChildren: boolean;
  /** Resolved value roles per column (master plan §7.15, D-24). */
  readonly #values: ColumnValuesModel<TRow>;
  /** Computed columns that a grid asked for, by field: only a query has them. */
  readonly #computed = new Map<string, FieldBackedColumnDef<TRow>>();

  constructor(options: InMemoryAdapterOptions<TRow>) {
    this.columns = [...options.columns];
    this.#getRowId = options.getRowId;
    // The first read checks them: adapters are often made while a page renders, where a throw would take
    // the whole page down.
    this.#rows = options.rows && [...options.rows];
    this.#pinnedTop = [...(options.pinnedTop ?? [])];
    this.#pinnedBottom = [...(options.pinnedBottom ?? [])];
    this.#nullSortPolicy = options.nullSortPolicy ?? "nulls-last";
    this.#inlineGroupChildren = options.groupChildren === "inline";
    this.#values = createColumnValuesModel(this.columns);
    this.#computer = options.computedColumns;
    const defaults = defaultInMemoryCapabilities(options.pagination);
    this.capabilities = mergeCapabilities(
      {
        ...defaults,
        sorting: {
          ...defaults.sorting,
          nulls: this.#nullSortPolicy === "nulls-last-asc" ? "db-default" : "last",
        },
        aggregations: { ...defaults.aggregations, byDimension: true },
        search: { fields: "any", ignoresCase: true },
        ...(options.computedColumns ? { computedColumns: true } : {}),
      },
      options.capabilities,
    );
  }

  async getRows(
    query: Query<TRow>,
    ctx: { signal?: AbortSignal; reason?: FetchReason } = {},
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

    // What the grid reads next to its view, such as ticked rows by id, does not change the view that
    // live changes are about.
    const isView = ctx.reason?.kind !== "aux";
    if (isView) {
      this.#lastQuery = query;
      const key = this.#materializeKey(query) ?? "";
      if (key !== this.#view.key) this.#newView(key);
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
      return ok(response);
    }

    const paginated = this.#paginate(materialized.value.rows, query, isView);
    if (!paginated.ok) {
      return paginated;
    }
    if (this.capabilities.totalCount !== "none") {
      base.totalCount = materialized.value.rows.length;
    }
    if (materialized.value.aggregates) base.aggregates = materialized.value.aggregates;

    return ok({ kind: "flat", ...base, ...paginated.value });
  }

  /**
   * One page of a group's children, read from the materialised view of the whole query: paging a
   * large group, or many groups, filters and groups the rows once.
   */
  async getGroupChildren(
    req: GroupChildrenRequest<TRow, Range>,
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

    let children: GroupChildren<TRow> = {
      kind: "groups",
      groups: materialized.value.groupedRows,
    };
    for (const [level, part] of path.entries()) {
      const id = groupKeyId(this.normaliseGroupKey(part.field, part.key));
      const group: GroupRow<TRow> | undefined =
        children.kind === "groups"
          ? children.groups.find(
              (g) => g.field === part.field && groupKeyId(g.path[level]!.key) === id,
            )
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

  /**
   * The key of the group that a row is in: the value that a filter on the field compares, in one form for
   * all that are equal to it. Without a row, of a value that a filter would compare.
   */
  normaliseGroupKey(field: string, value: unknown, row?: TRow): unknown {
    const column = this.#computed.get(field) ?? groupColumnOf(this.columns, field);
    if (!column) return value;
    return groupKeyReader(column)(
      row !== undefined && column.filterValue ? column.filterValue(row) : value,
    );
  }

  /** Group rows are shared with the cached view: consumers get copies. */
  #groupForResponse(group: GroupRow<TRow>): GroupRow<TRow> {
    if (this.#inlineGroupChildren) return { ...group };
    const { children, ...rest } = group;
    return children?.kind === "groups" ? { ...rest, childCount: children.groups.length } : rest;
  }

  subscribe(observer: PatchObserver<TRow>): () => void {
    this._observers.add(observer);
    return () => {
      this._observers.delete(observer);
    };
  }

  /**
   * Replaces the rows and tells every grid what changed. Rows without an id of their own are refused
   * before anything changes: it throws an `Error` that is a `GridError` too, and the rows of before stay.
   */
  setData(nextRows: readonly TRow[]): readonly Patch<TRow>[] {
    const given = nextRows && [...nextRows];
    const refused = this.#problemOf(given);
    if (refused)
      throw Object.assign(new Error(refused), { kind: "validation" } satisfies Partial<GridError>);
    const last = this.#lastQuery;
    const isGrouped = !!last?.groupBy?.length;
    // The rows of a grouped view in their order: what its groups are made of.
    const rowsOf = last && isGrouped ? { ...last, groupBy: [], aggregations: [] } : last;
    const query =
      rowsOf && this.#computer
        ? this.#computer.live(this.#values, rowsOf, this._observers.size > 1)
        : rowsOf;
    // A cursor of a list of groups cannot follow a row to another group. A grid that got an error for its
    // rows has none that steps could start from.
    const canTell =
      !this.#problemOf(this.#rows) &&
      (!last || query !== undefined) &&
      !(isGrouped && this.capabilities.pagination === "cursor");
    const previous = canTell ? this.#rowsOf(query) : [];
    const previousById = this.#byId(previous);
    const before = canTell ? this.#sourceOf(query).rows : [];
    this.#rows = given;
    this.#dataVersion++;
    this.#materializeCache = [];
    const next = canTell ? this.#rowsOf(query) : [];
    const nextById = this.#byId(next);
    const steps = canTell ? structuralSteps(previousById, nextById) : undefined;
    // Or most rows went to another place: the view is read again. So is a grouped one in which rows came,
    // went or moved. Whether new values change its groups is for the grid to say (ADR-0003).
    if (!steps || (isGrouped && steps.length > 0)) {
      this.#newView();
      for (const observer of this._observers) observer.onInvalidate?.();
      return [];
    }
    // Also so that they fit in the arguments of a call.
    if (this.#view.steps.length + steps.length > MAX_STEPS) this.#newView();
    else this.#view.steps.push(...steps);
    const { columns, rows } = this.#sourceOf(query);
    const patches = [
      ...changedCells(previousById, nextById, columns, (field, row) =>
        groupKeyId(this.normaliseGroupKey(field, undefined, row)),
      ),
      ...steps,
    ];
    const id = this.#getRowId;
    // Rows that changed and that this view does not show, or that have another place in it: an empty
    // push says so, for a grid that shows another view.
    const isTold =
      steps.length > 0 ||
      (before.length === rows.length &&
        rows.every((row, i) => {
          const was = before[i]!;
          return row === was || (previousById.has(id(row)) && id(row) === id(was));
        }));
    for (const observer of this._observers) {
      if (patches.length > 0) observer.onPatches?.(patches, last);
      if (!isTold) observer.onPatches?.([], last);
    }
    return patches;
  }

  async exportRows(
    request: ExportRequest<TRow>,
    ctx: { signal?: AbortSignal } = {},
  ): Promise<AdapterResult<string>> {
    if (ctx.signal?.aborted) {
      return err(gridError("aborted", "The query was aborted."));
    }

    if (!this.capabilities.exportFormats.includes(request.format)) {
      return invalid(`Export format "${request.format}" is not supported.`);
    }

    // ExportRequest omits range; reuse the view-shaping query fields with a full-extent range
    // so #materialize validates filter/sort/groupBy but we keep ALL matching rows (no #paginate).
    // `selectionFilter` describes exactly the rows to export, in place of the view's filter.
    const { selectionFilter } = request;
    const filter: FilterExpr<TRow> | undefined =
      selectionFilter?.kind === "expr" ? selectionFilter.expr : (selectionFilter ?? request.filter);
    const query: Query<TRow> = {
      range: this.#fullRange(),
      ...viewFacets({ ...request, filter, search: selectionFilter ? undefined : request.search }),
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
    if (request.scope === "selection" && !selectionFilter) {
      rows = this.#applySelection(rows, request.selection);
    }

    const exportRows = request.includePinned
      ? [...this.#pinnedTop, ...rows, ...this.#pinnedBottom]
      : rows;

    return ok(exportCsv(exportRows, this.#sourceOf(query).columns, request.csv));
  }

  // ─── Selection (RowIdResolverCapability, master plan §7.5) ───────────────────

  /** Ids of an offset range of the flat view, in display order. */
  async getRowIds(req: {
    readonly query: Query<TRow>;
    readonly range: OffsetRange;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<readonly string[]>> {
    const { range } = req;
    // Cursor pages have none by offset: the rows up to the end of the range are read, and cut.
    const skip = this.capabilities.pagination === "cursor" ? range.offset : undefined;
    // Next to the view of the grid, so live changes stay about that one.
    const page = await this.getRows(
      {
        ...req.query,
        range:
          skip === undefined
            ? range
            : { kind: "cursor", direction: "next", limit: skip + range.limit },
      },
      { signal: req.signal, reason: { kind: "aux", op: "resolve-range" } },
    );
    if (!page.ok) return page;
    return ok(page.value.kind === "flat" ? page.value.rows.slice(skip).map(this.#getRowId) : []);
  }

  async countSelection(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<number>> {
    const summary = await this.summariseSelection({ ...req, dimensions: [] });
    return summary.ok ? ok(summary.value.count) : summary;
  }

  /** `hiddenCount` depends on the view, which the filter does not name: the grid asks `matches`. */
  async summariseSelection(req: {
    readonly filter: SelectionFilter<TRow>;
    readonly dimensions: readonly AggregationClause<TRow>[];
    readonly signal: AbortSignal;
  }): Promise<AdapterResult<SelectionSummary>> {
    const { filter, signal } = req;
    const rows = this.#matching({ filter: filter.kind === "expr" ? filter.expr : filter }, signal);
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
    const { filter, search } = req.query;
    const idIn: FilterExpr<TRow> = { kind: "id-in", ids: req.ids };
    const children = filter ? [idIn, filter] : [idIn];
    const rows = this.#matching(
      { filter: { kind: "and", children }, ...(search && { search }) },
      req.signal,
    );
    return rows.ok ? ok(new Set(rows.value.map(this.#getRowId))) : rows;
  }

  #matching(
    query: Omit<Query<TRow>, "range">,
    signal: AbortSignal,
  ): AdapterResult<readonly TRow[]> {
    if (signal.aborted) return err(gridError("aborted", "The query was aborted."));
    const view = this.#materialize({ range: this.#fullRange(), ...query });
    return view.ok ? ok(view.value.rows) : view;
  }

  #fullRange(): Range {
    const { pagination: kind } = this.capabilities;
    return { kind, offset: 0, direction: "next", limit: Number.MAX_SAFE_INTEGER };
  }

  /** Depth-first flatten of a grouped tree to its leaf rows, preserving group clustering. */
  #flattenGroupLeaves(groups: readonly GroupRow<TRow>[]): readonly TRow[] {
    return groups.flatMap(({ children }) =>
      children?.kind === "groups"
        ? this.#flattenGroupLeaves(children.groups)
        : (children?.rows ?? []),
    );
  }

  #applySelection(
    rows: readonly TRow[],
    /** Without one nothing is chosen: that is no rows, never all of them. */
    selection: ExportRequest<TRow>["selection"],
  ): readonly TRow[] {
    const isList = selection?.kind !== "all-matching";
    const ids = new Set(isList ? selection?.rowIds : selection.excludedRowIds);
    return rows.filter((row) => ids.has(this.#getRowId(row)) === isList);
  }

  /** The rows and columns a query reads: the adapter's own, plus its computed columns. */
  #sourceOf(query: Query<TRow> | undefined): RowSource<TRow> {
    const own = { rows: this.#rows, columns: this.columns, values: this.#values };
    const source = this.#computer?.source(own, query?.computedColumns ?? []) ?? own;
    for (const { id } of query?.computedColumns ?? []) {
      const column = source.columns.find((other) => other.id === id);
      if (column && isFieldBackedColumn(column)) this.#computed.set(column.field, column);
    }
    return source;
  }

  #materialize(query: Query<TRow>): AdapterResult<MaterializedRows<TRow>> {
    const refused = this.#problemOf(this.#rows);
    if (refused) return invalid(refused);
    const source = this.#sourceOf(query);
    const validation = this.#validateQuery(query, source);
    if (!validation.ok) {
      return validation;
    }

    const cacheKey = this.#queryShapesRows(query) ? this.#materializeKey(query) : undefined;
    if (cacheKey !== undefined) {
      const hit = this.#materializeCache.find((entry) => entry.key === cacheKey);
      if (hit) {
        this.#remember(hit);
        return ok(hit.value);
      }
    }

    const { columns } = source;
    let rows: readonly TRow[] =
      query.filter === undefined
        ? source.rows
        : source.rows.filter(rowTest(query.filter, { columns, getRowId: this.#getRowId }));
    const search = this.#searchPredicate(query.search, source);
    if (search) rows = rows.filter(search);
    rows = query.sort?.length ? this.#sortRows(rows, query.sort, source) : rows;
    const groupedRows = query.groupBy?.length
      ? groupRows(rows, query.groupBy, query.aggregations, columns)
      : [];
    const value: MaterializedRows<TRow> = { rows, groupedRows };
    if (query.aggregations?.length) {
      value.aggregates = aggregateRows(rows, query.aggregations, columns) as Readonly<
        Record<string, AggregateValue>
      >;
    }
    if (cacheKey !== undefined) this.#remember({ key: cacheKey, value });
    return ok(value);
  }

  /** Puts a view first in the cache; the one used longest ago goes. */
  #remember(view: MaterializedCacheEntry<TRow>): void {
    const others = this.#materializeCache.filter((entry) => entry !== view);
    this.#materializeCache = [view, ...others].slice(0, MATERIALIZE_CACHE_CAPACITY);
  }

  /** Canonical view key, or undefined when not cacheable. */
  #materializeKey(query: Query<TRow>): string | undefined {
    const view = queryKeyOf(query, "rows");
    if (!view.ok) return undefined;
    // An omitted `nulls` follows the adapter's policy, and the order of the aggregations shapes the
    // result objects: the canonical key keeps neither.
    const nulls = query.sort?.map((clause) => clause.nulls);
    const aggregations = query.aggregations?.map((a) => [a.function, a.field, a.as, a.by]);
    return `${view.value}|${JSON.stringify([nulls, aggregations])}`;
  }

  /** The search to apply, or undefined when absent or blank after trim (master plan §8.2.1). */
  #activeSearch(search: SearchSpec | undefined): SearchSpec | undefined {
    return search?.text.trim() ? search : undefined;
  }

  /**
   * Case-insensitive substring over the query's fields (master plan §8.2, OD-13). The adapter has
   * no notion of visibility: hidden searchable columns are searched when the query names them.
   */
  #searchPredicate(
    search: SearchSpec | undefined,
    { values }: RowSource<TRow>,
  ): ((row: TRow) => boolean) | undefined {
    const active = this.#activeSearch(search);
    if (!active) return undefined;
    const fields = active.fields.flatMap((field) => {
      const searchText = values.get(field)?.searchText;
      return searchText ? [searchText] : [];
    });
    return createSearchPredicate(active.text, fields);
  }

  /**
   * Sorts by each clause's resolved `sortValue` (master plan §7.15), keys precomputed once per
   * (rows, sort) (RK-16); nulls per `SortClause.nulls`, default last in both directions; ties by
   * row id (master plan §8.1.4, D-23).
   */
  #sortRows(
    rows: readonly TRow[],
    sort: readonly SortClause<TRow>[],
    { values }: RowSource<TRow>,
  ): readonly TRow[] {
    const clauses = sort.map((clause): ResolvedSortClause<TRow> => {
      const sortValue = values.get(clause.field)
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

  /** What is wrong with the ids of a list that an app gave; each list is looked at once. */
  #problemOf(rows: readonly TRow[]): string | undefined {
    if (this.#ids.has(rows)) return undefined;
    const byId = new Map<string, TRow>();
    const problem = listProblem(rows, this.#getRowId, [], false, byId);
    if (!problem) this.#ids.set(rows, byId);
    return problem;
  }

  #byId(rows: readonly TRow[]): ReadonlyMap<string, TRow> {
    let byId = this.#ids.get(rows);
    if (!byId) {
      byId = new Map(rows.map((row) => [this.#getRowId(row), row]));
      this.#ids.set(rows, byId);
    }
    return byId;
  }

  /** The rows of a flat view, in its order. */
  #rowsOf(query: Query<TRow> | undefined): readonly TRow[] {
    const view = query && this.#materialize(query);
    return view?.ok ? view.value.rows : this.#sourceOf(query).rows;
  }

  /** From here on the steps are about another view: no cursor of before can follow them. */
  #newView(key = this.#view.key): void {
    const { first, steps } = this.#view;
    this.#view = { key, first: first + steps.length + 1, steps: [] };
  }

  /** Where the place of a cursor is now; `undefined` when nothing tells. */
  #placeOf({ offset, version, step }: CursorPayload): number | undefined {
    if (version === this.#dataVersion) return offset;
    const { first, steps } = this.#view;
    if (step < first) return undefined;
    let place = offset;
    for (const patch of steps.slice(step - first)) {
      if (patch.kind === "row-delete" && patch.index < place) place -= 1;
      if (patch.kind === "row-insert" && patch.index < place) place += 1;
      if (patch.kind === "row-move") {
        if (patch.fromIndex < place) place -= 1;
        if (patch.toIndex < place) place += 1;
      }
    }
    return place;
  }

  /** `isView`: a cursor follows the changes of the view, which are about these rows. */
  #paginate<TItem>(
    rows: readonly TItem[],
    { range }: Query<TRow>,
    isView = true,
  ): AdapterResult<PaginatedRows<TItem>> {
    if (range.kind === "offset") {
      return ok({ rows: rows.slice(range.offset, range.offset + range.limit) });
    }

    let position = 0;
    if (range.cursor) {
      const cursor = decodeCursor(range.cursor);
      const place = cursor && this.#placeOf(cursor);
      if (place === undefined) {
        // Rows would be skipped or come twice: the grid starts again, and nobody waits for this page.
        const restarts = cursor !== undefined && isView;
        if (restarts) for (const o of this._observers) o.onInvalidate?.();
        return err(gridError(restarts ? "aborted" : "adapter", "Malformed or outdated cursor."));
      }
      position = place;
    }
    const start = range.direction === "next" ? position : Math.max(0, position - range.limit);
    const end = Math.min(rows.length, start + range.limit);
    const cursorAt = (offset: number): string =>
      encodeCursor({
        offset,
        version: this.#dataVersion,
        step: isView ? this.#view.first + this.#view.steps.length : -1,
      });
    return ok({
      rows: rows.slice(start, end),
      ...(end < rows.length && { nextCursor: cursorAt(end) }),
      ...(start > 0 && { prevCursor: cursorAt(start) }),
    });
  }

  #validateQuery(query: Query<TRow>, { columns, values }: RowSource<TRow>): AdapterResult<void> {
    // The rules of the grid (INV-5), for whoever asks the adapter itself.
    const { capabilities, local } = this;
    const target = { columns, capabilities, local, groupsByAny: true };
    const misfits: QueryMisfit[] = [];
    const { sort, groupBy, aggregations } = query;
    fitClauses({ sort, groupBy, aggregations }, target, misfits);
    const misfit = (query.filter && partMisfit(query.filter, target)) ?? misfits[0];
    if (misfit) return invalid(misfit.message);

    const search = this.#activeSearch(query.search);
    if (search) {
      // An app can take the capability away, so that the grid sends a search as a filter.
      const supported = this.capabilities.search;
      if (!supported) return invalid("Search is not supported by this adapter.");
      for (const field of search.fields) {
        const resolved = values.get(field);
        if (!resolved) {
          return invalid(`Unknown search field "${field}".`);
        }
        if (!resolved.searchText) {
          return invalid(`Field "${field}" is not searchable.`);
        }
        if (supported.fields !== "any" && !supported.fields.includes(field)) {
          return invalid(`Search on "${field}" is not supported.`);
        }
      }
    }

    return ok(undefined);
  }

  #validateRange(query: Query<TRow>): AdapterResult<void> {
    if (query.range.kind !== this.capabilities.pagination) {
      return invalid(`Adapter uses ${this.capabilities.pagination} pagination.`);
    }

    if (query.range.limit < 0) {
      return invalid("Range limit must be greater than or equal to zero.");
    }

    if (query.range.kind === "offset" && query.range.offset < 0) {
      return invalid("Range offset must be greater than or equal to zero.");
    }

    return ok(undefined);
  }
}

export const aggregateInMemoryRows = aggregateRows;
