import {
  err,
  gridError,
  ok,
  type Adapter,
  type AdapterResult,
  type FetchReason,
  type GetRowsResponse,
  type GetRowsResult,
  type GridError,
  type GroupChildrenRequest,
  type Query,
} from "@bmesh/core";
import { resolveCapabilities } from "./capabilities";
import { addMembers, type CallbackAdapterConfig } from "./create-callback-adapter";

/**
 * Data-version pinning (design note: docs/guides/data-version-pinning.md). Every request of one
 * read is sent at the version of the read's first response, so rows read while scrolling or
 * expanding groups all come from one version of the data; a refused version puts the adapter in
 * `stale` until `reset()` (+ the grid's refresh) starts a fresh read.
 */

export type VersionedGetRows<TRow, TVersion> = (
  query: Query<TRow>,
  ctx: { signal?: AbortSignal; reason?: FetchReason; version: TVersion | undefined },
) => Promise<AdapterResult<{ response: GetRowsResponse<TRow>; version: TVersion }>>;

/**
 * The optional members of `Adapter` are passed on as with `createCallbackAdapter`. Only `getRows` and
 * `getGroupChildren` are pinned; another member that reads the source takes `getPinState().version`.
 * While the read is `stale`, the selection methods and `getChildren` are refused as `getRows` is;
 * `exportRows` is not, because an export is a new read of the data of now.
 */
export interface VersionPinnedAdapterConfig<TRow, TVersion> extends Omit<
  CallbackAdapterConfig<TRow>,
  "getRows" | "getGroupChildren"
> {
  /** Read at `version` (`undefined` = current) and report the version the page was read at. */
  getRows: VersionedGetRows<TRow, TVersion>;
  /** `getRows` for the children of one group: see `Adapter.getGroupChildren`. */
  getGroupChildren?(
    request: GroupChildrenRequest<TRow>,
    ctx: Parameters<VersionedGetRows<TRow, TVersion>>[1],
  ): ReturnType<VersionedGetRows<TRow, TVersion>>;
  /** True when the source refused the pinned version. Default: {@link isStaleVersionError}. */
  isStale?: (error: GridError) => boolean;
  /** Version equality. Default: `Object.is`. */
  sameVersion?: (a: TVersion, b: TVersion) => boolean;
}

export interface StaleVersionCause<TVersion = unknown> {
  kind: "stale-version";
  pinned: TVersion;
  /** The version the source answered with, when it answered instead of refusing. */
  actual?: TVersion;
}

export const isStaleVersionError = (error: GridError): boolean =>
  typeof error.cause === "object" &&
  error.cause !== null &&
  (error.cause as { kind?: unknown }).kind === "stale-version";

export interface VersionPinState<TVersion> {
  /** The version every request of the current read is pinned to; undefined before the first page. */
  readonly version: TVersion | undefined;
  /** The source refused the pinned version: the data moved on; reload to read the current version. */
  readonly stale: boolean;
}

/** The minimal grid surface the pin follows (a `GridApi` satisfies it). */
export interface PinnableGrid {
  subscribe(listener: () => void): () => void;
  getSnapshot(): { queryState: unknown };
}

export interface VersionPinnedAdapter<TRow, TVersion> extends Adapter<TRow> {
  getPinState(): VersionPinState<TVersion>;
  /** Fires when the pin or `stale` changes. */
  subscribePin(listener: () => void): () => void;
  /** Clear the pin and `stale`: the next request reads the current version. */
  reset(): void;
  /**
   * Follow a grid's canonical view-query key: a new question (filter, sort, group, aggregations)
   * clears the pin. Group-children requests of the same question keep it. Returns unbind.
   */
  bindGrid(grid: PinnableGrid): () => void;
}

const viewKeyOf = (grid: PinnableGrid): string | undefined =>
  (grid.getSnapshot().queryState as { viewQueryKey?: string }).viewQueryKey;

