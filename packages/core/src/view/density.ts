/**
 * Density and look host (master plan §8.15, D-26, R-PRO-21, R-APP-18). Framework-neutral and
 * attached to an api from the outside (`densityOf(api)`, WeakMap-cached), like `geometryOf`, so the
 * composition root needs no wiring.
 *
 * - `setDensity({ rowHeight, headerHeight?, groupRowHeight? })` applies through
 *   `api.setViewport({ rowHeight })`: the Virtualizer recomputes once, keeps the anchor row
 *   (INV-24) and nothing is fetched (INV-11). Presets are app data.
 * - `setLook({ banded?, lines? })` is view-only state read by the shell (Root data attributes);
 *   it never reaches the adapter.
 * - Controlled-option precedence (§7.6): while a controlled guard reports the option as
 *   controlled, the public setters return `validation` / `controlled-option`; the prop path
 *   (`applyDensity` / `applyLook`) is the only writer.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";

export interface DensityValue {
  readonly rowHeight: number;
  readonly headerHeight?: number;
  readonly groupRowHeight?: number;
}

export type LookLines = "horizontal" | "all" | "none";

export interface LookValue {
  readonly banded: boolean;
  readonly lines: LookLines;
}

/** The density with every height resolved (a header of 32 below a 36 row, else 36). */
export interface ResolvedDensity {
  readonly rowHeight: number;
  readonly headerHeight: number;
  readonly groupRowHeight: number;
  /** True once a density was set (by the prop or the setter); false while it is the grid default. */
  readonly explicit: boolean;
}

export type DensityOption = "density" | "look";

export interface DensityHost {
  setDensity(density: DensityValue): AdapterResult<void>;
  getDensity(): ResolvedDensity;
  subscribeDensity(listener: (density: ResolvedDensity) => void): () => void;
  setLook(look: Partial<LookValue>): AdapterResult<void>;
  getLook(): LookValue;
  /** True once a look was set (by the prop or the setter); until then the theme's own look applies. */
  isLookExplicit(): boolean;
  subscribeLook(listener: (look: LookValue) => void): () => void;
  /**
   * Installs the controlled-option guard (the shell's options channel). While `isControlled(name)`
   * is true the public setters fail with `validation` / `controlled-option`. Returns the removal.
   */
  setControlGuard(isControlled: (name: DensityOption) => boolean): () => void;
  /** The prop path: applies regardless of the guard. */
  applyDensity(density: DensityValue): AdapterResult<void>;
  applyLook(look: Partial<LookValue>): AdapterResult<void>;
}

export const DEFAULT_LOOK: LookValue = /* @__PURE__ */ Object.freeze({
  banded: false,
  lines: "horizontal",
});

const LINES: readonly LookLines[] = ["horizontal", "all", "none"];

/** Header height rule of the reference pages: 32 when the row is under 36, else 36 (OD-5). */
export const defaultHeaderHeight = (rowHeight: number): number => (rowHeight < 36 ? 32 : 36);

const isPositiveFinite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n > 0;

const controlledError = (name: DensityOption): AdapterResult<void> =>
  err({
    kind: "validation",
    code: "controlled-option",
    message: `"${name}" is controlled by the useGridApi option; the prop is the only writer. Leave it undefined to drive it from the API.`,
  });

const validateDensity = (density: DensityValue): AdapterResult<void> | undefined => {
  if (!isPositiveFinite(density.rowHeight)) {
    return err(gridError("validation", "density.rowHeight must be a positive finite number."));
  }
  if (density.headerHeight !== undefined && !isPositiveFinite(density.headerHeight)) {
    return err(gridError("validation", "density.headerHeight must be a positive finite number."));
  }
  if (density.groupRowHeight !== undefined && !isPositiveFinite(density.groupRowHeight)) {
    return err(gridError("validation", "density.groupRowHeight must be a positive finite number."));
  }
  return undefined;
};

const validateLook = (look: Partial<LookValue>): AdapterResult<void> | undefined => {
  if (look.banded !== undefined && typeof look.banded !== "boolean") {
    return err(gridError("validation", "look.banded must be a boolean."));
  }
  if (look.lines !== undefined && !LINES.includes(look.lines)) {
    return err(gridError("validation", 'look.lines must be "horizontal", "all" or "none".'));
  }
  return undefined;
};

