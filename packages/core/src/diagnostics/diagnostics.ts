// Diagnostics channel (master plan §7.4, D-3, R-NFR-13).
//
// `subscribe` is always on and costs nothing when nobody listens: events are only allocated when a
// listener exists. Dev warnings are compiled out of production builds: once a bundler replaces
// `process.env.NODE_ENV` with "production", nothing creates the `DevWarnings` and it is dropped.

import {
  FETCH_REASON_KINDS,
  type DevWarning,
  type DiagnosticsApi,
  type DiagnosticsCounters,
  type FetchDiagnostic,
  type FetchOutcome,
  type FetchPriority,
  type FetchReason,
  type FetchReasonKind,
  type LifecycleDiagnostic,
  type PathKey,
} from "./fetch-reason";

declare const process: { readonly env: Record<string, string | undefined> };

/** One adapter request. The grid builds it; `reason` is required (INV-1). */
export interface TrackedRequest {
  readonly reason: FetchReason;
  readonly queryKey: string;
  readonly scope: PathKey | "root" | `children:${string}`;
  readonly block: number | null;
  readonly priority: FetchPriority;
  /** Identity of `(queryKey, scope, block)` for duplicate detection. */
  readonly dedupeKey: string;
  /** The caller knows the block is resident, not stale and not errored. */
  readonly resident?: boolean;
  /** Set by `beginRequest`. */
  requestId: number;
  /** Set by `beginRequest` (0 when nobody listens). */
  startedAt: number;
}

export type TrackedRequestInit = Omit<TrackedRequest, "requestId" | "startedAt">;

export const trackedRequest = (init: TrackedRequestInit): TrackedRequest => ({
  ...init,
  requestId: 0,
  startedAt: 0,
});

export type DiagnosticListener = (e: FetchDiagnostic | LifecycleDiagnostic) => void;
export type WarningListener = (w: DevWarning) => void;

export interface DiagnosticsController {
  readonly api: DiagnosticsApi;
  readonly gridId: string;
  /** Emits `queued` and `start`, updates counters, runs the duplicate detector. */
  beginRequest(request: TrackedRequest): void;
  /** Emits `end` with the outcome and duration. */
  endRequest(request: TrackedRequest, outcome: FetchOutcome): void;
  /** A refresh / invalidate / query reset: requests in flight before it are a previous epoch. */
  bumpEpoch(): void;
  /**
   * The current fetch epoch (INV-3, D-P1-1). Bumped only by `bumpEpoch` (invalidate, refresh,
   * query change, stop/destroy, adapter swap), never by a plan: a response whose epoch differs
   * from the current one is stale.
   */
  epoch(): number;
  emitLifecycle(event: LifecycleDiagnostic): void;
  /** Dev only; a no-op in production. */
  warn(warning: DevWarning): void;
  /** Adapter swap hook for the lifecycle layer: emits `adapter-swapped` and the churn warning. */
  noteAdapterSwap(now?: number, from?: string, to?: string): void;
  /** A resident block left the cache (LRU/window eviction): a later re-fetch is not a duplicate. */
  noteEvicted(dedupeKey: string): void;
  /** A live value for which a grouped view reads nothing. */
  noteSkippedRead(): void;
  /** Drops every listener; later subscriptions are no-ops (INV-13). Called by grid destroy(). */
  dispose(): void;
}

const isAux = (reason: FetchReason): boolean => reason.kind === "aux";

const zeroByReason = (): Record<FetchReasonKind, number> => {
  const out = {} as Record<FetchReasonKind, number>;
  for (const kind of FETCH_REASON_KINDS) out[kind] = 0;
  return out;
};

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

// ─── Pure detectors (unit-testable in isolation) ──────────────────────────────

/** Warns when more than one adapter swap happens within `windowMs` ("adapter created during render?"). */
export const createAdapterChurnDetector = (windowMs = 1000) => {
  const swaps: number[] = [];
  return (at: number): DevWarning | undefined => {
    swaps.push(at);
    while (swaps.length > 0 && at - swaps[0]! >= windowMs) swaps.shift();
    if (swaps.length <= 1) return undefined;
    return { kind: "adapter-churn", swapsPerSecond: (swaps.length * 1000) / windowMs };
  };
};

/** Warns when a `query-changed` fetch has the same canonical key as the previous row fetch. */
export const createNoOpQueryChangeDetector = () => {
  let lastQueryKey: string | undefined;
  let lastReason: FetchReason | undefined;
  return (reason: FetchReason, queryKey: string): DevWarning | undefined => {
    const previous = lastQueryKey;
    const sameFetch = reason === lastReason; // several blocks of one query-changed fetch share it
    lastQueryKey = queryKey;
    lastReason = reason;
    if (reason.kind !== "query-changed" || previous === undefined || sameFetch) return undefined;
    return previous === queryKey ? { kind: "no-op-query-change", queryKey } : undefined;
  };
};

/** Warning listeners and the detectors that feed them. Created outside production builds only. */
const createDevWarnings = () => {
  const listeners = new Set<WarningListener>();
  const noOpQueryChange = createNoOpQueryChangeDetector();
  const adapterChurn = createAdapterChurnDetector();
  const missing = new Set<string>();
  const warn = (warning: DevWarning | undefined): void => {
    if (!warning) return;
    if (warning.kind === "option-missing") {
      // Once per grid and option, and on the console: a call that does nothing must not go unseen.
      if (missing.has(warning.option)) return;
      missing.add(warning.option);
      console.warn(`[bmesh] ${warning.message}`);
    }
    if (warning.kind === "adapter-churn" && !missing.has(warning.kind)) {
      // Once per grid: each swap reads again and drops the selection.
      missing.add(warning.kind);
      console.warn(
        "[bmesh] adapter-churn: the grid got several adapters within a second. Each one is read again. Make the adapter once, outside of the component or with useState, not during render.",
      );
    }
    for (const listener of listeners) listener(warning);
  };
  return {
    listeners,
    warn,
    rowRequest(r: TrackedRequest): void {
      if (r.scope === "root") warn(noOpQueryChange(r.reason, r.queryKey));
    },
    adapterSwap: (at: number): void => warn(adapterChurn(at)),
  };
};

