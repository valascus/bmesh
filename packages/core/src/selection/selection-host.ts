/**
 * What the grid exposes to the selection services that live outside `GridApi` (`materialise.ts`,
 * `selection-summary.ts`, `group-selection.ts`), so that a grid that does not use them does not
 * bundle them.
 */
import type { Adapter } from "../adapter/adapter";
import type { AdapterResult } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchPriority } from "../fetch/request-scheduler";
import type { GridApi } from "../grid/grid-api";
import type { Selection, SelectionGroupNode } from "./sel";

export type AuxOp = Extract<FetchReason, { kind: "aux" }>["op"];

/** Runs one tracked auxiliary request through the grid's request scheduler (INV-1, D-8). */
export type AuxRequest = <T>(
  op: AuxOp,
  priority: FetchPriority,
  signal: AbortSignal,
  run: (signal: AbortSignal, reason: FetchReason) => Promise<AdapterResult<T>>,
) => Promise<AdapterResult<T>>;

export interface SelectionHost<TRow> {
  adapter(): Adapter<TRow>;
  /** `lifecycle` error unless the grid is running. */
  guard(operation: string): AdapterResult<void> | undefined;
  readonly aux: AuxRequest;
  /** The committed view query without its range. */
  query(): Omit<Query<TRow>, "range">;
  /** Changes with the query and with every refresh or invalidation: what a cached answer is valid for. */
  dataKey(): string;
  /** The retained or resident row of a selected id. */
  row(rowId: string): TRow | undefined;
  /** The group tree node of a loaded group row. */
  groupNode(groupId: string): SelectionGroupNode | undefined;
  /** Rows some request returned: refreshes the retained ones. */
  noteRows(rows: readonly TRow[]): void;
  /** Drops ids that no longer exist from `from`'s include set and emits `selectionPruned`. */
  prune(from: Selection<TRow>, missing: readonly string[]): void;
}

const hosts = /* @__PURE__ */ new WeakMap<object, SelectionHost<unknown>>();

export const registerSelectionHost = <TRow>(api: GridApi<TRow>, host: SelectionHost<TRow>): void =>
  void hosts.set(api, host as SelectionHost<unknown>);

export const selectionHostOf = <TRow>(api: GridApi<TRow>): SelectionHost<TRow> => {
  const host = hosts.get(api) as SelectionHost<TRow> | undefined;
  if (!host) throw new TypeError("Not a grid created by createGrid.");
  return host;
};
