import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { gridSourceOf, type GridSelectorState } from "../store/grid-source";
import { shallowEqual } from "../store/shallow-equal";
import { BMeshContext } from "./use-grid-api-context";

export { shallowEqual };

export type { GridSelectorState } from "../store/grid-source";

export type EqualityFn<T> = (a: T, b: T) => boolean;

/**
 * Memoised selection over an external store: re-runs the selector when the source value or the
 * selector changes, and keeps the previous result while `isEqual` holds (stable identity for
 * `useSyncExternalStore`).
 */
const useSelected = <S, T>(
  subscribe: (listener: () => void) => () => void,
  getSource: () => S,
  selector: (source: S) => T,
  isEqual: EqualityFn<T>,
): T => {
  const cache = useRef<{ source: S; selector: (source: S) => T; value: T } | null>(null);
  const getSelection = (): T => {
    const source = getSource();
    const cached = cache.current;
    if (cached && cached.source === source && cached.selector === selector) return cached.value;
    const next = selector(source);
    if (cached && isEqual(cached.value, next)) {
      cached.source = source;
      cached.selector = selector;
      return cached.value;
    }
    cache.current = { source, selector, value: next };
    return next;
  };
  return useSyncExternalStore(subscribe, getSelection, getSelection);
};

/**
 * Internal: a slice of the raw `GridSnapshot`. Kept for the pre-v2 chrome (GridView, Header,
 * pending intents) until stream (b) moves it onto {@link useGridSelector}. Not public. Only a
 * selector that `readsFocus` hears of a mere move of the focused cell: one for each arrow key.
 */
export const useSnapshotSelector = <TRow, T>(
  api: GridApi<TRow>,
  selector: (snapshot: GridSnapshot<TRow>) => T,
  isEqual: EqualityFn<T> = Object.is,
  readsFocus = false,
): T => {
  const subscribe = useCallback(
    (listener: () => void) =>
      readsFocus
        ? api.subscribe(listener, { render: true })
        : gridSourceOf(api).subscribeSnapshot(listener),
    [api, readsFocus],
  );
  return useSelected(subscribe, api.getSnapshot, selector, isEqual);
};

/** Resolves the api of the api-first overload, else the enclosing `<BMesh>` context. */
export const useResolvedApi = <TRow>(api: GridApi<TRow> | undefined): GridApi<TRow> => {
  const ctx = useContext(BMeshContext);
  const resolved = api ?? (ctx?.api as GridApi<TRow> | undefined);
  if (resolved === undefined) {
    throw new Error("<BMesh> context is missing - pass the api or call this hook inside <BMesh>.");
  }
  return resolved;
};

const isApi = (value: unknown): value is GridApi<unknown> =>
  typeof value === "object" && value !== null && "getSnapshot" in value;

/**
 * Subscribes to a slice of {@link GridSelectorState} (master plan §7.7). Re-renders only when
 * `!isEqual(prev, next)` (default `Object.is`). Scroll position is not selectable. `api` may be
 * omitted inside `<BMesh>`.
 */
export function useGridSelector<TRow, T>(
  api: GridApi<TRow>,
  selector: (state: GridSelectorState<TRow>) => T,
  isEqual?: EqualityFn<T>,
): T;
export function useGridSelector<TRow, T>(
  selector: (state: GridSelectorState<TRow>) => T,
  isEqual?: EqualityFn<T>,
): T;
export function useGridSelector<TRow, T>(
  first: GridApi<TRow> | ((state: GridSelectorState<TRow>) => T),
  second?: ((state: GridSelectorState<TRow>) => T) | EqualityFn<T>,
  third?: EqualityFn<T>,
): T {
  const apiArg = isApi(first) ? (first as GridApi<TRow>) : undefined;
  const selector = (apiArg ? second : first) as (state: GridSelectorState<TRow>) => T;
  const isEqual = ((apiArg ? third : second) ?? Object.is) as EqualityFn<T>;
  const api = useResolvedApi(apiArg);
  const source = gridSourceOf(api);
  return useSelected(source.subscribeChrome, source.getSelectorState, selector, isEqual);
}
