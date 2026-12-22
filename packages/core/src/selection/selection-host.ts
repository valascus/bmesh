/**
 * What a selecting grid offers to the selection functions that live outside `GridApi` (`materialise.ts`,
 * `selection-summary.ts`, `group-selection.ts`), so that a grid that does not use them does not
 * bundle them.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchPriority } from "../fetch/request-scheduler";
import type { GridApi } from "../grid/grid-api";
import type { Selection } from "./sel";
import type { SelectionStoreDeps } from "./selection-store";

export type AuxOp = Extract<FetchReason, { kind: "aux" }>["op"];

/** Runs one tracked auxiliary request through the grid's request scheduler (INV-1, D-8). */
export type AuxRequest = <T>(
  op: AuxOp,
  priority: FetchPriority,
  signal: AbortSignal,
  run: (signal: AbortSignal, reason: FetchReason) => Promise<AdapterResult<T>>,
) => Promise<AdapterResult<T>>;

export interface SelectionHost<TRow> extends SelectionStoreDeps<TRow> {
  /** The row kept for a selected id. */
  row(rowId: string): TRow | undefined;
  /** Nothing can have changed that row unheard since it was read. */
  isCertain(rowId: string): boolean;
  /** The clock of refreshes, answers and patches: pass it back with an answer asked for now. */
  now(): number;
  /** When the data last changed, as far as the grid heard; landings do not count. */
  changedAt(): number;
  /** The data generation, see `GroupRule.dataVersion`. */
  version(): number;
  /** Rows of a request sent at `since`: taken for each selected id that nothing was heard of since. */
  noteAnswer(rows: readonly TRow[], since: number): void;
  /** Ticked ids that an answer to a request sent at `since` says do not exist. */
  prune(ids: readonly string[], since: number): void;
  /** Reports the ticked rows of `before` that a wider gesture dropped although the filter hides them. */
  noteHidden(before: Selection<TRow>): Promise<void>;
}

/** Keyed by the selection's own method, which every copy of the api carries. */
const hosts = /* @__PURE__ */ new WeakMap<object, SelectionHost<unknown>>();

export const registerSelectionHost = <TRow>(
  api: Pick<GridApi<TRow>, "getSelection">,
  host: SelectionHost<TRow>,
): void => void hosts.set(api.getSelection, host as SelectionHost<unknown>);

export const NO_SELECTION =
  "This grid has no row selection: pass `selection: scopedSelection()` to createGrid.";

/** The host of a running grid; an error when it is not running, or has no selection model. */
export const selectionHostOf = <TRow>(
  api: GridApi<TRow>,
  operation: string,
): AdapterResult<SelectionHost<TRow>> => {
  const host = hosts.get(api.getSelection) as SelectionHost<TRow> | undefined;
  if (!host) return err(gridError("validation", NO_SELECTION));
  const guard = host.guard(operation);
  return guard && !guard.ok ? guard : ok(host);
};

/** The host, running or not. */
export const peekSelectionHost = <TRow>(api: GridApi<TRow>): SelectionHost<TRow> | undefined =>
  hosts.get(api.getSelection) as SelectionHost<TRow> | undefined;