export const createVersionPinnedAdapter = <TRow, TVersion>(
  config: VersionPinnedAdapterConfig<TRow, TVersion>,
): VersionPinnedAdapter<TRow, TVersion> => {
  const isStale = config.isStale ?? isStaleVersionError;
  const sameVersion = config.sameVersion ?? Object.is;
  let state: VersionPinState<TVersion> = { version: undefined, stale: false };
  /** The read's first request while it is in flight: later requests wait for its version. */
  let pinning: Promise<void> | undefined;
  /** Bumped by reset(): a response from before the reset never pins the new read. */
  let epoch = 0;
  const listeners = new Set<() => void>();

  const setState = (next: VersionPinState<TVersion>): void => {
    if (Object.is(next.version, state.version) && next.stale === state.stale) return;
    state = next;
    for (const listener of Array.from(listeners)) listener();
  };

  const staleError = (pinned: TVersion, actual?: TVersion, cause?: GridError): GridError => {
    const staleCause: StaleVersionCause<TVersion> = {
      kind: "stale-version",
      pinned,
      ...(actual !== undefined ? { actual } : {}),
    };
    return gridError(
      "adapter",
      cause?.message ??
        "The data changed since this view was read. Reload to see the current data.",
      staleCause,
    );
  };

  type Context = { signal?: AbortSignal; reason?: FetchReason };
  type Read = (
    ctx: Context & { version: TVersion | undefined },
  ) => ReturnType<VersionedGetRows<TRow, TVersion>>;

  const readAt = async (
    read: Read,
    ctx: Context,
    requestEpoch: number,
  ): Promise<GetRowsResult<TRow>> => {
    const pinned = state.version;
    const result = await read({ ...ctx, version: pinned });
    if (requestEpoch !== epoch) {
      // The pin was reset while this read was in flight: pass the result through untouched.
      return result.ok ? ok(result.value.response) : result;
    }
    if (!result.ok) {
      if (pinned !== undefined && isStale(result.error)) {
        setState({ version: pinned, stale: true });
        return err(staleError(pinned, undefined, result.error));
      }
      return result;
    }
    const { response, version } = result.value;
    if (pinned === undefined) {
      setState({ version, stale: false });
    } else if (!sameVersion(pinned, version)) {
      // Never mix versions in one read, even if the source answered instead of refusing.
      setState({ version: pinned, stale: true });
      return err(staleError(pinned, version));
    }
    return ok(response);
  };

  const pinnedRead = async (read: Read, ctx: Context): Promise<GetRowsResult<TRow>> => {
    if (ctx.signal?.aborted) return err(gridError("aborted", "The query was aborted."));
    const requestEpoch = epoch;
    if (state.stale && state.version !== undefined) {
      // No request at a refused version: the read is over until reset().
      return err(staleError(state.version));
    }
    if (state.version === undefined) {
      if (pinning) {
        await pinning;
        if (requestEpoch !== epoch) return pinnedRead(read, ctx);
        if (state.version !== undefined || state.stale) return pinnedRead(read, ctx);
      }
      let release: () => void = () => {};
      pinning = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        return await readAt(read, ctx, requestEpoch);
      } finally {
        release();
        pinning = undefined;
      }
    }
    return readAt(read, ctx, requestEpoch);
  };

  const reset = (): void => {
    epoch += 1;
    pinning = undefined;
    setState({ version: undefined, stale: false });
  };

  const adapter: VersionPinnedAdapter<TRow, TVersion> = {
    capabilities: resolveCapabilities(config.capabilities),
    columns: config.columns,
    getRows: (query, ctx = {}) => pinnedRead((pin) => config.getRows(query, pin), ctx),
    getPinState: () => state,
    subscribePin(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset,
    bindGrid(grid) {
      let key = viewKeyOf(grid);
      return grid.subscribe(() => {
        const next = viewKeyOf(grid);
        if (next === undefined || next === key) return;
        const hadKey = key !== undefined;
        key = next;
        if (hadKey) reset();
      });
    },
  };
  addMembers<TRow>(adapter, config, "getGroupChildren");
  // What the source has of the refused version would not fit the rows on screen.
  const unlessStale =
    <TArgs extends unknown[], TValue>(read: (...args: TArgs) => Promise<AdapterResult<TValue>>) =>
    async (...args: TArgs): Promise<AdapterResult<TValue>> =>
      state.stale && state.version !== undefined ? err(staleError(state.version)) : read(...args);
  const { getRowIds, countSelection, summariseSelection, matches, getChildren } = adapter;
  if (getRowIds) adapter.getRowIds = unlessStale(getRowIds);
  if (countSelection) adapter.countSelection = unlessStale(countSelection);
  if (summariseSelection) adapter.summariseSelection = unlessStale(summariseSelection);
  if (matches) adapter.matches = unlessStale(matches);
  if (getChildren) adapter.getChildren = unlessStale(getChildren);
  const { getGroupChildren } = config;
  if (getGroupChildren) {
    adapter.getGroupChildren = (request) => {
      const { signal, reason } = request;
      return pinnedRead((pin) => getGroupChildren.call(config, request, pin), {
        ...(signal && { signal }),
        ...(reason && { reason }),
      });
    };
  }
  return adapter;
};
