import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";
import { gridSourceOf, type GridSelectorState } from "../store/grid-source";
import { BMeshContext } from "./use-grid-api-context";

export type { GridSelectorState } from "../store/grid-source";

export type EqualityFn<T> = (a: T, b: T) => boolean;

/** Shallow equality for plain objects and arrays (one level, `Object.is` per key/item). */
export const shallowEqual = <T>(a: T, b: T): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false;
    }
  }
  return true;
};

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
 * pending intents) until stream (b) moves it onto {@link useGridSelector}. Not public.
 */
export const useSnapshotSelector = <TRow, T>(
  api: GridApi<TRow>,
  selector: (snapshot: GridSnapshot<TRow>) => T,
  isEqual: EqualityFn<T> = Object.is,
): T => {
  const subscribe = useCallback(
    (listener: () => void) => api.subscribe(listener, { render: true }),
    [api],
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
