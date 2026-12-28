import { useLayoutEffect, useRef } from "react";
import type { GridApi, Observable } from "@bmesh/core";
import { useResolvedApi } from "./use-grid-selector";

/** The name of an event of `api.events`. */
export type GridEventName = keyof GridApi<never>["events"];

/** What the listeners of an event of `api.events` get. */
export type GridEventOf<TRow, K extends GridEventName> =
  GridApi<TRow>["events"][K] extends Observable<infer TEvent> ? TEvent : never;

type Handler<TRow, K extends GridEventName> = ((event: GridEventOf<TRow, K>) => void) | undefined;

/** @internal `useGridEvent` with its api at hand: all that `<BMesh>` needs. */
export const useApiEvent = <TRow, K extends GridEventName>(
  api: GridApi<TRow>,
  name: K,
  handler: Handler<TRow, K>,
): void => {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  const isHeard = handler !== undefined;
  useLayoutEffect(() => {
    if (!isHeard) return undefined;
    const events = api.events[name] as unknown as Observable<GridEventOf<TRow, K>>;
    return events.subscribe((event) => latest.current?.(event));
  }, [api, name, isHeard]);
};

/**
 * Listens to `api.events[name]` while the component is mounted: one subscription, and the newest
 * handler is called, so it may be written inline. `api` may be left out inside `<BMesh>` or
 * `BMeshProvider`. Without a handler nothing listens.
 */
export function useGridEvent<TRow, K extends GridEventName>(
  api: GridApi<TRow>,
  name: K,
  handler: Handler<TRow, K>,
): void;
export function useGridEvent<K extends GridEventName, TRow = unknown>(
  name: K,
  handler: Handler<TRow, K>,
): void;
export function useGridEvent<TRow, K extends GridEventName>(
  first: GridApi<TRow> | K,
  second: K | Handler<TRow, K>,
  third?: Handler<TRow, K>,
): void {
  const isNamed = typeof first === "string";
  const api = useResolvedApi(isNamed ? undefined : (first as GridApi<TRow>));
  const name = (isNamed ? first : second) as K;
  const handler = (isNamed ? second : third) as Handler<TRow, K>;
  useApiEvent(api, name, handler);
}
