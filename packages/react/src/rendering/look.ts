/**
 * Look and density on Root (master plan §8.15, D-26, R-PRO-21).
 *
 * - `rootLookAttributes(look)`: the Root data attributes the themes style (`banded`, `lines`).
 * - `attachDensityLook(api)`: bridges the controlled `density` / `look` options of the options
 *   channel (`grid-options.ts`) to core's `densityOf(api)`. The prop is the only writer while the
 *   option is controlled; the core setters then return `validation` / `controlled-option`.
 * - `useRootDensityLook(api, rootRef)`: subscribes to the density host and writes the Root
 *   attributes and, once a density was set, `--bmesh-row-height` / `--bmesh-header-height` /
 *   `--bmesh-group-row-height` (the theme defaults stay in force until then).
 */
import { useCallback, useLayoutEffect, useSyncExternalStore, type RefObject } from "react";
import { densityOf, type GridApi, type LookValue } from "@bmesh/core";
import { gridOptionsOf, structuralKey } from "../hooks/grid-options";

/** `data-look-banded` / `data-look-lines` for the Root element. */
export const rootLookAttributes = (look: LookValue): Record<string, string> => ({
  "data-look-banded": String(look.banded),
  "data-look-lines": look.lines,
});

/**
 * Applies the channel's `density` / `look` values to the density host now and on every channel
 * change (structurally compared, so an unrelated option change applies nothing). Installs the
 * controlled-option guard. Returns the detach.
 */
export const attachDensityLook = <TRow>(api: GridApi<TRow>): (() => void) => {
  const channel = gridOptionsOf(api);
  const host = densityOf(api);
  const releaseGuard = host.setControlGuard((name) => channel.isControlled(name));
  const applied = new Map<string, string>();
  const sync = (): void => {
    const density = channel.get("density");
    if (density !== undefined) {
      const key = structuralKey(density);
      if (applied.get("density") !== key) {
        applied.set("density", key);
        host.applyDensity(density);
      }
    }
    const look = channel.get("look");
    if (look !== undefined) {
      const key = structuralKey(look);
      if (applied.get("look") !== key) {
        applied.set("look", key);
        host.applyLook(look);
      }
    }
  };
  sync();
  const unsubscribe = channel.subscribe(sync);
  return () => {
    unsubscribe();
    releaseGuard();
  };
};

/** Root: reactive density/look; writes the data attributes' source and the CSS variables. */
export const useRootDensityLook = <TRow>(
  api: GridApi<TRow>,
  rootRef: RefObject<HTMLElement | null>,
): Record<string, string> => {
  const host = densityOf(api);
  const subscribeLook = useCallback((l: () => void) => host.subscribeLook(l), [host]);
  const subscribeDensity = useCallback((l: () => void) => host.subscribeDensity(l), [host]);
  const look = useSyncExternalStore(subscribeLook, host.getLook, host.getLook);
  const density = useSyncExternalStore(subscribeDensity, host.getDensity, host.getDensity);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const names = ["--bmesh-row-height", "--bmesh-header-height", "--bmesh-group-row-height"];
    if (!density.explicit) {
      for (const name of names) root.style.removeProperty(name);
      return;
    }
    root.style.setProperty("--bmesh-row-height", `${density.rowHeight}px`);
    root.style.setProperty("--bmesh-header-height", `${density.headerHeight}px`);
    root.style.setProperty("--bmesh-group-row-height", `${density.groupRowHeight}px`);
  }, [rootRef, density]);

  return {
    // Until a look is set the theme keeps its own look (no attributes, no behavioural change).
    ...(host.isLookExplicit() ? rootLookAttributes(look) : {}),
    ...(density.explicit ? { "data-density": String(density.rowHeight) } : {}),
  };
};
