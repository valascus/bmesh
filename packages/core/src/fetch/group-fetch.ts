/**
 * Fetch policy of grouped views (phase v2-04 stream a2; master plan §8.5, INV-3, INV-4, INV-15).
 *
 * The fetch scheduler decides WHEN to plan; this module decides WHAT a grouped window needs and
 * applies the answers. Every group level is paged in blocks: the blocks behind the window (plus
 * fetch overscan) are requested, contiguous ones as one request, and nothing else.
 *
 * Requests are identified by their `Flight`, not by epoch: a reply only touches blocks while its
 * flight is live, so the late reply of an aborted request cannot settle the newer request for the
 * same block.
 */
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { gridError, type GridError } from "../adapter/errors";
import type { Query, Range } from "../adapter/query";
import type { FetchOutcome, FetchReason } from "../diagnostics/fetch-reason";
import { buildGroupScopeFilter, remainingGroupClauses } from "../grid/group-scope";
import type { FetchScheduler, GridContext, QueryController } from "../grid/internal/seams";
import type { GroupTreeWindowBlock } from "../group-tree/group-tree";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import { ROOT_PATH_KEY, pathKeyDepth, type PathKey } from "../group-tree/path-key";
import type { VisibleRange } from "../grid/viewport";
import type { BlockScope } from "./block-cache";
import { planBlockRuns, type BlockRun } from "./fetch-scheduler";
import type { FetchPriority } from "./request-scheduler";

export interface GroupFetchDeps<TRow> {
  readonly ctx: Pick<
    GridContext<TRow>,
    "adapter" | "capabilities" | "diagnostics" | "events" | "scheduler"
  >;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "toQuery" | "committed">;
  readonly groups: GroupTreeController<TRow>;
  readonly request: FetchScheduler<TRow>["request"];
  geometry(): { readonly maxBlocksPerRequest: number };
  readonly keepAliveBlocks: number;
  isDestroyed(): boolean;
  /** The window to load NOW: read when a reply lands, never remembered from the request. */
  window(): VisibleRange;
  onRootResponse(response: GetRowsResponse<TRow>): void;
  /** A reply was applied (`ok`) or failed: load what it revealed and publish. */
  onSettled(
    result: { readonly ok: true } | { readonly ok: false; readonly error: GridError },
  ): void;
  /** A block landed: moves a focus that sat on one of its placeholders to the real row. */
  onLanded(placeholderPrefix: string, firstOffset: number, count: number): void;
}

/** What a plan left outstanding for the rows on screen. */
export type GroupPlanOutcome = "visible-pending" | "settled";

export interface GroupFetch {
  /** Requests the missing blocks of the window and drops requests that left it. */
  plan(reason: FetchReason, retry: boolean): GroupPlanOutcome;
  /** The first error behind the visible rows. */
  windowError(): GridError | undefined;
  /** INV-15: only the group list itself failing, with nothing to show, is a grid error. */
  failedWithoutRows(): GridError | undefined;
  /** Leaf rows of the whole match, as last reported. */
  totalCount(): number | undefined;
  /** Aborts every request; their blocks become requestable again. */
  abort(): void;
  /** The data set changed (query, adapter, reset): forget cursors and totals. */
  reset(): void;
}

interface Flight {
  readonly controller: AbortController;
  readonly scope: PathKey;
  readonly first: number;
  readonly count: number;
  started: boolean;
}

const pathOf = (scope: BlockScope): PathKey =>
  scope === "root" ? ROOT_PATH_KEY : (scope as PathKey);
const scopeOf = (pathKey: PathKey): BlockScope => (pathKey === ROOT_PATH_KEY ? "root" : pathKey);
const blockId = (pathKey: PathKey, block: number): string => `${pathKey}\u0000${block}`;

