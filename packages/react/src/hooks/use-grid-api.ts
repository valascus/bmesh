import { useLayoutEffect, useState } from "react";
import { createGrid, type CreateGridOptions, type GridApi } from "@bmesh/core";
import { attachDensityLook } from "../rendering/look";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import {
  CONTROLLED_OPTIONS,
  LATEST_REF_OPTIONS,
  READ_ONCE_OPTIONS,
  controlledOptionError,
  gridOptionsOf,
  hasViewportHost,
  initGridOptions,
  structuralKey,
  type GridOptionValues,
} from "./grid-options";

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
 *
 * The §7.6 additions live in the internal options channel (`grid-options.ts`) until core grows
 * the matching setters:
 * - read once per `gridKey`: `initialViewState`, `requestScheduler`, `blockCache`, `deferUntilSized`;
 * - latest-ref: `announcer`, `getTestId`, `portalContainer`, `clock`, and the function members of
 *   `interaction`;
 * - controlled by value (compared structurally; an equal value does nothing, a changed one is
 *   applied in place): `density`, `look`, `live`, `totals`, `selectionPolicy`, and the scalar
 *   members of `interaction`. While supplied, the setter returns `validation`/`controlled-option`.
 *   Of `live` (`deferredLive()`) only `mode` can change later.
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
} & GridOptionValues<TRow>;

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

/**
 * Immutable per-api record held in React state. Never mutated: the React Compiler rejects
 * mutation of state values (R-NFR-05). Mutable bookkeeping lives in {@link bookkeepingOf}.
 */
interface GridHolder<TRow> {
  readonly gridKey: string | undefined;
  readonly api: GridApi<TRow>;
  readonly getRowId: UseGridApiOptions<TRow>["getRowId"];
  readonly initialStateKey: string | undefined;
  readonly scalars: ReadonlyMap<string, unknown>;
  /** Overlays handed to the grid at construction. */
  readonly initialColumns: readonly ReactColumnOverlay<TRow>[] | undefined;
  /** Structural keys of the read-once §7.6 options at construction. */
  readonly readOnceKeys: ReadonlyMap<string, string>;
}

/** Mutable per-api bookkeeping, touched only from effects (never during render). */
interface Bookkeeping {
  /** Overlays last handed to the grid (construction or setColumnOverlays). */
  columns: readonly ReactColumnOverlay<never>[] | undefined;
  /** Bumped by every effect mount and cleanup; a deferred destroy runs only if unchanged. */
  epoch: number;
  readonly warned: Set<string>;
}

// Keyed by api, so a new api (gridKey change, re-creation after a hide) starts fresh and a
// dropped api is collected with its bookkeeping.
const bookkeeping = new WeakMap<GridApi<never>, Bookkeeping>();

const bookkeepingOf = <TRow>(holder: GridHolder<TRow>): Bookkeeping => {
  const key = holder.api as unknown as GridApi<never>;
  let entry = bookkeeping.get(key);
  if (entry === undefined) {
    entry = {
      columns: holder.initialColumns as Bookkeeping["columns"],
      epoch: 0,
      warned: new Set(),
    };
    bookkeeping.set(key, entry);
  }
  return entry;
};

