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
  | { kind: "success"; viewQueryKey: string; fetchedAt: number }
  | {
      kind: "refreshing";
      viewQueryKey: string;
      previousViewQueryKey?: string;
      lastGood?: LastGoodSnapshot<TRow>;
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
  | { kind: "invalidate"; lastGood?: LastGoodSnapshot<TRow> }
  | { kind: "destroyed" };

const currentViewQueryKey = <TRow>(state: GridQueryState<TRow>): string | undefined => {
  if (state.kind === "idle") return undefined;
  return state.viewQueryKey;
};

export const reduceQueryState = <TRow>(
  state: GridQueryState<TRow>,
  event: StateEvent<TRow>,
): GridQueryState<TRow> => {
  if (event.kind === "destroyed") return { kind: "idle" };

  if (event.kind === "start-query") {
    if (state.kind === "idle") return { kind: "loading", viewQueryKey: event.viewQueryKey };
    // Already running queries: transition to refreshing.
    const next: GridQueryState<TRow> = {
      kind: "refreshing",
      viewQueryKey: event.viewQueryKey,
    };
    const prevKey = currentViewQueryKey(state);
    if (prevKey !== undefined && prevKey !== event.viewQueryKey) {
      (next as { previousViewQueryKey?: string }).previousViewQueryKey = prevKey;
    }
    if (event.lastGood !== undefined) {
      (next as { lastGood?: LastGoodSnapshot<TRow> }).lastGood = event.lastGood;
    }
    return next;
  }

  if (event.kind === "invalidate") {
    const prevKey = currentViewQueryKey(state);
    if (prevKey === undefined) return state;
    const next: GridQueryState<TRow> = { kind: "refreshing", viewQueryKey: prevKey };
    if (event.lastGood !== undefined) {
      (next as { lastGood?: LastGoodSnapshot<TRow> }).lastGood = event.lastGood;
    }
    return next;
  }

  // Cache events — ignore if view-query key doesn't match.
  if (event.kind === "visible-range-success" || event.kind === "visible-range-error") {
    const stateKey = currentViewQueryKey(state);
    if (stateKey !== event.viewQueryKey) return state;
    if (event.kind === "visible-range-success") {
      return { kind: "success", viewQueryKey: event.viewQueryKey, fetchedAt: event.fetchedAt };
    }
    // visible-range-error
    if (event.error.kind === "aborted") return state;
    const errState: GridQueryState<TRow> = {
      kind: "error",
      viewQueryKey: event.viewQueryKey,
      error: event.error,
    };
    if (state.kind === "refreshing" && state.lastGood !== undefined) {
      (errState as { lastGood?: LastGoodSnapshot<TRow> }).lastGood = state.lastGood;
    } else if (state.kind === "error" && state.lastGood !== undefined) {
      (errState as { lastGood?: LastGoodSnapshot<TRow> }).lastGood = state.lastGood;
    }
    return errState;
  }

  return state;
};
