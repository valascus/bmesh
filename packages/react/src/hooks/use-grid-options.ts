/**
 * Hooks over the internal options channel (`grid-options.ts`). Each subscribes to the channel and
 * re-renders only when its own value changes.
 */
import { useSyncExternalStore } from "react";
import type { GridApi } from "@bmesh/core";
import type { GridPart } from "../types/shell-contracts";
import { gridOptionsOf } from "./grid-options";

const useChannelValue = <TRow, T>(api: GridApi<TRow>, read: () => T): T =>
  useSyncExternalStore(gridOptionsOf(api).subscribe, read, read);

/** The `portalContainer` option: menus and popovers render into it (R-APP-34, T-CP-07). */
export const usePortalContainer = <TRow>(api: GridApi<TRow>): HTMLElement | null | undefined =>
  useChannelValue(api, () => gridOptionsOf(api).get("portalContainer"));

/** Resolved `getTestId(part)` (T-CP-08). */
export const useTestId = <TRow>(api: GridApi<TRow>, part: GridPart): string | undefined =>
  useChannelValue(api, () => gridOptionsOf(api).testId(part));