export const createGroupFetch = <TRow>(deps: GroupFetchDeps<TRow>): GroupFetch => {
  const { ctx, query, groups } = deps;
  const { diagnostics } = ctx;
  const flights = new Set<Flight>();
  /** Cursor adapters: the cursor that starts a block, learnt from the block before it. */
  const cursors = new Map<string, string>();
  let total: number | undefined;

  const cacheKey = (scope: PathKey, blockIndex: number) => ({
    queryKey: query.rowKey(),
    scope: scopeOf(scope),
    blockIndex,
  });
  const isLeafScope = (scope: PathKey): boolean =>
    pathKeyDepth(scope) === groups.tree().getGroupBy().length;

  /** Blocks behind display rows; before the first answer, the blocks the window will need. */
  const blocksIn = (first: number, last: number): readonly GroupTreeWindowBlock[] => {
    const tree = groups.tree();
    if (groups.hasRoot() && tree.size() > 0) return tree.windowBlocks(first, last);
    // Unknown or empty group list: a refresh must be able to grow it from 0.
    const from = groups.hasRoot() ? 0 : Math.floor(Math.max(0, first) / tree.blockSize);
    const to = groups.hasRoot() ? 0 : Math.floor(Math.max(0, last) / tree.blockSize);
    const out: GroupTreeWindowBlock[] = [];
    for (let blockIndex = from; blockIndex <= to; blockIndex += 1) {
      const state = tree.cache.stateOf(cacheKey(ROOT_PATH_KEY, blockIndex));
      out.push({ scope: "root", blockIndex, state });
    }
    return out;
  };
  const visibleBlocks = (): readonly GroupTreeWindowBlock[] => {
    const w = deps.window();
    return blocksIn(w.firstVisibleIndex, w.lastVisibleIndex);
  };

  // ─── Applying a reply ──────────────────────────────────────────────────────────
  /** Children of a scope after a reply that covers `[start, start + items)`. */
  const countAfter = (
    scope: PathKey,
    start: number,
    items: number,
    terminal: boolean,
    reported: number | undefined,
  ): number => {
    if (reported !== undefined) return Math.max(0, reported);
    if (terminal) return start + items;
    const group = groups.group(scope);
    const fromParent = isLeafScope(scope) ? group?.rowCount : group?.childCount;
    if (typeof fromParent === "number") return Math.max(fromParent, start + items);
    // Unknown end: one more slot, so that scrolling to it asks for the next block.
    const counts = groups.tree().countsOf(scope);
    const known = isLeafScope(scope) ? counts?.rowCount : counts?.childCount;
    return Math.max(known ?? 0, start + items + 1);
  };

  const apply = (
    flight: Pick<Flight, "scope" | "first" | "count">,
    epoch: number,
    response: GetRowsResponse<TRow>,
  ): void => {
    const tree = groups.tree();
    const bs = tree.blockSize;
    const { scope, first } = flight;
    const items = response.kind === "flat" ? response.rows : response.groups;
    const limit = flight.count * bs;
    const start = first * bs;
    const cursorMode = ctx.capabilities().pagination === "cursor";
    const terminal = items.length < limit || (cursorMode && response.nextCursor === undefined);
    // An adapter that ignores `range` and answers with everything loses nothing (INV-4).
    const blocks =
      first === 0 ? Math.max(flight.count, Math.ceil(items.length / bs)) : flight.count;
    const reported = response.kind === "flat" ? response.totalCount : response.groupCount;
    const count = countAfter(scope, start, items.length, terminal, reported);
    for (let i = 0; i < blocks; i += 1) {
      const b = first + i;
      if (i >= flight.count && !tree.request(scope, b, epoch)) continue;
      const outcome =
        response.kind === "flat"
          ? groups.landRows(scope, b, epoch, response.rows.slice(i * bs, (i + 1) * bs), count)
          : groups.landGroups(scope, b, epoch, response.groups.slice(i * bs, (i + 1) * bs), count);
      if (outcome === "applied") deps.onLanded(`${scopeOf(scope)}#`, b * bs, bs);
    }
    // A shrink: blocks past the new end hold rows that no longer exist.
    for (const block of tree.cache.blocks(query.rowKey(), scopeOf(scope))) {
      if (block.key.blockIndex * bs >= count && block.state !== "loading") {
        tree.cache.remove(block.key);
      }
    }
    if (response.nextCursor !== undefined) {
      cursors.set(blockId(scope, first + flight.count), response.nextCursor);
    }
    if (scope === ROOT_PATH_KEY) {
      if (response.totalCount !== undefined) total = response.totalCount;
      deps.onRootResponse(response);
    }
    for (const block of tree.evict()) {
      diagnostics.noteEvicted(
        `${block.key.queryKey}|${block.key.scope}|${block.key.blockIndex * bs}`,
      );
    }
  };

  const fail = (flight: Flight, epoch: number, error: GridError): void => {
    const tree = groups.tree();
    for (let b = flight.first; b < flight.first + flight.count; b += 1) {
      tree.reject(flight.scope, b, epoch, error);
    }
    if (error.kind !== "aborted") deps.onSettled({ ok: false, error });
  };

  // ─── Requests ──────────────────────────────────────────────────────────────────
  const rangeOf = (scope: PathKey, run: Pick<BlockRun, "first" | "count">): Range => {
    const bs = groups.tree().blockSize;
    if (ctx.capabilities().pagination !== "cursor") {
      return { kind: "offset", offset: run.first * bs, limit: run.count * bs };
    }
    const cursor = cursors.get(blockId(scope, run.first));
    return {
      kind: "cursor",
      direction: "next",
      limit: run.count * bs,
      ...(cursor !== undefined ? { cursor } : {}),
    };
  };

  /** The `getRows` form of a child request: the path in the filter, the remaining levels. */
  const scopedQuery = (scope: PathKey, range: Range): Query<TRow> | GridError => {
    const group = groups.group(scope);
    if (group === undefined) return gridError("validation", "Unknown group scope.");
    const committed = query.committed();
    const filter = buildGroupScopeFilter(committed.filter, group.path);
    if (!filter.ok) return filter.error;
    const child: Query<TRow> = {
      ...query.toQuery(range),
      groupBy: remainingGroupClauses(committed.groupBy, group.level),
    };
    if (filter.value !== undefined) child.filter = filter.value;
    return child;
  };

  const issue = (scope: PathKey, run: BlockRun, reason: FetchReason): boolean => {
    const tree = groups.tree();
    const epoch = diagnostics.epoch();
    const viewKey = query.rowKey();
    let first = run.first;
    let count = 0;
    for (let b = run.first; b < run.first + run.count; b += 1) {
      // D-3 duplicate rule: never a second request for a loading or ready block.
      if (tree.request(scope, b, epoch)) count += 1;
      else if (count > 0) break;
      else first = b + 1;
    }
    if (count === 0) return false;
    const flight: Flight = {
      controller: new AbortController(),
      scope,
      first,
      count,
      started: false,
    };
    const range = rangeOf(scope, flight);
    const path = groups.group(scope)?.path ?? [];
    const native =
      scope !== ROOT_PATH_KEY &&
      range.kind === "offset" &&
      ctx.adapter().getGroupChildren !== undefined;
    const rowQuery =
      native || scope === ROOT_PATH_KEY ? query.toQuery(range) : scopedQuery(scope, range);
    if ("kind" in rowQuery) {
      fail(flight, epoch, rowQuery);
      return false;
    }
    flights.add(flight);
    const { request: tracked, result } = deps.request(
      {
        reason,
        queryKey: viewKey,
        scope: scopeOf(scope),
        block: first,
        priority: run.priority,
        dedupeKey: `${viewKey}|${scopeOf(scope)}|${first * tree.blockSize}`,
      },
      rowQuery,
      flight.controller.signal,
      {
        groupPath: native ? path : undefined,
        onStart: () => {
          flight.started = true;
        },
      },
    );
    const settle = (outcome: GetRowsResult<TRow>, rejected: boolean): void => {
      const live = flights.delete(flight);
      const end = (value: FetchOutcome): void => {
        // `request` already closed a rejected one.
        if (!rejected) diagnostics.endRequest(tracked, value);
      };
      if (deps.isDestroyed()) {
        end("cancelled");
        return;
      }
      const aborted = !outcome.ok && outcome.error.kind === "aborted";
      if (!live || epoch !== diagnostics.epoch() || viewKey !== query.rowKey()) {
        end(aborted ? "aborted" : "stale-dropped");
        if (live) release(flight, epoch);
        ctx.events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: viewKey, rangeKey: `${scopeOf(scope)}|${first}|${count}` },
        });
        return;
      }
      end(outcome.ok ? "ok" : aborted ? "aborted" : "error");
      if (!outcome.ok) {
        fail(flight, epoch, outcome.error);
        return;
      }
      const wantsRows = isLeafScope(scope);
      if ((outcome.value.kind === "flat") !== wantsRows) {
        fail(
          flight,
          epoch,
          gridError(
            "validation",
            wantsRows
              ? "Adapter returned a grouped response for the rows of a group."
              : "Adapter returned a flat response for a grouped query.",
          ),
        );
        return;
      }
      apply(flight, epoch, outcome.value);
      deps.onSettled({ ok: true });
    };
    void result.then(
      (value) => settle(value, false),
      (cause: unknown) =>
        settle(
          { ok: false, error: gridError("adapter", "The adapter request failed.", cause) },
          true,
        ),
    );
    return true;
  };

  /** Blocks of a dropped flight become requestable again (or stale, when they still hold rows). */
  const release = (flight: Flight, epoch: number): void => {
    const { cache } = groups.tree();
    for (let b = flight.first; b < flight.first + flight.count; b += 1) {
      const key = cacheKey(flight.scope, b);
      const block = cache.get(key);
      if (block?.state === "loading" && block.epoch === epoch) cache.abort(key);
    }
  };
  const drop = (flight: Flight): void => {
    flights.delete(flight);
    release(flight, diagnostics.epoch());
    flight.controller.abort();
  };

  /**
   * Drops requests that left the window. A request of a collapsed group is dropped only while it is
   * queued: one that reached the adapter lands in the cache, so a quick re-expand is free (E-46).
   */
  const dropFlights = (w: VisibleRange): void => {
    if (flights.size === 0) return;
    const margin = deps.keepAliveBlocks * groups.tree().blockSize;
    const keep = new Set(
      blocksIn(w.firstIndex - margin, w.lastIndex + margin).map((b) =>
        blockId(pathOf(b.scope), b.blockIndex),
      ),
    );
    for (const flight of flights) {
      let kept = false;
      for (let b = flight.first; b < flight.first + flight.count && !kept; b += 1) {
        kept = keep.has(blockId(flight.scope, b));
      }
      if (kept || (flight.started && groups.isHidden(flight.scope))) continue;
      drop(flight);
    }
  };

  /** Fills blocks from children the adapter sent inline with the group. True when any landed. */
  const seedInline = (wanted: readonly GroupTreeWindowBlock[]): boolean => {
    const tree = groups.tree();
    const bs = tree.blockSize;
    let seeded = false;
    for (const { scope, blockIndex, state } of wanted) {
      if (state !== "missing" && state !== "stale") continue;
      const pathKey = pathOf(scope);
      const inline = groups.inlineChildren(pathKey);
      if (inline === undefined) continue;
      const counts = tree.countsOf(pathKey);
      const length = inline.kind === "rows" ? inline.rows.length : inline.groups.length;
      const known = (inline.kind === "rows" ? counts?.rowCount : counts?.childCount) ?? length;
      const start = blockIndex * bs;
      // Only what the inline list really covers; the rest is requested (INV-4).
      if (length < known && start + bs > length) continue;
      const epoch = diagnostics.epoch();
      if (!tree.request(pathKey, blockIndex, epoch)) continue;
      if (inline.kind === "rows") {
        groups.landRows(pathKey, blockIndex, epoch, inline.rows.slice(start, start + bs), known);
      } else {
        const slice = inline.groups.slice(start, start + bs);
        groups.landGroups(pathKey, blockIndex, epoch, slice, known);
      }
      deps.onLanded(`${scope}#`, start, bs);
      seeded = true;
    }
    return seeded;
  };

  const reasonFor = (
    scope: PathKey,
    run: BlockRun,
    states: ReadonlyMap<number, GroupTreeWindowBlock["state"]>,
    reason: FetchReason,
  ): FetchReason => {
    if (reason.kind === "retry") return reason;
    let stale = true;
    for (let b = run.first; b < run.first + run.count; b += 1) {
      if (states.get(b) !== "stale") stale = false;
    }
    if (stale) {
      // The rows a refresh kept: the window first, the rest when it is scrolled to (E-25).
      return reason.kind === "window" ? { kind: "stale-revalidate", cause: "refresh" } : reason;
    }
    if (scope === ROOT_PATH_KEY) return reason;
    return run.first === 0
      ? { kind: "group-expand", pathKey: scope }
      : { kind: "group-window", pathKey: scope };
  };

  const plan: GroupFetch["plan"] = (reason, retry) => {
    const tree = groups.tree();
    let w = deps.window();
    dropFlights(w);
    let wanted = blocksIn(w.firstIndex, w.lastIndex);
    while (seedInline(wanted)) {
      w = deps.window();
      wanted = blocksIn(w.firstIndex, w.lastIndex);
    }
    const keys = wanted.map((b) => cacheKey(pathOf(b.scope), b.blockIndex));
    tree.cache.pin(keys);
    tree.cache.touch(keys);
    const visible = new Set(
      blocksIn(w.firstVisibleIndex, w.lastVisibleIndex).map((b) =>
        blockId(pathOf(b.scope), b.blockIndex),
      ),
    );

    const byScope = new Map<PathKey, Map<number, GroupTreeWindowBlock["state"]>>();
    for (const { scope, blockIndex, state } of wanted) {
      const pathKey = pathOf(scope);
      const states = byScope.get(pathKey) ?? new Map<number, GroupTreeWindowBlock["state"]>();
      states.set(blockIndex, state);
      byScope.set(pathKey, states);
    }
    const cursorMode = ctx.capabilities().pagination === "cursor";
    const { maxBlocksPerRequest } = deps.geometry();
    const planned: { scope: PathKey; run: BlockRun; reason: FetchReason }[] = [];
    for (const [scope, states] of byScope) {
      const isMissing = (b: number): boolean => {
        const state = tree.cache.stateOf(cacheKey(scope, b));
        return state === "missing" || state === "stale" || (state === "error" && retry);
      };
      const pinned = [...states.keys()].sort((a, b) => a - b);
      if (cursorMode) {
        // Cursors are sequential: walk back to the nearest block that can be started.
        let from = pinned.find(isMissing);
        while (from !== undefined && from > 0 && !cursors.has(blockId(scope, from))) from -= 1;
        for (let b = from ?? 0; from !== undefined && b < pinned[0]!; b += 1) pinned.push(b);
        pinned.sort((a, b) => a - b);
      }
      const runs = planBlockRuns({
        pinned,
        visible: pinned.filter((b) => visible.has(blockId(scope, b))),
        direction: "none",
        prefetchBlocks: 0,
        maxBlocksPerRequest,
        isMissing,
      });
      const startable = cursorMode
        ? runs
            .filter((run) => run.first === 0 || cursors.has(blockId(scope, run.first)))
            .sort((a, b) => a.first - b.first)
            .slice(0, 1)
        : runs;
      for (const run of startable) {
        const priority: FetchPriority =
          scope !== ROOT_PATH_KEY && run.priority === "visible" ? "group-expand" : run.priority;
        planned.push({
          scope,
          run: { ...run, priority },
          reason: reasonFor(scope, run, states, reason),
        });
      }
    }
    for (const p of planned) issue(p.scope, p.run, p.reason);
    for (const b of visibleBlocks()) {
      const block = tree.cache.get(cacheKey(pathOf(b.scope), b.blockIndex));
      // Rows kept by a revalidation are on screen already.
      if (block?.state === "loading" && block.rows.length === 0) return "visible-pending";
    }
    return "settled";
  };

  return {
    plan,
    windowError() {
      const tree = groups.tree();
      for (const b of visibleBlocks()) {
        if (b.state !== "error") continue;
        const error = tree.cache.get(cacheKey(pathOf(b.scope), b.blockIndex))?.error;
        if (error !== undefined) return error;
      }
      return undefined;
    },
    failedWithoutRows() {
      const tree = groups.tree();
      const blocks = visibleBlocks();
      let error: GridError | undefined;
      for (const b of blocks) {
        const block = tree.cache.get(cacheKey(pathOf(b.scope), b.blockIndex));
        if (b.scope !== "root" || block?.state !== "error" || block.rows.length > 0) {
          return undefined;
        }
        error ??= block.error;
      }
      return error;
    },
    totalCount: () => total,
    abort() {
      for (const flight of flights) drop(flight);
    },
    reset() {
      cursors.clear();
      total = undefined;
    },
  };
};
