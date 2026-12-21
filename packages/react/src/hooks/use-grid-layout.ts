/**
 * `useGridLayout(selector)` (master plan §7.8): subscribes to `onLayout` and re-renders only when
 * the selected value changes. The api-first overload works outside Root.
 */
import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import { geometryOf, type GridApi, type GridLayout } from "@bmesh/core";
import { BMeshContext } from "./use-grid-api-context";

export function useGridLayout<T>(selector: (layout: GridLayout) => T): T;
export function useGridLayout<TRow, T>(api: GridApi<TRow>, selector: (layout: GridLayout) => T): T;
export function useGridLayout<TRow, T>(
  apiOrSelector: GridApi<TRow> | ((layout: GridLayout) => T),
  maybeSelector?: (layout: GridLayout) => T,
): T {
  const context = useContext(BMeshContext);
  const api =
    typeof apiOrSelector === "function"
      ? (context?.api as GridApi<TRow> | undefined)
      : apiOrSelector;
  const selector = (typeof apiOrSelector === "function" ? apiOrSelector : maybeSelector) as (
    layout: GridLayout,
  ) => T;
  if (api === undefined) {
    throw new Error(
      "useGridLayout(selector) must be called inside <BMesh.Root>; pass the api otherwise.",
    );
  }
  const cache = useRef<{ layout: GridLayout; value: T } | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => geometryOf(api).onLayout(listener),
    [api],
  );
  const read = (): T => {
    const layout = geometryOf(api).peekLayout();
    const cached = cache.current;
    if (cached !== null && cached.layout === layout) return cached.value;
    const value = selector(layout);
    if (cached !== null && Object.is(cached.value, value)) {
      cache.current = { layout, value: cached.value };
      return cached.value;
    }
    cache.current = { layout, value };
    return value;
  };
  return useSyncExternalStore(subscribe, read, read);
}
