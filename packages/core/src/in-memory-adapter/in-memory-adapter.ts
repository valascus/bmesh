import type { Adapter, GetRowsResponse, GetRowsResponseBase } from "../adapter/adapter";
import {
  defaultInMemoryCapabilities,
  type AdapterCapabilities,
  type ExportFormat,
  type PaginationMode,
} from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ExportRequest } from "../adapter/export-request";
import type { Query, Range, SortClause } from "../adapter/query";
import {
  getColumnValue,
  isFieldBackedColumn,
  type ColumnDef,
  type FieldBackedColumnDef,
} from "../columns/column-def";
import { evaluateFilter, validateFilter } from "../filtering/evaluate-filter";
import { aggregateRows } from "../grouping/aggregate";
import { groupRows, type GroupRow } from "../grouping/group-rows";
import type { Patch, PatchObserver } from "../live/patch";
import { decodeCursor, encodeCursor } from "./cursor";
import { diffRows } from "./diff-rows";
import { exportCsv } from "./export-csv";

export type NullSortPolicy = "nulls-last-asc" | "nulls-first";

export interface InMemoryAdapterOptions<TRow> {
  rows: readonly TRow[];
  columns: readonly ColumnDef<TRow>[];
  getRowId: (row: TRow) => string;
  capabilities?: Partial<AdapterCapabilities>;
  pagination?: PaginationMode;
  nullSortPolicy?: NullSortPolicy;
  pinnedTop?: readonly TRow[];
  pinnedBottom?: readonly TRow[];
}

interface MaterializedRows<TRow> {
  rows: readonly TRow[];
  groupedRows: readonly GroupRow<TRow>[];
}

interface PaginatedRows<TItem> {
  rows: readonly TItem[];
  nextCursor?: string;
  prevCursor?: string;
}

const supportedExportFormats = new Set<ExportFormat>(["csv"]);

const mergeCapabilities = (
  defaults: AdapterCapabilities,
  override: Partial<AdapterCapabilities> | undefined,
): AdapterCapabilities => {
  const merged = {
    ...defaults,
    ...override,
    filtering: { ...defaults.filtering, ...override?.filtering },
    sorting: { ...defaults.sorting, ...override?.sorting },
    grouping: { ...defaults.grouping, ...override?.grouping },
    aggregations: { ...defaults.aggregations, ...override?.aggregations },
    mutations: { ...defaults.mutations, ...override?.mutations },
  };

  return {
    ...merged,
    exportFormats: merged.exportFormats.filter((format) => supportedExportFormats.has(format)),
  };
};

const compareValues = (
  left: unknown,
  right: unknown,
  direction: "asc" | "desc",
  nullSortPolicy: NullSortPolicy,
): number => {
  const leftNull = left == null;
  const rightNull = right == null;

  if (leftNull || rightNull) {
    if (leftNull && rightNull) {
      return 0;
    }
    const nullRank = nullSortPolicy === "nulls-first" ? -1 : direction === "asc" ? 1 : -1;
    return leftNull ? nullRank : -nullRank;
  }

  const normalizedLeft = left instanceof Date ? left.getTime() : left;
  const normalizedRight = right instanceof Date ? right.getTime() : right;

  if (normalizedLeft < normalizedRight) {
    return direction === "asc" ? -1 : 1;
  }
  if (normalizedLeft > normalizedRight) {
    return direction === "asc" ? 1 : -1;
  }
  return 0;
};

export class InMemoryAdapter<TRow> implements Adapter<TRow> {
  readonly capabilities: AdapterCapabilities;

  readonly columns: readonly ColumnDef<TRow>[];

  #rows: readonly TRow[];
  #lastQuery: Query<TRow> | undefined;
  #lastViewIds: readonly string[] | undefined;
  #observers = new Set<PatchObserver<TRow>>();
  readonly #getRowId: (row: TRow) => string;
  readonly #pinnedTop: readonly TRow[];
  readonly #pinnedBottom: readonly TRow[];
  readonly #nullSortPolicy: NullSortPolicy;
  readonly #fieldColumnsByField: Map<keyof TRow & string, FieldBackedColumnDef<TRow>>;

  constructor(options: InMemoryAdapterOptions<TRow>) {
    this.#rows = [...options.rows];
    this.columns = [...options.columns];
    this.#getRowId = options.getRowId;
    this.#pinnedTop = [...(options.pinnedTop ?? [])];
    this.#pinnedBottom = [...(options.pinnedBottom ?? [])];
    this.#nullSortPolicy = options.nullSortPolicy ?? "nulls-last-asc";
    this.#fieldColumnsByField = new Map(
      this.columns
        .filter(isFieldBackedColumn)
        .map((column) => [
          column.field as keyof TRow & string,
          column as FieldBackedColumnDef<TRow>,
        ]),
    );
    this.capabilities = mergeCapabilities(
      defaultInMemoryCapabilities(options.pagination),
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
      if (this.capabilities.totalCount !== "none") {
        base.totalCount = materialized.value.rows.length;
        base.groupCount = materialized.value.groupedRows.length;
      }
      const { rows: groups, ...page } = paginated.value;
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

    this.#lastQuery = query;
    this.#lastViewIds = this.#queryShapesRows(query)
      ? materialized.value.rows.map(this.#getRowId)
      : undefined;
    return ok({ kind: "flat", ...base, ...paginated.value });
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
          const nextViewIds = nextViewRows.map(this.#getRowId);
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
    const query: Query<TRow> = {
      range: this.#fullRange(),
      ...(request.filter !== undefined ? { filter: request.filter } : {}),
      ...(request.sort !== undefined ? { sort: request.sort } : {}),
      ...(request.groupBy !== undefined ? { groupBy: request.groupBy } : {}),
      ...(request.aggregations !== undefined ? { aggregations: request.aggregations } : {}),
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

    let rows: readonly TRow[] =
      query.filter === undefined
        ? this.#rows
        : this.#rows.filter((row) =>
            evaluateFilter(query.filter, row, {
              columns: this.columns,
              capabilities: this.capabilities,
            }),
          );
    rows = query.sort?.length ? this.#sortRows(rows, query.sort) : rows;
    const groupedRows = query.groupBy?.length
      ? groupRows(rows, query.groupBy, query.aggregations, this.columns)
      : [];
    return ok({ rows, groupedRows });
  }

  #sortRows(rows: readonly TRow[], sort: readonly SortClause<TRow>[] = []): readonly TRow[] {
    if (sort.length === 0) return rows;

    return rows
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        for (const clause of sort) {
          const column = this.#fieldColumnsByField.get(clause.field);
          const comparison = compareValues(
            getColumnValue(column as FieldBackedColumnDef<TRow>, left.row),
            getColumnValue(column as FieldBackedColumnDef<TRow>, right.row),
            clause.direction,
            this.#nullSortPolicy,
          );
          if (comparison !== 0) {
            return comparison;
          }
        }
        return left.index - right.index;
      })
      .map((entry) => entry.row);
  }

  #queryShapesRows(query: Query<TRow>): boolean {
    return query.filter !== undefined || !!query.sort?.length || !!query.groupBy?.length;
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
        if (!this.#fieldColumnsByField.has(clause.field)) {
          return err(gridError("validation", `Unknown sort field "${clause.field}".`));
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
        if (!this.#fieldColumnsByField.has(clause.field)) {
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
          (!aggregation.field || !this.#fieldColumnsByField.has(aggregation.field))
        ) {
          return err(
            gridError("validation", `Unknown aggregation field "${aggregation.field ?? ""}".`),
          );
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