// The development checks below are written out in place: bundlers drop the code of a production build
// only when they can fold the condition itself, not a call.
const warnOnce = <TRow>(holder: GridHolder<TRow>, code: string, message: string): void => {
  const { warned } = bookkeepingOf(holder);
  if (typeof process === "undefined" || process.env.NODE_ENV === "production" || warned.has(code))
    return;
  warned.add(code);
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

/** Splits the §7.6 channel options off the createGrid options. */
const splitOptions = <TRow>(options: UseGridApiOptions<TRow>) => {
  const {
    gridKey,
    enabled,
    density,
    look,
    live,
    totals,
    selectionPolicy,
    interaction,
    clock,
    announcer,
    getTestId,
    portalContainer,
    initialViewState,
    requestScheduler,
    blockCache,
    deferUntilSized,
    ...gridOptions
  } = options;
  void gridKey;
  void enabled;
  const channel: GridOptionValues<TRow> = {
    density,
    look,
    live,
    totals,
    selectionPolicy,
    interaction,
    clock,
    announcer,
    getTestId,
    portalContainer,
    initialViewState,
    requestScheduler,
    blockCache,
    deferUntilSized,
  };
  return { gridOptions, channel };
};

const createHolder = <TRow>(options: UseGridApiOptions<TRow>): GridHolder<TRow> => {
  const { gridOptions, channel } = splitOptions(options);
  // Side-effect free (INV-2): the grid is started by the layout effect, never during render.
  const { live } = channel;
  const api = createGrid<TRow>({ ...gridOptions, ...(live ? { live } : {}), enabled: false });
  const values = initGridOptions(api, channel);
  if (live) {
    // While the option is supplied, its mode is the only one the setter takes.
    const { setLiveMode } = api;
    api.setLiveMode = (mode) =>
      values.isControlled("live") && values.get("live")!.mode !== mode
        ? controlledOptionError("live")
        : setLiveMode(mode);
  }
  attachDensityLook(api); // controlled density/look -> core's density host (P2 stream d)
  if (options.initialViewState !== undefined) {
    // A created api records view state without fetching (INV-2); start() loads it.
    const applied = api.applyViewState(options.initialViewState);
    if (!applied.ok && typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      console.error(`[bmesh] initialViewState was rejected: ${applied.error.message}`);
    }
  }
  return {
    gridKey: options.gridKey,
    api,
    getRowId: options.getRowId,
    initialStateKey: stableKey(options.initialState),
    scalars: new Map(READ_ONCE_SCALARS.map((name) => [name, options[name]] as const)),
    initialColumns: options.columns,
    readOnceKeys: new Map(
      READ_ONCE_OPTIONS.map((name) => [name, readOnceKey(options[name])] as const),
    ),
  };
};

/** Read-once options compare structurally; a scheduler instance compares by identity. */
const schedulerIds = new WeakMap<object, number>();
let nextSchedulerId = 0;
const readOnceKey = (value: unknown): string => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const hasFunction = Object.values(value).some((member) => typeof member === "function");
    if (hasFunction) {
      let id = schedulerIds.get(value);
      if (id === undefined) {
        nextSchedulerId += 1;
        id = nextSchedulerId;
        schedulerIds.set(value, id);
      }
      return `#instance:${id}`;
    }
  }
  return structuralKey(value);
};

/**
 * Applies the controlled §7.6 options (structurally compared: inline objects recreated every
 * render cost 0 setter calls, T-FD-13) and stores the latest-ref ones.
 */
const syncChannelOptions = <TRow>(api: GridApi<TRow>, options: UseGridApiOptions<TRow>): void => {
  const channel = gridOptionsOf(api);
  for (const name of CONTROLLED_OPTIONS) channel.applyControlled(name, options[name] as never);
  const latest: Record<string, unknown> = {};
  for (const name of LATEST_REF_OPTIONS) latest[name] = options[name];
  channel.setLatest(latest as never);
  if (options.live) api.setLiveMode(options.live.mode);
};

/** Applies `columns` in place unless they equal (shallowly) what the grid already has. */
const syncColumns = <TRow>(
  holder: GridHolder<TRow>,
  columns: readonly ReactColumnOverlay<TRow>[] | undefined,
): void => {
  const entry = bookkeepingOf(holder);
  if (overlaysEqual(entry.columns as readonly ReactColumnOverlay<TRow>[] | undefined, columns)) {
    return;
  }
  entry.columns = columns as Bookkeeping["columns"];
  const result = holder.api.setColumnOverlays(columns ?? []);
  if (!result.ok && typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
    console.error(`[bmesh] setColumnOverlays rejected the columns: ${result.error.message}`);
  }
};

