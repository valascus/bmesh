import { useSyncExternalStore } from "react";
import type { DensityValue, LookLines } from "@bmesh/core";

/**
 * How dense the lists are and what lines they have. It belongs to the user, not to a page: every
 * reference page reads and writes this one (R-PRO-49), in this tab and after a reload.
 */
export interface Look {
  readonly density: "compact" | "standard" | "comfortable";
  readonly banded: boolean;
  readonly lines: LookLines;
}

export const DEFAULT_LOOK: Look = { density: "standard", banded: false, lines: "horizontal" };
export const DENSITIES: Record<
  Look["density"],
  Required<Pick<DensityValue, "rowHeight" | "headerHeight">>
> = {
  compact: { rowHeight: 28, headerHeight: 32 },
  standard: { rowHeight: 36, headerHeight: 36 },
  comfortable: { rowHeight: 44, headerHeight: 36 },
};
const LINES: readonly LookLines[] = ["horizontal", "all", "none"];
const KEY = "bmesh-reference-look";

/** Anything that is not a look becomes the default, part by part. */
export const toLook = (value: Partial<Record<keyof Look, unknown>> | null | undefined): Look => ({
  density:
    typeof value?.density === "string" && value.density in DENSITIES
      ? (value.density as Look["density"])
      : DEFAULT_LOOK.density,
  banded: value?.banded === true,
  lines: LINES.find((lines) => lines === value?.lines) ?? DEFAULT_LOOK.lines,
});

const read = (): Look => {
  try {
    return toLook(JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Look> | null);
  } catch {
    return DEFAULT_LOOK;
  }
};

let current: Look | undefined;
const listeners = new Set<() => void>();
const getLook = (): Look => (current ??= read());
export const setLook = (change: Partial<Look>): void => {
  current = { ...getLook(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Full or forbidden: it lasts as long as the page.
  }
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useLook = (): Look => useSyncExternalStore(subscribe, getLook, () => DEFAULT_LOOK);
