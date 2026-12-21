import {
  err,
  gridError,
  ok,
  type Adapter,
  type AdapterCapabilities,
  type AdapterResult,
  type ColumnDef,
  type ExportRequest,
  type GetRowsResponse,
  type GetRowsResult,
  type GridError,
  type PatchObserver,
  type Query,
} from "@bmesh/core";

/**
 * Data-version pinning (design note: docs/guides/data-version-pinning.md). Every request of one
 * read is sent at the version of the read's first response, so rows read while scrolling or
 * expanding groups all come from one version of the data; a refused version puts the adapter in
 * `stale` until `reset()` (+ the grid's refetch) starts a fresh read.
 */

export type VersionedGetRows<TRow, TVersion> = (
  query: Query<TRow>,
  ctx: { signal?: AbortSignal; version: TVersion | undefined },
) => Promise<AdapterResult<{ response: GetRowsResponse<TRow>; version: TVersion }>>;

export interface VersionPinnedAdapterConfig<TRow, TVersion> {
  columns: readonly ColumnDef<TRow>[];
  capabilities: AdapterCapabilities;
  /** Read at `version` (`undefined` = current) and report the version the page was read at. */
  getRows: VersionedGetRows<TRow, TVersion>;
  /** True when the source refused the pinned version. Default: {@link isStaleVersionError}. */
  isStale?: (error: GridError) => boolean;
  /** Version equality. Default: `Object.is`. */
  sameVersion?: (a: TVersion, b: TVersion) => boolean;
  subscribe?: (observer: PatchObserver<TRow>) => () => void;
  exportRows?: Adapter<TRow>["exportRows"];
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

  const readAt = async (
    query: Query<TRow>,
    signal: AbortSignal | undefined,
    requestEpoch: number,
  ): Promise<GetRowsResult<TRow>> => {
    const pinned = state.version;
    const result = await config.getRows(query, {
      ...(signal !== undefined ? { signal } : {}),
      version: pinned,
    });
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

  const getRows = async (
    query: Query<TRow>,
    ctx: { signal?: AbortSignal } = {},
  ): Promise<GetRowsResult<TRow>> => {
    if (ctx.signal?.aborted) return err(gridError("aborted", "The query was aborted."));
    const requestEpoch = epoch;
    if (state.stale && state.version !== undefined) {
      // No request at a refused version: the read is over until reset().
      return err(staleError(state.version));
    }
    if (state.version === undefined) {
      if (pinning) {
        await pinning;
        if (requestEpoch !== epoch) return getRows(query, ctx);
        if (state.version !== undefined || state.stale) return getRows(query, ctx);
      }
      let release: () => void = () => {};
      pinning = new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        return await readAt(query, ctx.signal, requestEpoch);
      } finally {
        release();
        pinning = undefined;
      }
    }
    return readAt(query, ctx.signal, requestEpoch);
  };

  const reset = (): void => {
    epoch += 1;
    pinning = undefined;
    setState({ version: undefined, stale: false });
  };

  const adapter: VersionPinnedAdapter<TRow, TVersion> = {
    capabilities: config.capabilities,
    columns: config.columns,
    getRows,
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
  if (config.subscribe) adapter.subscribe = config.subscribe;
  if (config.exportRows) {
    const exportRows = config.exportRows;
    adapter.exportRows = (request: ExportRequest<TRow>, ctx?: { signal?: AbortSignal }) =>
      exportRows(request, ctx);
  }
  return adapter;
};
