/**
 * Block requests in flight, for flat and grouped views alike (phases v2-03 and v2-04).
 *
 * A `Flight` is the token of its response: a reply applies only while its flight is live, so the
 * late reply of an aborted request never touches the newer request for the same blocks. The rules
 * both kinds of view follow live here once: which blocks a request takes (D-3), what a dropped
 * request gives back, and that the revalidations of one plan land together (D-P3-11).
 */
import type { GetRowsResponse } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import { gridError, type AdapterResult, type GridError } from "../adapter/errors";
import type { TrackedRequest } from "../diagnostics/diagnostics";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { FetchScheduler, GridContext, RequestOptions } from "../grid/internal/seams";
import type { GroupUpdatePatch } from "../group-tree/group-tree";
import type { LivePatch } from "../live/patch";
import type { Block, BlockKey, BlockScope, BlockState } from "./block-cache";
import type { FetchPriority } from "./request-scheduler";

/** One planned request: `count` contiguous blocks from `first`, at `priority`. */
export interface BlockRun {
  readonly first: number;
  readonly count: number;
  readonly priority: FetchPriority;
}

/** The block indices of a run. */
export const blocksOf = (run: { readonly first: number; readonly count: number }): number[] =>
  Array.from({ length: run.count }, (_, i) => run.first + i);

/**
 * The contiguous blocks of `run` that `request` accepts, from the first accepted one. D-3
 * duplicate rule: a loading or ready block is refused, so it never gets a second request.
 */
export const acceptRun = (
  run: BlockRun,
  request: (block: number) => boolean,
): { readonly first: number; readonly count: number } | undefined => {
  const accepted: number[] = [];
  for (const b of blocksOf(run)) {
    if (request(b)) accepted.push(b);
    else if (accepted.length > 0) break;
  }
  return accepted.length === 0 ? undefined : { first: accepted[0]!, count: accepted.length };
};

/** The plan of a refresh or an invalidate: another one waits for its answers (D-P3-12). */
export const isRestart = (reason: FetchReason): boolean =>
  ["refresh", "invalidate", "apply-pending"].includes(reason.kind);

/** Missing or stale; a failed block only by an explicit retry (D-P3-4). */
export const isRequestable = (state: BlockState, retry: boolean): boolean =>
  state === "missing" || state === "stale" || (state === "error" && retry);

/** Why a run of blocks that a refresh left stale is read again, when only a scroll asks (E-25). */
export const staleReason = (
  run: BlockRun,
  stateOf: (block: number) => BlockState,
  reason: FetchReason,
): FetchReason | undefined =>
  !blocksOf(run).every((b) => stateOf(b) === "stale")
    ? undefined
    : reason.kind === "window"
      ? { kind: "stale-revalidate", cause: "refresh" }
      : reason;

/** An issued request, as `settleRequest` needs it once its answer is here. */
export interface IssuedRequest {
  /** Absent when the request already ended for the diagnostics (an aborted flight). */
  readonly tracked: TrackedRequest | undefined;
  readonly epoch: number;
  readonly viewKey: string;
  readonly rangeKey: string;
  /** False when the flight was dropped: a late reply never applies. */
  readonly live: boolean;
}

/** Where the state of a request lives. */
export interface FlightCache {
  request(key: BlockKey, epoch: number): boolean;
  get(key: BlockKey): Pick<Block<unknown>, "state" | "epoch" | "rows"> | undefined;
  abort(key: BlockKey): boolean;
}

/** The cache of a request that is not a block (the children of a row). */
export const singleRequest = (abort: () => boolean): FlightCache => {
  let epoch = 0;
  return {
    request: (_key, at) => ((epoch = at), true),
    get: () => ({ state: "loading", epoch, rows: [] }),
    abort,
  };
};

/** The values that live patches gave to a row: some fields of it, or the whole row. */
export interface LateRow {
  readonly isWhole: boolean;
  readonly values: object;
}
/** `patch` on top of what came for its row before: however many come, it stays one row. */
export const addLate = <TRow>(
  earlier: LateRow | undefined,
  patch: Extract<LivePatch<TRow>, { kind: "cell-update" | "row-update" }>,
): LateRow =>
  patch.kind === "row-update"
    ? { isWhole: true, values: patch.row as object }
    : {
        isWhole: earlier?.isWhole === true,
        values: { ...earlier?.values, [patch.field]: patch.value },
      };

/** A row of the answer of `flight`, with the values that came while it was on its way. */
export const withPatches =
  <TRow>({ patched }: Pick<Flight, "patched">, getRowId: (row: TRow) => string) =>
  (row: TRow): TRow => {
    const late = patched.get(getRowId(row));
    if (!late) return row;
    return (late.isWhole ? late.values : { ...row, ...late.values }) as TRow;
  };

