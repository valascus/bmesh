import { err, ok, type GridError } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import { rowReader, type Described, type RowReader, type Rows } from "./row-reader";
import { needsMaterialisation, toFilter } from "./sel";
import { rangePending, rowsChanged, selectionHostOf, type SelectionHost } from "./selection-host";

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
 * The rows that a filter describes. In one answer they are all there. Several pages have to fit together
 * (`walk`), and no live patch may say that a row came, went or moved. Else they are read again, once.
 */
const matching = async <TRow>(
  host: SelectionHost<TRow>,
  { walk }: RowReader<TRow>,
  filter: Described<TRow>,
): Promise<Rows<TRow>> => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const run = host.startRange(false);
    const answer = await walk(filter);
    const heard = run.error ?? (run.gone.size > 0 || [...run.heard.values()].includes(true));
    run.end();
    if (!answer.ok) return answer;
    const { fits, pages, rows } = answer.value;
    if (fits && (pages < 2 || !heard)) return ok(rows);
  }
  return err(rowsChanged());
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
  const reader = rowReader(host, options);
  const gone: string[] = [];
  const rows = new Map<string, TRow>();
  // What the select-all and the groups describe, without the rows that were ticked by themselves.
  const described = needsMaterialisation(selection)
    ? toFilter({ ...selection, include: new Map() })
    : undefined;
  for (const read of [
    () =>
      described?.kind === "expr"
        ? matching(host, reader, { ...described, params: selection.scope.params })
        : ok(new Map<string, TRow>()),
    () => reader.byId(selection.include.keys(), gone),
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
