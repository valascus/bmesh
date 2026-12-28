import { useLayoutEffect, useState } from "react";
import {
  createGrid,
  defaultSelectionPolicy,
  scopedSelection,
  type CreateGridOptions,
  type GridApi,
} from "@bmesh/core";
import { attachDensityLook } from "../rendering/look";
import { sameContent, shallowEqual } from "../store/shallow-equal";
import type { GridEditing } from "../types/grid-editing";
import type { ReactColumnOverlay } from "../types/react-column-overlay";
import {
  CONTROLLED_OPTIONS,
  LATEST_REF_OPTIONS,
  READ_ONCE_OPTIONS,
  gridClockOf,
  gridOptionsOf,
  hasViewportHost,
  initGridOptions,
  structuralKey,
  type GridOptionValues,
} from "./grid-options";
import { internalOf } from "../internal-api";

/**
 * Options of {@link useGridApi} (master plan §7.6). Option classes:
 *
 * - **Lifecycle key**: `gridKey`. The only option whose change destroys and recreates the grid.
 * - **Read once per `gridKey`**: `initialState`, the construction scalars (`rowHeight`,
 *   `detailRows`, `prefetchRows`, ...) and the parts that a grid is made with (`selection`,
 *   `childRows`, `editing`, ...). A later change is ignored with a dev warning. A new option gets its class in
 *   `option-classes.test.tsx`.
 * - **Latest-ref**: `columns` (applied in place through `setColumnOverlays`; identity never
 *   rebuilds or fetches; with a new `adapter` in the same render they are one step) and `getRowId`
 *   (a changed function after start is ignored with a dev warning).
 * - **Controlled by value**: `adapter` (by identity: a change is an in-place `setAdapter`, one
 *   fetch) and `enabled` (maps to `start()`/`stop()`).
 * - **Followed, without a read**: `locale`, `messages`, `columnGroups`, `pinnedTop`, `pinnedBottom` and the
 *   row formats, compared by content with what the prop said last. `api.setLocale` and `api.setMessages` keep
 *   their say until the prop changes.
 *
 * The §7.6 additions live in the internal options channel (`grid-options.ts`) until core grows
 * the matching setters:
 * - read once per `gridKey`: `viewState`, `requestScheduler`, `blockCache`, `deferUntilSized`;
 * - latest-ref: `announcer`, `getTestId`, `portalContainer`, `clock`, and the function members of
 *   `interaction`;
 * - controlled by value (compared structurally; an equal value does nothing, a changed one is
 *   applied in place): `density`, `look`, `live`, `totals`, `selectionPolicy`, and the scalar
 *   members of `interaction`. While supplied, the setter returns `validation`/`controlled-option`.
 *   Of `live` (`deferredLive()`) only `mode` can change later, of `totals` (`totals()`) what it sums.
 */
export type UseGridApiOptions<TRow> = Omit<
  CreateGridOptions<TRow>,
  "columns" | "enabled" | "scheduler" | "clock"
> & {
  /** Applied in place by column id; identity changes never rebuild or fetch. */
  columns?: readonly ReactColumnOverlay<TRow>[];
  /** `false`: constructed but not started. Flipping it starts/stops without recreating. */
  enabled?: boolean;
  /** The only lifecycle key. Default: one grid per mount. */
  gridKey?: string;
  /**
   * What `useCellEditing` of `@bmesh/editing/react` returns: the grid connects its adapter, also a later
   * one, and `<CellEditing session={editing} />` in it edits its cells. Read once per `gridKey`; one for
   * each grid.
   */
  editing?: GridEditing<TRow> | undefined;
} & GridOptionValues<TRow>;

/** What a grid shows: its adapter, and the columns that go with it. */
interface GridSource<TRow> {
  readonly adapter: UseGridApiOptions<TRow>["adapter"];
  readonly columns: readonly ReactColumnOverlay<TRow>[] | undefined;
}

