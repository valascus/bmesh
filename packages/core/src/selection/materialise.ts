import { err, gridError, type AdapterResult, type GridError } from "../adapter/errors";
import type { Query } from "../adapter/query";
import { pageRange } from "../fetch/cursor-walk";
import type { GridApi } from "../grid/grid-api";
import { removeIds, toFilter } from "./sel";
import { selectionHostOf } from "./selection-host";

export interface MaterialiseOptions {
  /** The most rows the caller can handle. */
  readonly limit: number;
  readonly signal?: AbortSignal;
}

export type MaterialiseResult<TRow> =
  | { readonly status: "ready"; readonly rows: readonly TRow[] }
  | { readonly status: "over-limit"; readonly limit: number }
  | { readonly status: "error"; readonly error: GridError };

/**
 * Loads the rows of the grid's selection (master plan §7.1, §8.4.8), whether it is a list of ids, a
 * select-all or whole groups. It reads up to `limit + 1` rows, so more than `limit` is reported as
 * `over-limit`, never as a shorter list (INV-4). Ticked ids that no longer exist are dropped from
 * the selection and reported by `events.selectionPruned` (E-57).
 */
export const materialiseSelection = async <TRow>(
  api: GridApi<TRow>,
  { limit, signal }: MaterialiseOptions,
): Promise<MaterialiseResult<TRow>> => {
  const found = selectionHostOf(api, "materialiseSelection");
  if (!found.ok) return { status: "error", error: found.error };
  const host = found.value;
  const since = host.changes();
  const selection = api.getSelection();
  const filter = toFilter(selection);
  if (filter.kind === "false") return { status: "ready", rows: [] };

  const adapter = host.ctx.adapter();
  const { pagination, maxPageSize = Number.POSITIVE_INFINITY, totalCount } = adapter.capabilities;
  const { sort } = host.query.committed();
  const { params } = selection.scope;
  const abort = signal ?? new AbortController().signal;
  const rows: TRow[] = [];
  let cursor: string | undefined;
  while (rows.length <= limit) {
    const page = Math.min(limit + 1 - rows.length, maxPageSize);
    const range = pageRange(adapter.capabilities, rows.length, page, cursor);
    const query: Query<TRow> = {
      range,
      filter: filter.expr,
      ...(sort ? { sort } : {}),
      ...(params ? { params } : {}),
      ...(filter.computedColumns.length > 0 ? { computedColumns: filter.computedColumns } : {}),
    };
    const result: AdapterResult<{ rows: readonly TRow[]; done: boolean }> = await host.fetch.aux(
      "materialise",
      "interactive",
      abort,
      async (s, reason) => {
        const answer = await adapter.getRows(query, { signal: s, reason });
        if (!answer.ok) return answer;
        if (answer.value.kind !== "flat") {
          return err(gridError("adapter", "Adapter returned a grouped response for a flat query."));
        }
        const { rows: got, nextCursor, totalCount: total } = answer.value;
        cursor = nextCursor;
        // A server may cap the page below what was asked: a short page is the end only when the
        // server's exact count, or the lack of any count, says so.
        const done =
          got.length === 0 ||
          (pagination === "cursor"
            ? nextCursor === undefined
            : totalCount === "exact" && total !== undefined
              ? rows.length + got.length >= total
              : false);
        return { ok: true, value: { rows: got, done } };
      },
    );
    if (!result.ok) return { status: "error", error: result.error };
    rows.push(...result.value.rows);
    if (result.value.done) break;
  }
  if (rows.length > limit) return { status: "over-limit", limit };
  host.noteAux(rows, since);
  if (selection.include.size > 0) {
    const returned = new Set(rows.map((row) => api.getRowId(row)));
    // Ids that were deselected meanwhile are not reported.
    const { include } = api.getSelection();
    const ids = [...selection.include.keys()].filter((id) => !returned.has(id) && include.has(id));
    if (ids.length > 0) {
      api.setSelection(removeIds(api.getSelection(), ids));
      host.ctx.events.selectionPruned.emit({ ids });
    }
  }
  return { status: "ready", rows };
};
