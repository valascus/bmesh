/**
 * Fetch-determinism test harness (phase v2-01 P1.0). Test-only: not exported from the package.
 *
 * - `createCountingAdapter` wraps any adapter and records every `getRows` and `getGroupChildren`
 *   call with its reason (INV-1).
 * - `createFetchHarness` mounts a grid on that adapter with a manual frame/timer scheduler.
 * - `expectRequests` asserts "N row / M group requests with reasons [...]".
 */
import { expect } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { createGrid } from "../grid/create-grid";
import { scopedSelection } from "../selection/selection-store";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { createManualScheduler, type ManualScheduler } from "../testing/manual-scheduler";

/** `group`: a group-children request (`group-expand` / `group-window`); `row`: anything else. */
export type RecordedRequestKind = "row" | "group";

export interface RecordedRequest<TRow> {
  readonly seq: number;
  readonly kind: RecordedRequestKind;
  readonly query: Query<TRow>;
  readonly reason: FetchReason | undefined;
  readonly signal: AbortSignal | undefined;
}

export interface CountingAdapter<TRow> extends Adapter<TRow> {
  readonly inner: Adapter<TRow>;
  /** Every row and group request since creation or the last `resetCalls()`, in issue order. */
  readonly calls: readonly RecordedRequest<TRow>[];
  callsOf(kind: RecordedRequestKind): readonly RecordedRequest<TRow>[];
  resetCalls(): void;
}

export const requestKindOf = (reason: FetchReason | undefined): RecordedRequestKind =>
  reason?.kind === "group-expand" || reason?.kind === "group-window" ? "group" : "row";

/** A short, stable label for a reason: `kind` plus its discriminating detail. */
export const describeReason = (reason: FetchReason | undefined): string => {
  if (reason === undefined) return "none";
  switch (reason.kind) {
    case "window":
      return `window:${reason.direction}`;
    case "query-changed":
      return `query-changed:${[...reason.facets].sort().join(",")}`;
    case "invalidate":
      return `invalidate:${reason.source}`;
    case "refresh":
      return `refresh:${reason.mode}`;
    default:
      return reason.kind;
  }
};

export const createCountingAdapter = <TRow>(inner: Adapter<TRow>): CountingAdapter<TRow> => {
  let calls: RecordedRequest<TRow>[] = [];
  let seq = 0;
  const counting: CountingAdapter<TRow> = {
    inner,
    get capabilities() {
      return inner.capabilities;
    },
    get columns() {
      return inner.columns;
    },
    get calls() {
      return calls;
    },
    callsOf(kind) {
      return calls.filter((c) => c.kind === kind);
    },
    resetCalls() {
      calls = [];
    },
    getRows(query, ctx): Promise<GetRowsResult<TRow>> {
      seq += 1;
      calls.push({
        seq,
        kind: requestKindOf(ctx?.reason),
        query,
        reason: ctx?.reason,
        signal: ctx?.signal,
      });
      return inner.getRows(query, ctx);
    },
  };
  if (inner.getGroupChildren) {
    const getGroupChildren = inner.getGroupChildren.bind(inner);
    (counting as { getGroupChildren?: Adapter<TRow>["getGroupChildren"] }).getGroupChildren = (
      req,
    ) => {
      seq += 1;
      const { query, reason, signal } = req;
      calls.push({ seq, kind: requestKindOf(reason), query, reason, signal });
      return getGroupChildren(req);
    };
  }
  if (inner.sourceId !== undefined) Object.assign(counting, { sourceId: inner.sourceId });
  if (inner.subscribe) {
    const subscribe = inner.subscribe.bind(inner);
    (counting as { subscribe?: Adapter<TRow>["subscribe"] }).subscribe = subscribe;
  }
  if (inner.exportRows) {
    const exportRows = inner.exportRows.bind(inner);
    (counting as { exportRows?: Adapter<TRow>["exportRows"] }).exportRows = exportRows;
  }
  return counting;
};

/** Resolves after pending microtasks (adapter promises and their `.then` chains) have run. */
export const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

export interface FetchHarness<TRow> {
  readonly grid: GridApi<TRow>;
  readonly adapter: CountingAdapter<TRow>;
  readonly scheduler: ManualScheduler;
  /** Runs frames and microtasks until no frame is pending (bounded by `maxRounds`). */
  settle(maxRounds?: number): Promise<void>;
  /** Advances timers by `ms` (debounces), then settles. */
  advance(ms: number): Promise<void>;
  destroy(): void;
}

export const createFetchHarness = <TRow>(
  options: Omit<CreateGridOptions<TRow>, "scheduler" | "adapter"> & { adapter: Adapter<TRow> },
): FetchHarness<TRow> => {
  const scheduler = createManualScheduler();
  const adapter = createCountingAdapter(options.adapter);
  const grid = createGrid<TRow>({ selection: scopedSelection(), ...options, adapter, scheduler });
  const settle = async (maxRounds = 20): Promise<void> => {
    for (let round = 0; round < maxRounds; round += 1) {
      scheduler.tick();
      await flushMicrotasks();
      if (scheduler.pendingFrameCount() === 0) return;
    }
  };
  return {
    grid,
    adapter,
    scheduler,
    settle,
    async advance(ms) {
      scheduler.advance(ms);
      await settle();
    },
    destroy: () => grid.destroy(),
  };
};

export interface ExpectedRequests {
  /** Exact number of row (non-group) requests. */
  rows?: number;
  /** Exact number of group-children requests. */
  groups?: number;
  /** Exact `describeReason` labels of every request, in issue order. */
  reasons?: readonly string[];
  /** Exact `reason.kind` of every request, in issue order. */
  reasonKinds?: readonly FetchReason["kind"][];
}

/** Asserts the recorded requests, then (by default) clears them for the next step. */
export const expectRequests = <TRow>(
  adapter: CountingAdapter<TRow>,
  expected: ExpectedRequests,
  opts: { reset?: boolean } = {},
): void => {
  const calls = adapter.calls;
  const summary = calls.map((c) => `${c.kind} ${describeReason(c.reason)}`);
  if (expected.rows !== undefined) {
    expect(adapter.callsOf("row").length, `row requests: ${summary.join("; ")}`).toBe(
      expected.rows,
    );
  }
  if (expected.groups !== undefined) {
    expect(adapter.callsOf("group").length, `group requests: ${summary.join("; ")}`).toBe(
      expected.groups,
    );
  }
  if (expected.reasons !== undefined) {
    expect(calls.map((c) => describeReason(c.reason))).toEqual(expected.reasons);
  }
  if (expected.reasonKinds !== undefined) {
    expect(calls.map((c) => c.reason?.kind)).toEqual(expected.reasonKinds);
  }
  if (opts.reset !== false) adapter.resetCalls();
};