/** The words, column groups, pinned rows and row formats: what follows its prop without a read. */
const SHOWN_OPTIONS = [
  "locale",
  "messages",
  "columnGroups",
  "pinnedTop",
  "pinnedBottom",
  "rowClassName",
  "rowClassRules",
  "rowStyle",
] as const;

/**
 * Options that are read once per gridKey and compared by content for the warning in development: a
 * model made inline is a new object on each render, and only its being there can be told.
 */
const READ_ONCE_BY_CONTENT = [
  "rowHeight",
  "detailRows",
  "detailRowEstimatedHeight",
  "prefetchRows",
  "overscanRows",
  "maxRowsPerRequest",
  "maxLoadedRows",
  "filterDebounceMs",
  "scrollOnQueryChange",
  "initialRange",
  "initialViewport",
  "patchQueue",
  "selection",
  "childRows",
  "keepOnTop",
  "querySurface",
  "openRow",
  "exporter",
  "copier",
] as const satisfies readonly (keyof UseGridApiOptions<unknown>)[];

/**
 * Immutable per-api record held in React state. Never mutated: the React Compiler rejects
 * mutation of state values (R-NFR-05). Mutable bookkeeping lives in {@link bookkeepingOf}.
 */
interface GridHolder<TRow> {
  readonly gridKey: string | undefined;
  readonly api: GridApi<TRow>;
  readonly editing: GridEditing<TRow> | undefined;
  readonly getRowId: UseGridApiOptions<TRow>["getRowId"];
  /** The adapter and the overlays handed to the grid at construction. */
  readonly initial: GridSource<TRow>;
  /** The options at construction. */
  readonly first: UseGridApiOptions<TRow>;
  /** What the read-once options were at construction. Development only: for the warnings. */
  readonly readOnce: ReadonlyMap<string, unknown> | undefined;
}

/** Mutable per-api bookkeeping, touched only from effects (never during render). */
interface Bookkeeping {
  /** The adapter and the overlays last handed to the grid, also when it refused the overlays. */
  source: GridSource<never>;
  /** It did refuse them: it has other ones, or none. */
  isRefused: boolean;
  /** The options whose words, pinned rows and row formats the grid last took over. */
  props: UseGridApiOptions<never>;
  /** How often columns with nothing but new functions were taken over, in this task. */
  told?: number;
  /** The same over tasks, and when it was last; in development only. */
  churn?: { count: number; at: number };
  /** Bumped by every effect mount and cleanup; a deferred destroy runs only if unchanged. */
  epoch: number;
  /** The `selectionPolicy` option was applied: taking it away restores the default. */
  hasPolicy: boolean;
  readonly warned: Set<string>;
  /** The `portalContainer` of the last commit; in development only. */
  container?: HTMLElement | null | undefined;
}

// Keyed by api, so a new api (gridKey change, re-creation after a hide) starts fresh and a
// dropped api is collected with its bookkeeping.
const bookkeeping = new WeakMap<GridApi<never>, Bookkeeping>();

const bookkeepingOf = <TRow>(holder: GridHolder<TRow>): Bookkeeping => {
  const key = holder.api as unknown as GridApi<never>;
  let entry = bookkeeping.get(key);
  if (entry === undefined) {
    entry = {
      source: holder.initial as unknown as GridSource<never>,
      isRefused: false,
      props: holder.first as unknown as UseGridApiOptions<never>,
      epoch: 0,
      hasPolicy: false,
      warned: new Set(),
    };
    bookkeeping.set(key, entry);
  }
  return entry;
};

