import { useCallback, useRef, useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";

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
 * Subscribes to a slice of the grid snapshot (master plan §7.7). The component re-renders only
 * when `isEqual(previousSlice, nextSlice)` is false, so a scroll that changes `viewport` does not
 * re-render chrome that selects `columnLayout`. The selector may be an inline function; it is
 * re-run when the snapshot or the selector changes, and an equal result keeps the previous value
 * (stable identity for `useSyncExternalStore`).
 */
export const useGridSelector = <TRow, T>(
  api: GridApi<TRow>,
  selector: (snapshot: GridSnapshot<TRow>) => T,
  isEqual: EqualityFn<T> = Object.is,
): T => {
  const cache = useRef<{
    snapshot: GridSnapshot<TRow>;
    selector: (snapshot: GridSnapshot<TRow>) => T;
    value: T;
  } | null>(null);

  const getSelection = (): T => {
    const snapshot = api.getSnapshot();
    const cached = cache.current;
    if (cached && cached.snapshot === snapshot && cached.selector === selector) {
      return cached.value;
    }
    const next = selector(snapshot);
    if (cached && isEqual(cached.value, next)) {
      cached.snapshot = snapshot;
      cached.selector = selector;
      return cached.value;
    }
    cache.current = { snapshot, selector, value: next };
    return next;
  };

  const subscribe = useCallback((listener: () => void) => api.subscribe(listener), [api]);
  return useSyncExternalStore(subscribe, getSelection, getSelection);
};