const sameResolved = (a: ResolvedDensity, b: ResolvedDensity): boolean =>
  a.rowHeight === b.rowHeight &&
  a.headerHeight === b.headerHeight &&
  a.groupRowHeight === b.groupRowHeight &&
  a.explicit === b.explicit;

export const createDensityHost = <TRow>(api: GridApi<TRow>): DensityHost => {
  let explicit: DensityValue | undefined;
  let resolved: ResolvedDensity | undefined;
  let look: LookValue = DEFAULT_LOOK;
  let lookExplicit = false;
  let guard: ((name: DensityOption) => boolean) | undefined;
  const densityListeners = new Set<(density: ResolvedDensity) => void>();
  const lookListeners = new Set<(look: LookValue) => void>();

  const resolve = (): ResolvedDensity => {
    const rowHeight = explicit?.rowHeight ?? api.getSnapshot().viewport.rowHeight;
    const next: ResolvedDensity = {
      rowHeight,
      headerHeight: explicit?.headerHeight ?? defaultHeaderHeight(rowHeight),
      groupRowHeight: explicit?.groupRowHeight ?? rowHeight,
      explicit: explicit !== undefined,
    };
    // Keep the identity while the values are equal (stable for useSyncExternalStore).
    if (resolved !== undefined && sameResolved(resolved, next)) return resolved;
    resolved = next;
    return next;
  };

  const applyDensity = (density: DensityValue): AdapterResult<void> => {
    const invalid = validateDensity(density);
    if (invalid !== undefined) return invalid;
    // Through the Virtualizer: one recompute, anchor kept (INV-24), 0 fetches (INV-11).
    const applied = api.setViewport({ rowHeight: density.rowHeight });
    if (!applied.ok) return applied;
    explicit = {
      rowHeight: density.rowHeight,
      ...(density.headerHeight !== undefined ? { headerHeight: density.headerHeight } : {}),
      ...(density.groupRowHeight !== undefined ? { groupRowHeight: density.groupRowHeight } : {}),
    };
    const before = resolved;
    const next = resolve();
    if (next !== before) for (const listener of densityListeners) listener(next);
    return ok(undefined);
  };

  const applyLook = (patch: Partial<LookValue>): AdapterResult<void> => {
    const invalid = validateLook(patch);
    if (invalid !== undefined) return invalid;
    const next: LookValue = {
      banded: patch.banded ?? look.banded,
      lines: patch.lines ?? look.lines,
    };
    const wasExplicit = lookExplicit;
    lookExplicit = true;
    if (next.banded === look.banded && next.lines === look.lines && wasExplicit) {
      return ok(undefined);
    }
    look = Object.freeze(next);
    for (const listener of lookListeners) listener(look);
    return ok(undefined);
  };

  return {
    setDensity: (density) =>
      guard?.("density") === true ? controlledError("density") : applyDensity(density),
    getDensity: resolve,
    subscribeDensity(listener) {
      densityListeners.add(listener);
      return () => {
        densityListeners.delete(listener);
      };
    },
    setLook: (patch) => (guard?.("look") === true ? controlledError("look") : applyLook(patch)),
    getLook: () => look,
    isLookExplicit: () => lookExplicit,
    subscribeLook(listener) {
      lookListeners.add(listener);
      return () => {
        lookListeners.delete(listener);
      };
    },
    setControlGuard(isControlled) {
      guard = isControlled;
      return () => {
        if (guard === isControlled) guard = undefined;
      };
    },
    applyDensity,
    applyLook,
  };
};

const hosts = /* @__PURE__ */ new WeakMap<object, DensityHost>();

/** The density/look host of an api (created on first use; collected with the api). */
export const densityOf = <TRow>(api: GridApi<TRow>): DensityHost => {
  let host = hosts.get(api);
  if (host === undefined) {
    host = createDensityHost<TRow>(api);
    hosts.set(api, host);
  }
  return host;
};
