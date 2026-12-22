import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { ComputedColumnRequest, FilterExpr, JsonValue } from "../adapter/query";
import { pageRange } from "../fetch/cursor-walk";
import type { GridApi } from "../grid/grid-api";
import { rowShape } from "../query/view-facets";
import { needsMaterialisation, toFilter } from "./sel";
import { rangePending, rowsChanged, selectionHostOf, type SelectionHost } from "./selection-host";

/** Ids per request (the server `maxIdIn`). */
const IDS_PER_REQUEST = 500;

export interface MaterialiseOptions {
  /** The most rows the caller can handle. */
  readonly limit: number;
  readonly signal?: AbortSignal;
}

export type MaterialiseResult<TRow> =
  | { readonly status: "ready"; readonly rows: readonly TRow[] }
  | { readonly status: "over-limit"; readonly limit: number }
  | { readonly status: "error"; readonly error: GridError };

interface Described<TRow> {
  readonly expr: FilterExpr<TRow>;
  readonly computedColumns?: readonly ComputedColumnRequest[];
  readonly params?: Readonly<Record<string, JsonValue>> | undefined;
}
/** The rows by id; `undefined`: more than the limit. */
type Rows<TRow> = AdapterResult<Map<string, TRow> | undefined>;

const reader = <TRow>(
  host: SelectionHost<TRow>,
  { limit, signal = new AbortController().signal }: MaterialiseOptions,
) => {
  const { ctx, fetch, query } = host;
  const adapter = ctx.adapter();
  const { pagination, maxPageSize = Infinity, totalCount } = adapter.capabilities;
  const { sort } = query.committed();
  const page = async (
    { expr: filter, computedColumns = [], params }: Described<TRow>,
    offset: number,
    size: number,
    cursor?: string,
  ) =>
    fetch.aux("materialise", "interactive", signal, async (s, reason) => {
      const range = pageRange(adapter.capabilities, offset, size, cursor);
      const answer = await adapter.getRows(
        {
          range,
          filter,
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

  /**
   * Rows by id. What a request leaves out is asked for again, until an answer has none of its ids:
   * only these do not exist. No row can be missed because another one came or went. They come as the
   * view shows them; one that its params hide is asked for without them, and does exist.
   */
  const byId = async (
    ids: Iterable<string>,
    gone: string[],
    shape: Omit<Described<TRow>, "expr"> = rowShape(query.committed()),
  ): Promise<Rows<TRow>> => {
    const rows = new Map<string, TRow>();
    const missing: string[] = [];
    const left = new Set(ids);
    while (left.size > 0) {
      const asked = [...left].slice(0, Math.min(IDS_PER_REQUEST, maxPageSize));
      const answer = await page({ ...shape, expr: { kind: "id-in", ids: asked } }, 0, asked.length);
      if (!answer.ok) return answer;
      const before = left.size;
      for (const row of answer.value.rows) {
        const id = ctx.getRowId(row);
        if (left.delete(id)) rows.set(id, row);
      }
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

  /**
   * The rows that a filter describes. In one answer they are all there. Several pages have to fit
   * together: each starts with the last row of the one before, no row comes twice, the server counts
   * the same rows, and no live patch says that one came, went or moved. Else they are read again, once.
   */
  const matching = async (filter: Described<TRow>): Promise<Rows<TRow>> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const run = host.startRange(false);
      const rows = new Map<string, TRow>();
      let last: string | undefined;
      let cursor: string | undefined;
      let total: number | undefined;
      let fits = true;
      let pages = 0;
      for (let done = false; !done && fits && rows.size <= limit; ) {
        const again = pages > 0 && pagination !== "cursor" && maxPageSize > 1 ? 1 : 0;
        const size = Math.min(limit + 1 - rows.size + again, maxPageSize);
        const answer = await page(filter, rows.size - again, size, cursor);
        if (!answer.ok) {
          run.end();
          return answer;
        }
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
        else if (totalCount === "exact" && count !== undefined) {
          fits &&= total === undefined || total === count;
          total = count;
          if (done) fits &&= rows.size === count;
          done ||= rows.size >= count;
        }
      }
      const heard = run.error ?? (run.gone.size > 0 || [...run.heard.values()].includes(true));
      run.end();
      if (fits && (pages < 2 || !heard)) return ok(rows.size > limit ? undefined : rows);
    }
    return err(rowsChanged());
  };
  return { byId, matching };
};

/**
 * Loads the rows of the grid's selection (master plan §7.1, §8.4.8): exactly these, or an error that
 * says that the data changed (`adapter`, retry it). Ticked rows are asked for by id, the rows of a
 * select-all or of whole groups by the filter. More than `limit` rows are reported as `over-limit`,
 * never as a shorter list (INV-4). Ticked ids that the server does not have, when it is asked for
 * them, are dropped from the selection and reported by `events.selectionPruned` (E-57). While a
 * Shift-range is being read it is an error, as the bulk actions of the toolbar are disabled then.
 */
export const materialiseSelection = async <TRow>(
  api: GridApi<TRow>,
  options: MaterialiseOptions,
): Promise<MaterialiseResult<TRow>> => {
  const { limit } = options;
  const found = selectionHostOf(api, "materialiseSelection");
  if (!found.ok) return { status: "error", error: found.error };
  if (api.getSnapshot().rangeResolving) return { status: "error", error: rangePending() };
  const host = found.value;
  const since = host.now();
  const selection = api.getSelection();
  const { byId, matching } = reader(host, options);
  const gone: string[] = [];
  const rows = new Map<string, TRow>();
  // What the select-all and the groups describe, without the rows that were ticked by themselves.
  const described = needsMaterialisation(selection)
    ? toFilter({ ...selection, include: new Map() })
    : undefined;
  for (const read of [
    () =>
      described?.kind === "expr"
        ? matching({ ...described, params: selection.scope.params })
        : ok(new Map<string, TRow>()),
    () => byId(selection.include.keys(), gone),
  ]) {
    const part = await read();
    if (!part.ok) return { status: "error", error: part.error };
    for (const [id, row] of part.value ?? []) rows.set(id, row);
    if (!part.value || rows.size > limit) return { status: "over-limit", limit };
  }
  const all = [...rows.values()];
  host.noteAnswer(all, since);
  host.prune(gone, since);
  return { status: "ready", rows: all };
};
