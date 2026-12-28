/**
 * What a selecting grid offers to the selection functions that live outside `GridApi` (`materialise.ts`,
 * `selection-summary.ts`, `group-selection.ts`), so that a grid that does not use them does not
 * bundle them.
 */
import { err, gridError, invalid, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchPriority } from "../fetch/request-scheduler";
import type { GridApi } from "../grid/grid-api";
import type { GroupPath } from "../group-tree/path-key";
import { missingOption } from "../grid/internal/missing-option";
import type { RangeEndpoint } from "./range-resolver";
import type { Selection, SelectionIdRef } from "./sel";
import type { SelectionStoreDeps } from "./selection-store";

export type AuxOp = Extract<FetchReason, { kind: "aux" }>["op"];

/** Runs one tracked auxiliary request through the grid's request scheduler (INV-1, D-8). */
export type AuxRequest = <T>(
  op: AuxOp,
  priority: FetchPriority,
  signal: AbortSignal,
  run: (signal: AbortSignal, reason: FetchReason) => Promise<AdapterResult<T>>,
) => Promise<AdapterResult<T>>;

/** Why a range is not selected although every request was answered. */
export const rowsChanged = (): GridError => gridError("adapter", "The rows changed meanwhile.");

/** Nothing is chosen: that is never sent, as a server takes "no filter" for every row. */
export const NO_ROW_SELECTED = "No row is selected.";

/** What reads the selection for an action says while a range is read, as the toolbar does. */
export const rangePending = (): GridError =>
  gridError("validation", "A Shift-range is still being read.");

/** A Shift-range that is being resolved (`range-resolver.ts`). */
export interface RangeRun<TRow> {
  /** Aborted when it ends: by a newer gesture, a query change, a stop, or after a time without answer. */
  readonly signal: AbortSignal;
  /** Why it ended early. */
  error: GridError | undefined;
  /**
   * Rows that a live patch named since the gesture. 2: it may have changed their place, or whether they are in
   * the view. 1: a whole row came, and what the query names is the same: it has another place only in an order
   * of the server that no sort names. 0: a value changed.
   */
  readonly heard: Map<string, number>;
  /** One of them may have left its place. */
  moved: boolean;
  /** Rows deleted since the gesture; `true` for one that was not loaded, and may have been in a gap. */
  readonly gone: Map<string, boolean>;
  /** Rows that its requests returned, with the time each was sent at (see `noteAnswer`). */
  readonly rows: (readonly [rows: readonly TRow[], since: number])[];
  /** It waits for an answer, for a while: `snapshot.rangeResolving`. */
  wait(): void;
  /** Applies it as the policy says. The anchor is `next`, or stays where it is. */
  select(ids: readonly SelectionIdRef[], on: boolean, from?: RangeEndpoint, next?: string): void;
  /** Ends it without a change. */
  end(error?: GridError): void;
}

export interface SelectionHost<TRow> extends SelectionStoreDeps<TRow> {
  /** The row kept for a selected id. */
  row(rowId: string): TRow | undefined;
  /** Nothing can have changed that row unheard since it was read. */
  isCertain(rowId: string): boolean;
  /** The clock of refreshes, answers and patches: pass it back with an answer asked for now. */
  now(): number;
  /** When the data last changed, as far as the grid heard; landings do not count. */
  changedAt(): number;
  /** When a row that is kept for a selected id last landed again. */
  heldAt(): number;
  /** The groups were read since the data last changed. */
  areGroupsCurrent(): boolean;
  /** The data generation, see `GroupRule.dataVersion`. */
  version(): number;
  /** Rows of a request sent at `since`: taken for each selected id that nothing was heard of since. */
  noteAnswer(rows: readonly TRow[], since: number): void;
  /** Ticked ids that an answer to a request sent at `since` says do not exist. */
  prune(ids: readonly string[], since: number): void;
  /** Where a loaded row is: its group (`""` in a flat view) and its server offset there. */
  slotOf(rowId: string): Pick<RangeEndpoint, "scope" | "offset"> | undefined;
  endpoint(rowId: string): RangeEndpoint | undefined;
  /** The row that a Shift-range starts from, where it was when it was last loaded. */
  anchor(): RangeEndpoint | undefined;
  /** Starts a range; one for a gesture takes the place of the last gesture. */
  startRange(forGesture: boolean, signal?: AbortSignal): RangeRun<TRow>;
  /** Gives up the range of the last gesture. */
  cancelRange(): void;
  /** Why no filter finds exactly the rows of this group; undefined when one does. */
  pathError(path: GroupPath): string | undefined;
  /** Reports the ticked rows of `before` that a wider gesture dropped although the filter hides them. */
  noteHidden(before: Selection<TRow>): Promise<void>;
}

/** Keyed by the selection's own method, which every copy of the api carries. */
const hosts = /* @__PURE__ */ new WeakMap<object, SelectionHost<unknown>>();

export const registerSelectionHost = <TRow>(
  api: Pick<GridApi<TRow>, "getSelection">,
  host: SelectionHost<TRow>,
): void => void hosts.set(api.getSelection, host as SelectionHost<unknown>);

/** For the functions that need a selection, in a grid without one. */
export const noSelectionError = (): GridError => missingOption("selection", "scopedSelection()");

/** The host of a running grid; an error when it is not running, or has no selection model. */
export const selectionHostOf = <TRow>(
  api: GridApi<TRow>,
  operation: string,
): AdapterResult<SelectionHost<TRow>> => {
  const host = hosts.get(api.getSelection) as SelectionHost<TRow> | undefined;
  if (!host) return err(noSelectionError());
  const guard = host.guard(operation);
  return guard && !guard.ok ? guard : ok(host);
};

/** The host, running or not. */
export const peekSelectionHost = <TRow>(api: GridApi<TRow>): SelectionHost<TRow> | undefined =>
  hosts.get(api.getSelection) as SelectionHost<TRow> | undefined;

/**
 * Whether `toggleGroupSelection` and other selections of rows that are not named can be made now; the error
 * says why not: the adapter runs a search of its own or has params, which they cannot carry yet. With the
 * `path` of a group also whether that one can be ticked: a filter has to find exactly its rows.
 */
export const canSelectGroups = <TRow>(
  api: GridApi<TRow>,
  path?: GroupPath,
): AdapterResult<void> => {
  const host = peekSelectionHost(api);
  const error = host ? host.scopeError() : noSelectionError();
  if (error) return err(error);
  const misfit = path && host!.pathError(path);
  return misfit ? invalid(misfit) : ok(undefined);
};

/**
 * Whether `selectAllMatching` can do what it says now; the error says why not: the adapter cannot select
 * across pages, or it runs a search of its own or has params, which a select-all cannot carry yet.
 */
export const canSelectAllMatching = <TRow>(api: GridApi<TRow>): AdapterResult<void> => {
  const described = canSelectGroups(api);
  return !described.ok || api.getCapabilities().selectAllAcrossPages
    ? described
    : invalid("Adapter does not support selecting all rows across pages.");
};
