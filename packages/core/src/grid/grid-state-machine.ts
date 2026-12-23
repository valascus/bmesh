import type { GridError } from "../adapter/errors";
import type { RenderRow } from "./render-row";

export interface LastGoodSnapshot<TRow> {
  viewQueryKey: string;
  rows: readonly RenderRow<TRow>[];
  totalCount?: number;
  fetchedAt: number;
}

export type GridQueryState<TRow> =
  | { kind: "idle" }
  | { kind: "loading"; viewQueryKey: string }
  | {
      kind: "success";
      viewQueryKey: string;
      fetchedAt: number;
      /**
       * INV-15: some blocks of the visible window failed while rows are still on screen (other
       * blocks, or the failed blocks' revalidated rows). The body shows an inline "Try again"
       * (`api.retry()`); the grid is not in `error`.
       */
      blockError?: GridError;
    }
  | {
      kind: "refreshing";
      viewQueryKey: string;
      previousViewQueryKey?: string;
      lastGood?: LastGoodSnapshot<TRow>;
      /** INV-15: see the `success` variant. */
      blockError?: GridError;
    }
  | {
      kind: "error";
      viewQueryKey: string;
      error: GridError;
      lastGood?: LastGoodSnapshot<TRow>;
    };

export type StateEvent<TRow> =
  | { kind: "start-query"; viewQueryKey: string; lastGood?: LastGoodSnapshot<TRow> }
  | { kind: "visible-range-success"; viewQueryKey: string; fetchedAt: number }
  | { kind: "visible-range-error"; viewQueryKey: string; error: GridError }
  /** INV-15: sets (or clears, `undefined`) the window's block error without leaving success/refreshing. */
  | { kind: "block-error"; viewQueryKey: string; error: GridError | undefined }
  | { kind: "invalidate"; lastGood?: LastGoodSnapshot<TRow> }
  | { kind: "destroyed" };

const withLastGood = <TRow>(
  state: GridQueryState<TRow>,
  lastGood: LastGoodSnapshot<TRow> | undefined,
): GridQueryState<TRow> => (lastGood ? ({ ...state, lastGood } as GridQueryState<TRow>) : state);

export const reduceQueryState = <TRow>(
  state: GridQueryState<TRow>,
  event: StateEvent<TRow>,
): GridQueryState<TRow> => {
  if (event.kind === "destroyed") return { kind: "idle" };
  if (state.kind === "idle") {
    return event.kind === "start-query"
      ? { kind: "loading", viewQueryKey: event.viewQueryKey }
      : state;
  }
  const previousViewQueryKey = state.viewQueryKey;
  if (event.kind === "invalidate") {
    return withLastGood(
      { kind: "refreshing", viewQueryKey: previousViewQueryKey },
      event.lastGood,
    );
  }
  const { viewQueryKey } = event;
  const isSameQuery = viewQueryKey === previousViewQueryKey;
  if (event.kind === "start-query") {
    // Already running queries: transition to refreshing.
    return withLastGood(
      { kind: "refreshing", viewQueryKey, ...(!isSameQuery && { previousViewQueryKey }) },
      event.lastGood,
    );
  }
  // An answer to another query says nothing about this one.
  if (!isSameQuery) return state;
  if (event.kind === "visible-range-success") {
    return { kind: "success", viewQueryKey, fetchedAt: event.fetchedAt };
  }
  const { error } = event;
  const isAborted = error?.kind === "aborted";
  if (event.kind === "visible-range-error") {
    if (isAborted) return state;
    return withLastGood(
      { kind: "error", viewQueryKey, error: event.error },
      "lastGood" in state ? state.lastGood : undefined,
    );
  }
  if (state.kind !== "success" && state.kind !== "refreshing") return state;
  const { blockError, ...rest } = state;
  if (blockError === error) return state;
  if (error && !isAborted) return { ...state, blockError: error };
  return blockError ? rest : state;
};