export interface Flight {
  /**
   * Issue number, of when it reached the adapter: an answer never takes back what a later request or
   * patch has told, and it has what came while the request still waited in the queue.
   */
  issued: number;
  /** Values that live patches gave to rows its answer may bring as they were before. */
  readonly patched: Map<string, LateRow>;
  /** The same for group rows: each `group-update` that came since. */
  readonly regrouped: Map<BlockScope, GroupUpdatePatch<unknown>>;
  readonly controller: AbortController;
  readonly cache: FlightCache;
  readonly viewKey: string;
  readonly scope: BlockScope;
  readonly first: number;
  readonly count: number;
  /** The epoch its blocks were requested at; the current one may have moved on (stop, refresh). */
  readonly epoch: number;
  /** Sent by a refresh or an invalidate: the next one waits for it instead of aborting it. */
  readonly restart: boolean;
  /** After its answer landed, alone or with its group. */
  readonly landed: (flight: Flight) => void;
  /** The request left the queue and reached the adapter. */
  started?: boolean;
  tracked?: TrackedRequest;
  /** Revalidations of one plan land together, so shifted rows never show twice. */
  landing?: Set<Flight> | undefined;
  /** The answer, held until the rest of `landing` has answered. */
  apply?: () => void;
  /** Its blocks fail, by themselves or because another page of `landing` did. */
  readonly fail: (error: GridError) => void;
  /** Live patches moved these blocks after a restart: land, then fetch them again. */
  dirty?: { from: number; to: number };
}

export interface FlightPlan<TRow> extends Pick<Flight, "cache" | "scope" | "landed"> {
  readonly run: BlockRun;
  readonly reason: FetchReason;
  /** The plan it belongs to, when the request itself has a reason of its own (a group). */
  readonly planReason?: FetchReason;
  /** The requests of the same plan that replace rows on screen. */
  readonly landing?: Set<Flight> | undefined;
  readonly wants: GetRowsResponse<TRow>["kind"];
  query(flight: Flight): Query<TRow>;
  /** What tells a request that is not made of blocks from others: its offset or its range key. */
  readonly at?: number | string;
  readonly options?: RequestOptions<TRow>;
  /** What is wrong with an answer of the right kind; it fails like one of the wrong kind. */
  problem?(response: GetRowsResponse<TRow>): string | undefined;
  apply(flight: Flight, response: GetRowsResponse<TRow>): void;
  fail(flight: Pick<Flight, "scope" | "first" | "count" | "epoch">, error: GridError): void;
}

/**
 * Requests that may start at the same block between two causes (a scroll, an expansion, a query
 * change, a refresh, a retry, a live patch). An answer may lead to more requests, but those start
 * at other blocks; so this bounds what a grid at rest can ask, whatever its adapter answers.
 */
export const MAX_ASKS = 4;

export interface FlightsDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "diagnostics" | "deferred">;
  readonly query: { rowKey(): string };
  readonly request: FetchScheduler<TRow>["request"];
  blockSize(): number;
  /** Ends an answered request; true when the answer still applies. */
  settleRequest(issued: IssuedRequest, result: AdapterResult<unknown>): boolean;
  /** The block is no longer up to date: fetching it again is not a duplicate (D-3). */
  noteRefetchable(viewKey: string, scope: BlockScope, block: number): void;
  /** A request ended without landing anything: a refresh may have been waiting for it. */
  idle(): void;
}

