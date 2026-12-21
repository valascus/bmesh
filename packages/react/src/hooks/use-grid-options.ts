/**
 * Hooks over the internal options channel (`grid-options.ts`). Each subscribes to the channel and
 * re-renders only when its own value changes.
 */
import { useCallback, useSyncExternalStore } from "react";
import type { GridApi } from "@bmesh/core";
import type { GridPart } from "../types/v2-contracts";
import { gridOptionsOf, type GridOptionValues } from "./grid-options";

const useChannelValue = <TRow, T>(api: GridApi<TRow>, read: () => T): T => {
  const subscribe = useCallback(
    (listener: () => void) => gridOptionsOf(api).subscribe(listener),
    [api],
  );
  return useSyncExternalStore(subscribe, read, read);
};

/** The `portalContainer` option: menus and popovers render into it (R-APP-34, T-CP-07). */
export const usePortalContainer = <TRow>(api: GridApi<TRow>): HTMLElement | null | undefined =>
  useChannelValue(api, () => gridOptionsOf(api).get("portalContainer"));

/** Resolved `getTestId(part)` (T-CP-08). */
export const useTestId = <TRow>(api: GridApi<TRow>, part: GridPart): string | undefined =>
  useChannelValue(api, () => gridOptionsOf(api).testId(part));

/** A controlled-by-value option (density, look, ...). */
export const useGridOption = <TRow, K extends "density" | "look" | "live" | "totals">(
  api: GridApi<TRow>,
  name: K,
): GridOptionValues<TRow>[K] => useChannelValue(api, () => gridOptionsOf(api).get(name));