// Duplicate-tracker states (values of `blocks`): a positive requestId = in flight;
// RESIDENT = completed ok; EVICTED = aborted / errored / dropped / evicted.
const RESIDENT = -1;
const EVICTED = -2;
const MAX_TRACKED_BLOCKS = 10_000;

let gridSeq = 0;

export const createDiagnostics = (opts: { gridId?: string } = {}): DiagnosticsController => {
  const gridId = opts.gridId ?? `grid-${++gridSeq}`;
  const listeners = new Set<DiagnosticListener>();
  // Undefined in production, and a bundler knows it: what is written as `if (dev)` goes too. A dev
  // server may put the value of `process.env.NODE_ENV` in place and define no `process`, so `process` is
  // not asked for first; without either, reading it throws.
  let dev: ReturnType<typeof createDevWarnings> | undefined;
  try {
    if (process.env.NODE_ENV !== "production") dev = createDevWarnings();
  } catch {
    // Neither a bundler nor Node: no warnings.
  }
  const byReason = zeroByReason();
  let rowAndGroupRequests = 0;
  let auxRequests = 0;
  let refetchAfterEviction = 0;
  let staleDropped = 0;
  let aborted = 0;
  let groupReadsSkipped = 0;
  let nextRequestId = 1;
  let epochStart = 1;
  let epoch = 0;
  const blocks = new Map<string, number>();

  const emit = (e: FetchDiagnostic | LifecycleDiagnostic): void => {
    for (const listener of listeners) listener(e);
  };

  const fetchEvent = (
    { dedupeKey: _key, resident: _resident, startedAt: _at, ...request }: TrackedRequest,
    phase: FetchDiagnostic["phase"],
    ended?: { readonly outcome: FetchOutcome; readonly durationMs: number },
  ): FetchDiagnostic => ({ ...request, gridId, phase, ...ended });

  let disposed = false;
  const api: DiagnosticsApi = {
    subscribe(listener) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeWarnings(listener) {
      if (!dev || disposed) return () => {};
      const { listeners: warningListeners } = dev;
      warningListeners.add(listener);
      return () => {
        warningListeners.delete(listener);
      };
    },
    getCounters() {
      return {
        byReason: { ...byReason },
        rowAndGroupRequests,
        auxRequests,
        refetchAfterEviction,
        staleDropped,
        aborted,
        groupReadsSkipped,
      } satisfies DiagnosticsCounters;
    },
  };

  return {
    api,
    gridId,
    beginRequest(r) {
      r.requestId = nextRequestId++;
      byReason[r.reason.kind] += 1;
      if (isAux(r.reason)) {
        auxRequests += 1;
      } else {
        rowAndGroupRequests += 1;
        const state = blocks.get(r.dedupeKey);
        // Duplicate: in flight at the current epoch, or resident (completed ok, not evicted,
        // not invalidated by an epoch bump). EVICTED / older-epoch entries are legitimate re-fetches.
        if (
          r.resident === true ||
          state === RESIDENT ||
          (state !== undefined && state >= epochStart)
        ) {
          if (dev) dev.warn({ kind: "duplicate-fetch", queryKey: r.queryKey, block: r.block });
        } else if (state !== undefined) {
          refetchAfterEviction += 1;
        }
        if (blocks.size >= MAX_TRACKED_BLOCKS) blocks.clear();
        blocks.set(r.dedupeKey, r.requestId);
        if (dev) dev.rowRequest(r);
      }
      if (listeners.size === 0) return;
      r.startedAt = now();
      emit(fetchEvent(r, "queued"));
      emit(fetchEvent(r, "start"));
    },
    endRequest(r, outcome) {
      if (outcome === "stale-dropped") staleDropped += 1;
      else if (outcome === "aborted") aborted += 1;
      if (!isAux(r.reason) && blocks.get(r.dedupeKey) === r.requestId) {
        blocks.set(r.dedupeKey, outcome === "ok" ? RESIDENT : EVICTED);
      }
      if (listeners.size === 0) return;
      const durationMs = r.startedAt && now() - r.startedAt;
      emit(fetchEvent(r, "end", { outcome, durationMs }));
    },
    noteEvicted(dedupeKey) {
      if (blocks.get(dedupeKey) === RESIDENT) blocks.set(dedupeKey, EVICTED);
    },
    noteSkippedRead: () => void (groupReadsSkipped += 1),
    dispose() {
      disposed = true;
      listeners.clear();
      if (dev) dev.listeners.clear();
    },
    epoch: () => epoch,
    bumpEpoch() {
      epoch += 1;
      epochStart = nextRequestId;
      for (const [key, state] of blocks) if (state === RESIDENT) blocks.set(key, EVICTED);
    },
    emitLifecycle(event) {
      if (listeners.size === 0) return;
      emit(event);
    },
    warn(warning) {
      if (dev) dev.warn(warning);
    },
    noteAdapterSwap(at = now(), from, to) {
      if (listeners.size > 0) emit({ kind: "adapter-swapped", gridId, from, to });
      if (dev) dev.adapterSwap(at);
    },
  };
};