export const createFlights = <TRow>(deps: FlightsDeps<TRow>, maxAsks = MAX_ASKS) => {
  const { diagnostics } = deps.ctx;
  const all = new Set<Flight>();
  /** Requests per first block since the last cause; a new epoch is one. */
  const asked = new Map<string, number>();
  let askedIn: number | undefined;
  let issued = 0;
  const keyOf = ({ viewKey, scope }: Flight, blockIndex: number): BlockKey => ({
    queryKey: viewKey,
    scope,
    blockIndex,
  });

  /** Lands a group's held answers, in block order, once every member has answered or is gone. */
  const land = (group: Set<Flight> | undefined): boolean => {
    if (!group || group.size === 0) return false;
    for (const flight of group) if (!flight.apply) return false;
    // A list of groups before the groups in it: their counts come with it.
    const depth = ({ scope }: Flight): number => (scope === "root" ? 0 : scope.length);
    const ready = [...group].sort((a, b) => depth(a) - depth(b) || a.first - b.first);
    group.clear();
    for (const flight of ready) {
      all.delete(flight);
      flight.apply!();
    }
    ready[0]!.landed(ready[0]!);
    return true;
  };
  /** Takes a flight out of the grid; returns the group it leaves behind. */
  const remove = (flight: Flight): Set<Flight> | undefined => {
    all.delete(flight);
    const group = flight.landing;
    flight.landing = undefined;
    group?.delete(flight);
    return group;
  };
  /** Blocks still loading for this flight are requestable again (stale when they hold rows). */
  const unload = (flight: Flight): void => {
    for (const b of blocksOf(flight)) {
      const key = keyOf(flight, b);
      const block = flight.cache.get(key);
      if (block?.state === "loading" && block.epoch === flight.epoch) flight.cache.abort(key);
    }
  };

  /**
   * Aborts flights whose blocks are no longer wanted. The request `ends` here for the diagnostics
   * (its late reply is ignored), so asking again is not a duplicate.
   */
  const drop = (flights: readonly Flight[], ends = true): void => {
    const groups = flights.map(remove);
    for (const flight of flights) {
      if (flight.apply) deps.noteRefetchable(flight.viewKey, flight.scope, flight.first);
      else if (ends && flight.tracked) diagnostics.endRequest(flight.tracked, "aborted");
      if (ends || flight.apply) delete flight.tracked;
      flight.controller.abort();
      unload(flight);
    }
    groups.forEach(land);
  };

  return {
    all: all as ReadonlySet<Flight>,
    /** The next issue number, for a live patch: requests issued before it are older. */
    stamp: (): number => (issued += 1),
    /** The user, the app or the data moved: its blocks may be asked for again (`MAX_ASKS`). */
    renew: (): void => asked.clear(),
    /** A refresh or invalidate of `viewKey` is still being answered. */
    restarting(viewKey: string): boolean {
      for (const f of all) if (f.restart && f.viewKey === viewKey) return true;
      return false;
    },
    issue(plan: FlightPlan<TRow>): void {
      const { cache, scope, run, reason, landed } = plan;
      const viewKey = deps.query.rowKey();
      const epoch = diagnostics.epoch();
      const accepted = acceptRun(run, (blockIndex) =>
        cache.request({ queryKey: viewKey, scope, blockIndex }, epoch),
      );
      if (!accepted) return;
      if (askedIn !== epoch) asked.clear();
      askedIn = epoch;
      const id = `${scope}|${accepted.first}`;
      const times = asked.get(id) ?? 0;
      asked.set(id, times + 1);
      if (times >= maxAsks) {
        const message = "The adapter's answers contradict each other.";
        plan.fail({ scope, ...accepted, epoch }, gridError("validation", message));
        return;
      }
      const flight: Flight = {
        issued: (issued += 1),
        patched: new Map(),
        regrouped: new Map(),
        controller: new AbortController(),
        cache,
        viewKey,
        scope,
        ...accepted,
        epoch,
        restart: isRestart(plan.planReason ?? reason),
        landed,
        fail: (error) => plan.fail(flight, error),
      };
      all.add(flight);
      const replaces = blocksOf(flight).filter((b) => cache.get(keyOf(flight, b))!.rows.length > 0);
      for (const b of replaces) deps.noteRefetchable(viewKey, scope, b);
      // Only a request that replaces rows on screen waits for the others: a blank block never does.
      if (plan.landing && (replaces.length === flight.count || deps.ctx.deferred?.whole())) {
        flight.landing = plan.landing;
        plan.landing.add(flight);
      }
      const { at } = plan;
      const { request, result } = deps.request(
        {
          reason,
          queryKey: viewKey,
          scope,
          block: at === undefined ? flight.first : typeof at === "number" ? at : null,
          priority: run.priority,
          dedupeKey: `${viewKey}|${scope}|${at ?? flight.first * deps.blockSize()}`,
        },
        plan.query(flight),
        flight.controller.signal,
        {
          onStart() {
            flight.started = true;
            flight.issued = issued += 1;
          },
          ...plan.options,
        },
      );
      flight.tracked = request;
      void result.then((answer) => {
        const live = all.has(flight);
        const rangeKey = `${scope}|${flight.first}|${flight.count}`;
        const { tracked } = flight;
        if (!deps.settleRequest({ tracked, epoch, viewKey, rangeKey, live }, answer)) {
          // Stale while live (the epoch or the query moved): its blocks are given back.
          if (live) remove(flight);
          if (live) unload(flight);
          return;
        }
        const problem =
          answer.ok &&
          (answer.value.kind === plan.wants
            ? plan.problem?.(answer.value)
            : `Adapter returned a ${answer.value.kind} response for a ${plan.wants} query.`);
        if (answer.ok && !problem) {
          flight.apply = () => plan.apply(flight, answer.value);
          land((flight.landing ??= new Set([flight])));
          return;
        }
        const group = remove(flight);
        const error = answer.ok ? gridError("validation", problem as string) : answer.error;
        // The pages of a refresh show one state of the server: all of them, or none. They fail together:
        // rows stay, and a blank place shows a retry.
        const rest = deps.ctx.deferred?.whole() ? [...(group ?? [])] : [];
        for (const f of [flight, ...rest]) {
          if (error.kind === "aborted") unload(f);
          else f.fail(error);
        }
        drop(rest);
        if (!land(group)) deps.idle();
      });
    },
    drop,
    /** Aborts everything (reset, stop, adapter swap). Nothing held may land meanwhile. */
    abortAll: () => drop([...all], false),
  };
};

export type Flights<TRow> = ReturnType<typeof createFlights<TRow>>;