/**
 * Whether the Body viewport has a box: a hidden element (a closed dialog, `display: none`) reports
 * 0 × 0, while an auto-height grid in a block container has a width and grows with its rows, so
 * either dimension counts (DV-02-3).
 */
const isSized = <TRow>(api: GridApi<TRow>): boolean => {
  const { viewport } = api.getSnapshot();
  return viewport.containerHeight > 0 || viewport.containerWidth > 0;
};

/**
 * Starts the lifecycle epoch; returns the cleanup that stops and defers the destroy.
 *
 * `deferUntilSized` (default true, E-5): a grid mounted at zero size (a closed dialog, a hidden
 * tab) waits for its first non-zero viewport before it issues `initial`, so it never fetches a
 * window for a 0 px viewport and then another for the real one. It applies only while a Body
 * viewport is mounted to measure; the viewport reports its size in a layout effect that runs
 * before this one.
 */
const mountLifecycle = <TRow>(holder: GridHolder<TRow>, enabled: boolean): (() => void) => {
  const entry = bookkeepingOf(holder);
  const { api } = holder;
  entry.epoch += 1;
  let stopWaiting: (() => void) | undefined;
  if (enabled) {
    const defer = gridOptionsOf(api).get("deferUntilSized") !== false;
    if (defer && hasViewportHost(api) && !isSized(api)) {
      const off = api.subscribe(() => {
        if (!isSized(api)) return;
        stopWaiting?.();
        api.start();
      });
      stopWaiting = () => {
        off();
        stopWaiting = undefined;
      };
    } else {
      api.start();
    }
  }
  return () => {
    stopWaiting?.();
    api.stop();
    entry.epoch += 1;
    const epoch = entry.epoch;
    queueMicrotask(() => {
      if (entry.epoch === epoch) api.destroy();
    });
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
 * 5. Hidden `<Activity>` / re-suspended `<Suspense>`: layout cleanups run (the grid stops and is
 *    destroyed) but hook state survives; on show the hook builds a fresh api for the same
 *    `gridKey` (one new initial request) instead of returning a dead one.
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
    if (!result.ok && typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      console.error(`[bmesh] setAdapter rejected the new adapter: ${result.error.message}`);
    }
  }, [api, options.adapter]);

  // Controlled-by-value and latest-ref §7.6 options: every commit, structurally compared.
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    syncChannelOptions(api, options);
  });

  // Latest-ref: columns are applied in place; identity alone never rebuilds or fetches.
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    syncColumns(holder, options.columns);
  }, [api, holder, options.columns]);

  // Lifecycle: enabled → start/stop. Destroy is deferred so a StrictMode (or enabled-toggle)
  // re-mount within the same task cancels it.
  useLayoutEffect(() => {
    if (api.status === "destroyed") {
      // The deferred destroy ran but hook state survived: an `<Activity mode="hidden">` subtree or
      // a re-suspended `<Suspense>` boundary runs layout cleanups without unmounting. Rebuild for
      // the same gridKey from the latest options (initialState and the read-once scalars are read
      // again: read-once is per api instance). The re-render runs these effects for the new api.
      setStored(createHolder(options));
      return undefined;
    }
    return mountLifecycle(holder, enabled);
    // `options` is read only to rebuild a destroyed api; it must not re-run the lifecycle.
  }, [api, holder, enabled]);

  // Read-once and latest-ref options: dev warnings only, never a rebuild.
  useLayoutEffect(() => {
    if (typeof process === "undefined" || process.env.NODE_ENV === "production") return;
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
    for (const name of READ_ONCE_OPTIONS) {
      if (readOnceKey(options[name]) !== holder.readOnceKeys.get(name)) {
        warnOnce(
          holder,
          `option-ignored:${name}`,
          `${name} is read once per gridKey; the change is ignored. Change gridKey to rebuild.`,
        );
      }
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