// The development checks below are written out in place: bundlers drop the code of a production build
// only when they can fold the condition itself, not a call. Those of the options ask for
// `process.env.NODE_ENV` inside `try` and not for `process` first: a dev server puts the value in place
// and defines no `process`. Only they call this.
const warnOnce = <TRow>(holder: GridHolder<TRow>, code: string, message: string): void => {
  const { warned } = bookkeepingOf(holder);
  if (warned.has(code)) return;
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

const CHANNEL_OPTIONS = [
  ...CONTROLLED_OPTIONS,
  ...LATEST_REF_OPTIONS,
  ...READ_ONCE_OPTIONS,
] as const;

/** Splits the §7.6 channel options off the createGrid options. */
const splitOptions = <TRow>(options: UseGridApiOptions<TRow>) => {
  const gridOptions = { ...options };
  const channel: Record<string, unknown> = {};
  for (const name of CHANNEL_OPTIONS) {
    channel[name] = options[name];
    // The core reads these two as well, when the grid is made.
    if (name !== "requestScheduler" && name !== "blockCache") delete gridOptions[name];
  }
  return { gridOptions, channel: channel as GridOptionValues<TRow> };
};

const viewStateKey = <TRow>({ viewState }: UseGridApiOptions<TRow>): string =>
  structuralKey(viewState && [viewState.initial]);

const createHolder = <TRow>(options: UseGridApiOptions<TRow>): GridHolder<TRow> => {
  const { gridOptions, channel } = splitOptions(options);
  const { adapter, editing } = options;
  // Side-effect free (INV-2): the grid is started by the layout effect, never during render.
  const make = (own: typeof adapter): GridApi<TRow> =>
    createGrid<TRow>({
      ...gridOptions,
      adapter: own,
      clock: { now: () => gridClockOf(api).now() },
      // Also for `selection: undefined`: a grid of this hook always selects.
      selection: gridOptions.selection ?? scopedSelection(options.selectionPolicy),
      enabled: false,
    });
  const api = editing ? editing.connectGrid(adapter, make) : make(adapter);
  initGridOptions(api, channel);
  attachDensityLook(api); // controlled density/look -> core's density host (P2 stream d)
  let readOnce: GridHolder<TRow>["readOnce"];
  try {
    if (process.env.NODE_ENV !== "production") readOnce = readOnceValues(options);
  } catch {
    // Neither a bundler nor Node: no warnings.
  }
  return {
    gridKey: options.gridKey,
    api,
    editing,
    getRowId: options.getRowId,
    initial: { adapter, columns: options.columns },
    first: options,
    readOnce,
  };
};

/** Read-once options compare structurally; a scheduler instance compares by identity. */
const schedulerIds = /* @__PURE__ */ new WeakMap<object, number>();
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

const readOnceValues = <TRow>(options: UseGridApiOptions<TRow>): ReadonlyMap<string, unknown> =>
  new Map<string, unknown>([
    ["initialState", stableKey(options.initialState)],
    // By content: an inline `viewState({ initial })` is new on each render.
    ["viewState", viewStateKey(options)],
    ["editing", options.editing],
    // Of these two, what can change later is left out: the mode, and what is summed.
    ["live", structuralKey(options.live && { ...options.live, mode: undefined })],
    ["totals", !!options.totals],
    ...READ_ONCE_BY_CONTENT.map((name) => [name, structuralKey(options[name])] as const),
    ...READ_ONCE_OPTIONS.map((name) => [name, readOnceKey(options[name])] as const),
  ]);

/**
 * Takes over the words, pinned rows and row formats of a new render where the props say something
 * else than they did. Nothing is read, and an equal value changes and publishes nothing.
 *
 * What differs in functions or instances only is replaced without a publication. A page that renders
 * with each publication makes its inline functions again: with a publication for those, it would go round
 * for ever.
 */
const syncShown = <TRow>(holder: GridHolder<TRow>, options: UseGridApiOptions<TRow>): void => {
  const { api } = holder;
  const entry = bookkeepingOf(holder);
  const last = entry.props as unknown as UseGridApiOptions<TRow>;
  const isSame = (name: (typeof SHOWN_OPTIONS)[number], isLoose?: boolean): boolean =>
    // Column ids stand one level deeper: in a group, in the list, in the option.
    sameContent(last[name], options[name], name === "columnGroups" ? 4 : 3, isLoose);
  if (SHOWN_OPTIONS.every((name) => isSame(name))) return;
  entry.props = options as unknown as UseGridApiOptions<never>;
  if (!isSame("locale")) api.setLocale(options.locale ?? "en-US");
  if (!isSame("messages")) api.setMessages(options.messages ?? {});
  internalOf(api)._setShown(
    options,
    SHOWN_OPTIONS.every((name) => isSame(name, true)),
  );
};

/**
 * Columns are read by the parts from the published layout, so new functions of theirs need a publication.
 * A page that renders with each one and writes them inline would go round: in one task they are taken over
 * a few times, then they wait for the next render. A page that hears of the grid later starts a task of
 * its own each time, and nothing tells it from one that renders for a reason of its own: development names it.
 */
const isCircle = <TRow>(holder: GridHolder<TRow>): boolean => {
  const entry = bookkeepingOf(holder);
  if (!entry.told) queueMicrotask(() => (entry.told = 0));
  entry.told = (entry.told ?? 0) + 1;
  if (entry.told > 3) return true;
  try {
    if (process.env.NODE_ENV !== "production") noteNewColumns(holder, entry);
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }
  return false;
};

/** Says once that the columns are new again and again: 30 times, with less than half a second between. */
const noteNewColumns = <TRow>(holder: GridHolder<TRow>, entry: Bookkeeping): void => {
  const at = Date.now();
  const count = entry.churn && at - entry.churn.at < 500 ? entry.churn.count + 1 : 1;
  entry.churn = { count, at };
  if (count < 30) return;
  warnOnce(
    holder,
    "columns-churn",
    "columns are new on each render, and the page renders again for each: a circle, if it renders with the grid. Keep the columns outside of the component or in useState.",
  );
};

/**
 * Applies the controlled §7.6 options and stores the latest-ref ones. An equal value changes and
 * publishes nothing, so inline objects recreated on every render cost next to nothing (T-FD-13).
 */
const syncChannelOptions = <TRow>(
  holder: GridHolder<TRow>,
  options: UseGridApiOptions<TRow>,
): void => {
  const { api } = holder;
  const entry = bookkeepingOf(holder);
  const channel = gridOptionsOf(api);
  const { selectionPolicy } = options;
  // Sets a value that the next query change reads: nothing is published, so nothing is compared.
  // Without the option (or no longer with it) `api.setSelectionPolicy` and a `selection` model decide.
  if (selectionPolicy || entry.hasPolicy) {
    api.setSelectionPolicy({ ...defaultSelectionPolicy, ...selectionPolicy });
    entry.hasPolicy = selectionPolicy !== undefined;
  }
  for (const name of CONTROLLED_OPTIONS) channel.applyControlled(name, options[name] as never);
  const latest: Record<string, unknown> = {};
  for (const name of LATEST_REF_OPTIONS) latest[name] = options[name];
  channel.setLatest(latest as never);
  if (options.live) api.setLiveMode(options.live.mode, true);
  if (options.totals) {
    const result = api.setTotals(options.totals.spec, true);
    try {
      if (process.env.NODE_ENV !== "production" && !result.ok) {
        warnOnce(holder, "totals", result.error.message);
      }
    } catch {
      // Neither a bundler nor Node: nothing to say.
    }
  }
};

/**
 * Hands the grid a new adapter, with the columns of the same render in one step: they need not fit the
 * adapter of before, nor the old ones the new. Columns alone are applied in place, unless they equal
 * (shallowly) what the grid already has.
 */
const syncSource = <TRow>(holder: GridHolder<TRow>, source: GridSource<TRow>): void => {
  const { api } = holder;
  const { adapter, columns } = source;
  const entry = bookkeepingOf(holder);
  const last = entry.source as unknown as typeof source;
  const isOther = !overlaysEqual(last.columns, columns);
  const isSwap = adapter !== last.adapter;
  if (!isSwap && !isOther) return;
  if (!isSwap && sameContent(last.columns, columns, 8, true) && isCircle(holder)) return;
  // Equal columns stay as they are: the app may have set its own since.
  const next = isOther || entry.isRefused ? (columns ?? []) : undefined;
  const result = isSwap ? api.setAdapter(adapter, next) : api.setColumnOverlays(next!);
  // The rows of the old adapter never stay because of columns: then the new one comes with those that the
  // grid has, with none, or with its first one shown when it hides them all. What the app restricts
  // (`scope`, `params`) is refused each time.
  const isIn =
    isSwap &&
    (result.ok ||
      [undefined, [], adapter.columns.slice(0, 1).map(({ id }) => ({ id, hidden: false }))].some(
        (own) => api.setAdapter(adapter, own).ok,
      ));
  entry.source = source as unknown as GridSource<never>;
  entry.isRefused = !result.ok;
  try {
    if (process.env.NODE_ENV !== "production" && !result.ok) {
      console.error(
        isIn
          ? `[bmesh] The columns do not fit the new adapter and were left out: ${result.error.message}`
          : `[bmesh] ${isSwap ? "setAdapter" : "setColumnOverlays"} refused, the grid stays as it was: ${result.error.message}`,
      );
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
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
  const { api, editing } = holder;
  entry.epoch += 1;
  const unbind = editing?.bindGrid(api);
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
    unbind?.();
    stopWaiting?.();
    api.stop();
    entry.epoch += 1;
    const epoch = entry.epoch;
    queueMicrotask(() => {
      if (entry.epoch === epoch) api.destroy();
    });
  };
};

/** By the own members of each overlay, also of one that is an instance of a class: hence the spread. */
const overlaysEqual = <TRow>(
  a: readonly ReactColumnOverlay<TRow>[] | undefined,
  b: readonly ReactColumnOverlay<TRow>[] | undefined,
): boolean =>
  a === b ||
  (!!a &&
    !!b &&
    a.length === b.length &&
    a.every((overlay, index) => shallowEqual({ ...overlay }, { ...b[index]! })));

/** In development: what a change of an option that is read once, or of `getRowId`, gets to hear. */
const warnOfIgnored = <TRow>(holder: GridHolder<TRow>, options: UseGridApiOptions<TRow>): void => {
  try {
    if (process.env.NODE_ENV !== "production") {
      const { api } = holder;
      if (options.getRowId !== holder.getRowId && api.status !== "created") {
        warnOnce(
          holder,
          "getRowId-changed",
          "getRowId changed after start and is ignored. Pass a stable (module-level or memoised) function.",
        );
      }
      const book = bookkeepingOf(holder);
      if (book.container === null && options.portalContainer) {
        warnOnce(
          holder,
          "portal-container-late",
          "portalContainer was null at first, so the page renders twice before its first rows. Make the element before the first render: const [container] = useState(() => document.createElement('div')).",
        );
      }
      book.container = options.portalContainer;
      for (const [name, value] of readOnceValues(options)) {
        if (!Object.is(value, holder.readOnce?.get(name))) {
          warnOnce(
            holder,
            `option-ignored:${name}`,
            `${name} is read once per gridKey; the change is ignored. ${
              name === "viewState"
                ? "Apply a view that loads later with applyViewState."
                : "Change gridKey to rebuild."
            }`,
          );
        }
      }
    }
  } catch {
    // Neither a bundler nor Node: no warnings.
  }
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

  // Controlled: adapter identity → in-place swap, with the columns of the same render; columns alone
  // are applied in place, and their identity never rebuilds or fetches. A no-op on mount.
  const { adapter, columns } = options;
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    syncSource(holder, { adapter, columns });
  }, [api, holder, adapter, columns]);

  // Controlled-by-value and latest-ref §7.6 options: every commit, structurally compared.
  useLayoutEffect(() => {
    if (api.status === "destroyed") return;
    syncChannelOptions(holder, options);
    syncShown(holder, options);
    warnOfIgnored(holder, options);
  });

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

  return api;
};
