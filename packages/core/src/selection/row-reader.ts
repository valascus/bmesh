/**
 * Reads rows for an action or a file, besides the blocks of the view: by id, or page by page as a filter
 * describes them. `materialise.ts` and `export/block-export.ts` say when what was read counts.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ComputedColumnRequest, FilterExpr, JsonValue, SortClause } from "../adapter/query";
import type { SearchSpec } from "../adapter/query";
import { pageRange } from "../fetch/cursor-walk";
import type { FetchPriority } from "../fetch/request-scheduler";
import { rowShape } from "../query/view-facets";
import type { AuxOp, SelectionHost } from "./selection-host";

/** Ids per request (the server `maxIdIn`). */
export const IDS_PER_REQUEST = 500;

export interface Described<TRow> {
  readonly expr?: FilterExpr<TRow> | undefined;
  readonly search?: SearchSpec | undefined;
  readonly computedColumns?: readonly ComputedColumnRequest[] | undefined;
  readonly params?: Readonly<Record<string, JsonValue>> | undefined;
}
/** The rows by id; `undefined`: more than the limit. */
export type Rows<TRow> = AdapterResult<Map<string, TRow> | undefined>;

export interface Walked<TRow> {
  readonly rows: Map<string, TRow> | undefined;
  readonly pages: number;
  /** The pages fit together: no row was missed or read twice, as far as they can tell. */
  readonly fits: boolean;
}

export interface RowReaderOptions<TRow> {
  /** The most rows the caller can handle. */
  readonly limit: number;
  readonly signal?: AbortSignal | undefined;
  readonly op?: AuxOp;
  readonly priority?: FetchPriority;
  /** Rows per request; the adapter's maximum when that is less. */
  readonly pageSize?: number;
  /** Default: the sort of the view. */
  readonly sort?: readonly SortClause<TRow>[] | undefined;
  /**
   * After each page; `total` when the server counts exactly. The next page waits for it: an adapter that
   * answers from memory would never let the browser work.
   */
  readonly onPage?: (read: number, total: number | undefined) => Promise<void>;
}

export interface RowReader<TRow> {
  /**
   * Rows by id. What a request leaves out is asked for again, until an answer has none of its ids:
   * only these do not exist, and are added to `gone`. No row can be missed because another one came or
   * went. They come as the view shows them; one that its params hide is asked for without them, and does
   * exist.
   */
  byId(
    ids: Iterable<string>,
    gone: string[],
    shape?: Omit<Described<TRow>, "expr">,
  ): Promise<Rows<TRow>>;
  /**
   * The rows that a filter describes, page by page: each starts with the last row of the one before, no
   * row comes twice, and the server counts the same rows each time.
   */
  walk(of: Described<TRow>): Promise<AdapterResult<Walked<TRow>>>;
}

export const rowReader = <TRow>(
  host: SelectionHost<TRow>,
  options: RowReaderOptions<TRow>,
): RowReader<TRow> => {
  const { ctx, fetch, query } = host;
  const adapter = ctx.adapter();
  const { pagination, totalCount } = adapter.capabilities;
  const { limit, signal = new AbortController().signal, op = "materialise", onPage } = options;
  const { priority = "interactive", sort = query.committed().sort } = options;
  const maxPageSize = Math.min(
    options.pageSize ?? Infinity,
    adapter.capabilities.maxPageSize ?? Infinity,
  );

  const page = async (
    { expr: filter, search, computedColumns = [], params }: Described<TRow>,
    offset: number,
    size: number,
    cursor?: string,
  ) =>
    fetch.aux(op, priority, signal, async (s, reason) => {
      const range = pageRange(adapter.capabilities, offset, size, cursor);
      const answer = await adapter.getRows(
        {
          range,
          ...(filter && { filter }),
          ...(search && { search }),
          ...(sort && { sort }),
          ...(params && { params }),
          ...(computedColumns.length > 0 && { computedColumns }),
        },
        { signal: s, reason },
      );
      if (!answer.ok) return answer;
      return answer.value.kind === "flat"
        ? ok(answer.value)
        : err(gridError("adapter", "Adapter returned a grouped response for a flat query."));
    });

  const byId: RowReader<TRow>["byId"] = async (ids, gone, shape = rowShape(query.committed())) => {
    const rows = new Map<string, TRow>();
    const missing: string[] = [];
    const left = new Set(ids);
    while (left.size > 0) {
      const asked: string[] = [];
      for (const id of left) {
        if (asked.push(id) >= Math.min(IDS_PER_REQUEST, maxPageSize)) break;
      }
      const answer = await page({ ...shape, expr: { kind: "id-in", ids: asked } }, 0, asked.length);
      if (!answer.ok) return answer;
      const before = left.size;
      for (const row of answer.value.rows) {
        const id = ctx.getRowId(row);
        if (left.delete(id)) rows.set(id, row);
      }
      if (onPage) await onPage(rows.size, undefined);
      if (rows.size > limit) return ok(undefined);
      if (left.size < before) continue;
      for (const id of asked) left.delete(id);
      missing.push(...asked);
    }
    if (!shape.params || missing.length === 0) {
      for (const id of missing) gone.push(id);
      return ok(rows);
    }
    const hidden = await byId(missing, gone, { ...shape, params: undefined });
    if (!hidden.ok || !hidden.value) return hidden;
    for (const [id, row] of hidden.value) rows.set(id, row);
    return ok(rows.size > limit ? undefined : rows);
  };

  return {
    byId,
    async walk(of) {
      const rows = new Map<string, TRow>();
      let last: string | undefined;
      let cursor: string | undefined;
      let total: number | undefined;
      let fits = true;
      let pages = 0;
      for (let done = false; !done && fits && rows.size <= limit; ) {
        const again = pages > 0 && pagination !== "cursor" && maxPageSize > 1 ? 1 : 0;
        const size = Math.min(limit + 1 - rows.size + again, maxPageSize);
        const answer = await page(of, rows.size - again, size, cursor);
        if (!answer.ok) return answer;
        const { rows: got, nextCursor, totalCount: count } = answer.value;
        pages += 1;
        if (again) fits = got.length > 0 && ctx.getRowId(got[0]!) === last;
        for (const row of got.slice(again)) {
          last = ctx.getRowId(row);
          fits &&= !rows.has(last);
          rows.set(last, row);
        }
        cursor = nextCursor;
        // A server may cap the page below what was asked: a short page is the end only when the
        // server's exact count, or the lack of any count, says so.
        done = got.length <= again;
        if (pagination === "cursor") done ||= nextCursor === undefined;
        if (totalCount === "exact" && count !== undefined) {
          fits &&= total === undefined || total === count;
          total = count;
          if (done) fits &&= rows.size === count;
          if (pagination !== "cursor") done ||= rows.size >= count;
        }
        if (onPage) await onPage(rows.size, total);
      }
      return ok({ rows: rows.size > limit ? undefined : rows, pages, fits });
    },
  };
};
