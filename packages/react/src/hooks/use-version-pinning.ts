import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { GridApi } from "@bmesh/core";

/**
 * The pinning surface of `createVersionPinnedAdapter` (`@bmesh/adapter-kit`), structurally typed so
 * `@bmesh/react` does not depend on the adapter kit.
 */
export interface VersionPinSource<TVersion> {
  getPinState(): { readonly version: TVersion | undefined; readonly stale: boolean };
  subscribePin(listener: () => void): () => void;
  reset(): void;
  bindGrid(grid: Pick<GridApi<unknown>, "subscribe" | "getSnapshot">): () => void;
}

export interface VersionPinning<TVersion> {
  /** The version every request of the current read is pinned to (undefined before the first page). */
  version: TVersion | undefined;
  /** The source refused the pinned version: the data moved on. Show a banner with `reload`. */
  stale: boolean;
  /** Start a fresh read at the current version: unpin, then refetch (one request window). */
  reload(): void;
}

/**
 * Data-version pinning for a grid (design note: docs/guides/data-version-pinning.md). Binds the
 * pinned adapter to the grid's view-query key (a new question reads the current version) and exposes
 * the stale state, to show as "data moved on — Reload". Re-renders only when the pin changes.
 */
export const useVersionPinning = <TRow, TVersion>(
  api: GridApi<TRow>,
  source: VersionPinSource<TVersion>,
): VersionPinning<TVersion> => {
  useEffect(
    () => source.bindGrid(api as unknown as Pick<GridApi<unknown>, "subscribe" | "getSnapshot">),
    [api, source],
  );
  const state = useSyncExternalStore(source.subscribePin, source.getPinState, source.getPinState);
  const reload = useCallback(() => {
    source.reset();
    api.refresh({ mode: "reset" });
  }, [api, source]);
  return { version: state.version, stale: state.stale, reload };
};
