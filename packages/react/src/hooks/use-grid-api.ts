import { useLayoutEffect, useState } from "react";
import { createGrid, type CreateGridOptions, type GridApi } from "@bmesh/core";
import type { ReactColumnOverlay } from "../types/react-column-overlay";

/**
 * Options of {@link useGridApi} (master plan §7.6). Option classes:
 *
 * - **Lifecycle key**: `gridKey`. The only option whose change destroys and recreates the grid.
 * - **Read once per `gridKey`**: `initialState` and the construction scalars (`rowHeight`,
 *   `detailRows`, `prefetchRows`, ...). A later change is ignored with a dev warning.
 * - **Latest-ref**: `columns` (applied in place through `setColumnOverlays`; identity never
 *   rebuilds or fetches) and `getRowId` (a changed function after start is ignored with a dev
 *   warning).
 * - **Controlled by value**: `adapter` (by identity: a change is an in-place `setAdapter`, one
 *   fetch) and `enabled` (maps to `start()`/`stop()`).
 */
export type UseGridApiOptions<TRow> = Omit<
  CreateGridOptions<TRow>,
  "columns" | "enabled" | "scheduler"
> & {
  /** Applied in place by column id; identity changes never rebuild or fetch. */
  columns?: readonly ReactColumnOverlay<TRow>[];
  /** `false`: constructed but not started. Flipping it starts/stops without recreating. */
  enabled?: boolean;
  /** The only lifecycle key. Default: one grid per mount. */
  gridKey?: string;
};

/** Construction scalars that are read once per gridKey (compared by value for the dev warning). */
const READ_ONCE_SCALARS = [
  "rowHeight",
  "detailRows",
  "detailRowEstimatedHeight",
  "prefetchRows",
  "maxRowsPerRequest",
  "maxCachedRanges",
  "maxLoadedRows",
  "gapPolicy",
  "filterDebounceMs",
  "sortDebounceMs",
] as const satisfies readonly (keyof UseGridApiOptions<unknown>)[];

interface GridHolder<TRow> {
  readonly gridKey: string | undefined;
  readonly api: GridApi<TRow>;
  readonly getRowId: UseGridApiOptions<TRow>["getRowId"];
  readonly initialStateKey: string | undefined;
  readonly scalars: ReadonlyMap<string, unknown>;
  /** Overlays last handed to the grid (construction or setColumnOverlays). */
  columns: readonly ReactColumnOverlay<TRow>[] | undefined;
  /** Bumped by every effect mount and cleanup; a deferred destroy runs only if unchanged. */
  epoch: number;
  readonly warned: Set<string>;
}

const isDev = (): boolean => import.meta.env.DEV;

const warnOnce = <TRow>(holder: GridHolder<TRow>, code: string, message: string): void => {
  if (!isDev() || holder.warned.has(code)) return;
  holder.warned.add(code);
  // NOT routed through api.diagnostics: `DiagnosticsApi` only exposes `subscribeWarnings` (listen);
  // emitting a warning is `DiagnosticsController.warn`, which stays internal to the grid.
  // Revisit when core exposes an emit path for shell-originated warnings.
  console.warn(`[bmesh] ${code}: ${message}`);
};

const stableKey = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
};

const createHolder = <TRow>(options: UseGridApiOptions<TRow>): GridHolder<TRow> => {
  const { gridKey, enabled, ...gridOptions } = options;
  void enabled;
  return {
    gridKey,
    // Side-effect free (INV-2): the grid is started by the layout effect, never during render.
    api: createGrid<TRow>({ ...gridOptions, enabled: false }),
    getRowId: options.getRowId,
    initialStateKey: stableKey(options.initialState),
    scalars: new Map(READ_ONCE_SCALARS.map((name) => [name, options[name]] as const)),
    columns: options.columns,
    epoch: 0,
    warned: new Set(),
  };
};

const shallowEqualObject = (a: object, b: object): boolean => {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) =>
    Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
};

const overlaysEqual = <TRow>(
  a: readonly ReactColumnOverlay<TRow>[] | undefined,
  b: readonly ReactColumnOverlay<TRow>[] | undefined,
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((overlay, index) => {
    const other = b[index];
    return other !== undefined && shallowEqualObject(overlay, other);
  });
};

/**
 * Owns one `GridApi` per `gridKey` (master plan §7.6, INV-2):
 * 1. Referentially stable for a given `gridKey`; no other option rebuilds the grid.
 * 2. Construction (during render) is side-effect free.
 * 3. `start()` runs in a layout effect and `stop()` in its cleanup; `destroy()` is deferred by a
 *    microtask and skipped when the effect re-mounts first, so StrictMode
 *    mount → unmount → mount issues exactly one request.
 * 4. `adapter` identity change → in-place `setAdapter` (one fetch).
 */
export const useGridApi = <TRow>(options: UseGridApiOptions<TRow>): GridApi<TRow> => {
  const [stored, setStored] = useState(() => createHolder(options));
  let holder = stored;
  if (holder.gridKey !== options.gridKey) {
    // "Adjust state during render": React re-renders immediately with the new holder. The old
    // api is stopped and destroyed by the effect cleanups below.
    holder = createHolder(options);
    setStored(holder);
  }
  const api = holder.api;
  const enabled = options.enabled !== false;

  // Controlled: adapter identity → in-place swap. A no-op on mount (same identity).
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    const result = api.setAdapter(options.adapter);
    if (!result.ok && isDev()) {
      console.error(`[bmesh] setAdapter rejected the new adapter: ${result.error.message}`);
    }
  }, [api, options.adapter]);

  // Latest-ref: columns are applied in place; identity alone never rebuilds or fetches.
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    if (overlaysEqual(holder.columns, options.columns)) return;
    holder.columns = options.columns;
    const result = api.setColumnOverlays(options.columns ?? []);
    if (!result.ok && isDev()) {
      console.error(`[bmesh] setColumnOverlays rejected the columns: ${result.error.message}`);
    }
  }, [api, holder, options.columns]);

  // Lifecycle: enabled → start/stop. Destroy is deferred so a StrictMode (or enabled-toggle)
  // re-mount within the same task cancels it.
  useLayoutEffect(() => {
    holder.epoch += 1;
    if (enabled) api.start();
    return () => {
      api.stop();
      holder.epoch += 1;
      const epoch = holder.epoch;
      queueMicrotask(() => {
        if (holder.epoch === epoch) api.destroy();
      });
    };
  }, [api, holder, enabled]);

  // Read-once and latest-ref options: dev warnings only, never a rebuild.
  useLayoutEffect(() => {
    if (!isDev()) return;
    if (options.getRowId !== holder.getRowId && api.status !== "created") {
      warnOnce(
        holder,
        "getRowId-changed",
        "getRowId changed after start and is ignored. Pass a stable (module-level or memoised) function.",
      );
    }
    if (stableKey(options.initialState) !== holder.initialStateKey) {
      warnOnce(
        holder,
        "option-ignored:initialState",
        "initialState is read once per gridKey; the change is ignored. Change gridKey to rebuild.",
      );
    }
    for (const name of READ_ONCE_SCALARS) {
      if (!Object.is(options[name], holder.scalars.get(name))) {
        warnOnce(
          holder,
          `option-ignored:${name}`,
          `${name} is read once per gridKey; the change is ignored. Change gridKey to rebuild.`,
        );
      }
    }
  });

  return api;
};
