/**
 * Fetch policy of grouped views (phase P4 stream a2; master plan §8.5, INV-3, INV-4, INV-15).
 *
 * The fetch scheduler decides WHEN to plan; this module decides WHAT a grouped window needs and
 * applies the answers. Every group level is paged in blocks: the blocks behind the window (plus
 * fetch overscan) are requested, contiguous ones as one request, and nothing else.
 *
 * Sending, dropping and landing a request follow the rules of `flights.ts`, shared with flat views.
 */
import { ascending } from "../grid/internal/equality";
import type { GetRowsResponse } from "../adapter/adapter";
import { invalid, ok, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { scopedGroupQuery } from "../grid/group-scope";
import type { GridContext, QueryController } from "../grid/internal/seams";
import type { GroupTreeWindowBlock } from "../group-tree/group-tree";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { GroupRow } from "../grouping/group-rows";
import { ROOT_PATH_KEY, pathKeyDepth, pathOf, scopeOf, type PathKey } from "../group-tree/path-key";
import type { VisibleRange } from "../grid/viewport";
import type { BlockScope, BlockState } from "./block-cache";
import { firstStartable, leadingTo, pageRange, walkCursors } from "./cursor-walk";
import {
  createExtent,
  knownEnd,
  notePage,
  reopenExtent,
  type Extent,
  type PageFacts,
} from "./extent";
import { allFailed, firstError, planBlockRuns } from "./fetch-scheduler";
import {
  blocksOf,
  isRequestable,
  staleReason,
  withPatches,
  type BlockRun,
  type Flight,
  type Flights,
} from "./flights";
import type { FetchPriority } from "./request-scheduler";
import { countOf, isCutShort } from "./short-page";

export interface GroupFetchDeps<TRow> {
  readonly ctx: Pick<
    GridContext<TRow>,
    | "adapter"
    | "capabilities"
    | "schema"
    | "diagnostics"
    | "events"
    | "scheduler"
    | "getRowId"
    | "deferred"
  >;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "toQuery" | "committed">;
  readonly groups: GroupTreeController<TRow>;
  exactCount(response: GetRowsResponse<TRow>, expected?: number): number | undefined;
  readonly flights: Flights<TRow>;
  /** Runs a refresh that waited for requests which are gone now; true when it did. */
  runQueuedRestart(): boolean;
  noteRefetchable(viewKey: string, scope: BlockScope, block: number): void;
  geometry(): { readonly maxBlocksPerRequest: number };
  readonly keepAliveBlocks: number;
  /** The window to load NOW: read when a reply lands, never remembered from the request. */
  window(): VisibleRange;
  onRootResponse(response: GetRowsResponse<TRow>): void;
  /** Rows are about to be replaced: the ones on screen and `rowIds` are compared afterwards. */
  beforeLanding(rowIds: readonly string[]): void;
  /** The adapter has said since that rows came or went: this reply may not count them (INV-7). */
  isOld(flight: Flight): boolean;
  /** Replies were applied: load what they revealed and publish. */
  landed(flight: Flight): void;
  /** A reply failed. */
  failed(): void;
}

/** What a plan left outstanding for the rows on screen. */
export type GroupPlanOutcome = "visible-pending" | "settled";

export interface GroupFetch {
  /** Requests the missing blocks of the window and drops requests that left it. */
  plan(reason: FetchReason, retry: boolean): GroupPlanOutcome;
  /** Fills the window with children that came inline, without asking for anything. */
  seedInline(): void;
  /** The first error behind the visible rows. */
  windowError(): GridError | undefined;
  /** INV-15: only the group list itself failing, with nothing to show, is a grid error. */
  failedWithoutRows(): GridError | undefined;
  /** Leaf rows of the whole match, as last reported. */
  totalCount(): number | undefined;
  /** The user moved on: groups that were empty may be looked at again. */
  renew(): void;
  /** A refresh: old cursors would page through moved rows, and every end may have moved. */
  outdate(): void;
  /** The data set changed (query, adapter, reset): forget cursors and totals. */
  reset(): void;
}

/**
 * How often groups that were empty are looked at between two causes (a scroll, an expansion, a refresh):
 * a server may keep a thousand of them on its list, and only their blocks tell which has rows again.
 */
const MAX_LOOKS = 4;

const blockId = (scope: BlockScope, block: number): string => `${scopeOf(scope)}\u0000${block}`;

export const createGroupFetch = <TRow>(deps: GroupFetchDeps<TRow>): GroupFetch => {
  const { ctx, query, groups } = deps;
  const { diagnostics } = ctx;
  const { flights } = deps;
  /** Cursor adapters: the cursor that starts a block, learnt from the block before it. */
  const cursors = new Map<string, string>();
  /** How many children each scope has, as its answers told since the last refresh. */
  const extents = new Map<PathKey, Extent>();
  let total: number | undefined;
  /** Requests for groups that were empty, since the last cause (`MAX_LOOKS`). */
  let looks = 0;

  const isCursor = (): boolean => ctx.capabilities().pagination === "cursor";
  const cacheKey = (scope: BlockScope, blockIndex: number) => ({
    queryKey: query.rowKey(),
    scope: scopeOf(scope),
    blockIndex,
  });
  const stateOf = (scope: BlockScope, block: number): BlockState =>
    groups.tree().cache.stateOf(cacheKey(scope, block));
  /** A block whose cursor is known. */
  const startsIn =
    (scope: BlockScope) =>
    (block: number): boolean =>
      block === 0 || cursors.has(blockId(scope, block));
  const { isLeafScope } = groups;

  /** Blocks behind display rows; before the first answer, the blocks the window will need. */
  const blocksIn = (first: number, last: number): readonly GroupTreeWindowBlock[] => {
    const tree = groups.tree();
    if (groups.hasRoot() && tree.size() > 0) return tree.windowBlocks(first, last);
    // Unknown or empty group list: a refresh must be able to grow it from 0.
    const at = (row: number): number =>
      groups.hasRoot() ? 0 : Math.floor(Math.max(0, row) / tree.blockSize);
    return Array.from({ length: at(last) - at(first) + 1 }, (_, i) => {
      const blockIndex = at(first) + i;
      return { scope: "root", blockIndex, state: stateOf("root", blockIndex) };
    });
  };
  const visibleBlocks = (): readonly GroupTreeWindowBlock[] => {
    const w = deps.window();
    return blocksIn(w.firstVisibleIndex, w.lastVisibleIndex);
  };

  const blockOf = (b: Pick<GroupTreeWindowBlock, "scope" | "blockIndex">) =>
    groups.tree().cache.get(cacheKey(b.scope, b.blockIndex));

  /**
   * Blocks of groups that were empty, for rows that they may have again. Their list is read first: when its
   * count is no more than the rows of its groups, there is nothing to find.
   */
  const emptiesIn = (w: VisibleRange): readonly GroupTreeWindowBlock[] => {
    const tree = groups.tree();
    return tree.emptyPlaces(w.firstIndex, w.lastIndex).filter(({ scope, state }) => {
      const pathKey = pathOf(scope);
      if (state === "loading" || typeof groups.inlineChildren(pathKey) === "object") return true;
      const isRoot = pathKey === ROOT_PATH_KEY;
      const { end, found } = extents.get(ROOT_PATH_KEY) ?? {};
      if (looks >= MAX_LOOKS || !(isRoot ? (end ?? found) : groups.isListed(pathKey))) return false;
      const isCounted = !isRoot || ctx.capabilities().totalCount === "exact";
      const count = isRoot ? total : tree.countsOf(pathKey)!.rowCount;
      return !(isCounted && count! <= tree.rowsOf(pathKey));
    });
  };

  /** Frees the blocks over the cap, and the children that came inline with their groups. */
  const evict = (): void => {
    const evicted = groups.tree().evict();
    groups.releaseInline(evicted);
    for (const { key } of evicted) {
      deps.noteRefetchable(key.queryKey, key.scope, key.blockIndex);
    }
  };

  /** The groups that these blocks list. */
  const groupsIn = (
    blocks: readonly Pick<GroupTreeWindowBlock, "scope" | "blockIndex">[],
  ): ReadonlySet<BlockScope> => {
    const out = new Set<BlockScope>();
    for (const b of blocks) {
      for (const entry of blockOf(b)?.rows ?? [])
        if (entry.kind === "group") out.add(entry.pathKey);
    }
    return out;
  };

  // ─── Applying a reply ──────────────────────────────────────────────────────────
  /** Children of a scope as its group row reports them. */
  const fromParent = (scope: PathKey): number | undefined => {
    const group = groups.group(scope);
    return (isLeafScope(scope) ? group?.rowCount : group?.childCount) ?? undefined;
  };
  /**
   * Children of a scope after a reply that covers `[offset, offset + got)`: the rules of
   * `extent.ts`. What the pages told outlives their blocks, so evicting one does not bring an
   * estimate back.
   */
  const countAfter = (
    scope: PathKey,
    page: Omit<PageFacts, "count" | "exact">,
    reported: number | undefined,
  ): number => {
    let extent = extents.get(scope);
    if (!extent) extents.set(scope, (extent = createExtent()));
    // Cursor pages end where the last one says, as in a flat view: a row that came before them unheard is
    // in the count, and no page has it. Its place would load for ever.
    const exact =
      reported !== undefined && ctx.capabilities().totalCount === "exact" && !isCursor();
    notePage(extent, { ...page, count: reported ?? fromParent(scope), exact });
    // A guess is a slot short of what has to be looked at next.
    if (extent.guess !== undefined) return Math.min(extent.guess + 1, extent.empty ?? Infinity);
    // An estimate, or a group row that is out of date, may say too little: a full last page needs a
    // look past it, until that look was taken, whatever page comes in between (D-P3-30, D-P3-34).
    const open = ctx.capabilities().totalCount === "approximate" || !groups.isListed(scope);
    // Unknown end: one more slot, so that scrolling to it asks for the next block.
    return knownEnd(extent, open ? 1 : 0) ?? extent.reached + 1;
  };

  /** Lands one block of `items`, whose first one belongs to the block `first`. */
  const landBlock = (
    scope: PathKey,
    b: number,
    epoch: number,
    items: readonly unknown[],
    first: number,
    count: number,
    /** What the server said of its groups since. */
    late?: Flight["regrouped"],
    isOld?: boolean,
  ): void => {
    const bs = groups.tree().blockSize;
    const slice = items.slice((b - first) * bs, (b - first + 1) * bs);
    if (isLeafScope(scope)) groups.landRows(scope, b, epoch, slice as TRow[], count, late);
    else {
      groups.landGroups(scope, b, epoch, slice as GroupRow<TRow>[], count, late, isOld);
      if (!(slice as GroupRow<TRow>[]).some((group) => group.children)) return;
      // Their children came inline, newer than what is on its way for the same groups.
      const landed = groupsIn([{ scope, blockIndex: b }]);
      flights.drop([...flights.all].filter((other) => landed.has(other.scope)));
    }
  };

  const apply = (flight: Flight, response: GetRowsResponse<TRow>): void => {
    const tree = groups.tree();
    const bs = tree.blockSize;
    const { first, epoch } = flight;
    const scope = pathOf(flight.scope);
    const items =
      response.kind === "flat"
        ? response.rows.map(withPatches(flight, ctx.getRowId))
        : response.groups;
    deps.beforeLanding(response.kind === "flat" ? response.rows.map(ctx.getRowId) : []);
    const range = rangeOf(scope, flight);
    const cut = isCutShort(response, range, deps.exactCount(response, fromParent(scope)));
    const terminal =
      !cut &&
      (items.length < range.limit ||
        (range.kind === "cursor" && response.nextCursor === undefined));
    // An adapter that ignores `range` and answers with everything loses nothing (INV-4).
    const blocks = cut
      ? Math.floor(items.length / bs)
      : first === 0
        ? Math.max(flight.count, Math.ceil(items.length / bs))
        : flight.count;
    // Blocks that a capped page did not reach are asked again.
    for (let b = first + blocks; b < first + flight.count; b += 1) tree.abort(scope, b);
    const page = {
      issued: flight.issued,
      offset: first * bs,
      got: items.length,
      limit: range.limit,
      last: terminal,
    };
    const count = countAfter(scope, page, countOf(response));
    for (let i = 0; i < blocks; i += 1) {
      const b = first + i;
      if (i >= flight.count && !tree.request(scope, b, epoch)) continue;
      landBlock(scope, b, epoch, items, first, count, flight.regrouped, deps.isOld(flight));
    }
    // A shrink: blocks past the new end hold rows that no longer exist. The first block of an
    // empty list stays: known to be empty, nothing to fetch.
    for (const { key, state } of tree.cache.blocks(query.rowKey(), scopeOf(scope))) {
      const past = key.blockIndex * bs >= count && !(count === 0 && key.blockIndex === 0);
      if (past && state !== "loading") tree.cache.remove(key);
    }
    if (response.nextCursor !== undefined) {
      cursors.set(blockId(scope, first + blocks), response.nextCursor);
    }
    // Children that came inline may be older than a value that came meanwhile: they are asked for.
    if (flight.patched.size > 0) groups.outdateInline();
    if (scope === ROOT_PATH_KEY) {
      if (response.totalCount !== undefined) total = response.totalCount;
      deps.onRootResponse(response);
    }
    evict();
  };

  const fail = (flight: Pick<Flight, "scope" | "first" | "count" | "epoch">, error: GridError) => {
    const tree = groups.tree();
    for (const b of blocksOf(flight)) tree.reject(pathOf(flight.scope), b, flight.epoch, error);
    deps.failed();
  };

  // ─── Requests ──────────────────────────────────────────────────────────────────
  const rangeOf = (scope: PathKey, run: Pick<BlockRun, "first" | "count">): Range => {
    const bs = groups.tree().blockSize;
    const cursor = cursors.get(blockId(scope, run.first));
    return pageRange(ctx.capabilities(), run.first * bs, run.count * bs, cursor);
  };

  const issue = (
    scope: PathKey,
    run: BlockRun,
    reason: FetchReason,
    planReason: FetchReason,
    landing: Set<Flight>,
  ): void => {
    const tree = groups.tree();
    const range = rangeOf(scope, run);
    const direct = scope === ROOT_PATH_KEY || ctx.adapter().getGroupChildren !== undefined;
    const group = groups.group(scope);
    const scoped = direct
      ? ok(query.toQuery(range))
      : group
        ? scopedGroupQuery(query, group, range, ctx)
        : invalid("Unknown group scope.");
    if (!scoped.ok) {
      const epoch = diagnostics.epoch();
      for (const b of blocksOf(run)) tree.request(scope, b, epoch);
      fail({ ...run, scope: scopeOf(scope), epoch }, scoped.error);
      return;
    }
    flights.issue({
      cache: tree.cache,
      scope: scopeOf(scope),
      run,
      reason,
      planReason,
      landing,
      query: (flight) => ({ ...scoped.value, range: rangeOf(scope, flight) }),
      options: {
        groupPath: direct && scope !== ROOT_PATH_KEY ? group!.path : undefined,
        blockSize: tree.blockSize,
        expectedCount: fromParent(scope),
        fields: tree.getGroupBy().slice(pathKeyDepth(scope)),
      },
      apply,
      fail,
      landed: deps.landed,
    });
  };

  /**
   * Drops requests that left the window. A request of a collapsed group is dropped only while it is
   * queued: one that reached the adapter lands in the cache, so a quick re-expand is free (E-46).
   * A cursor walk is kept as long as it leads to a block of the window. True when a refresh was
   * waiting for them: it starts over.
   */
  const dropFlights = (w: VisibleRange): boolean => {
    if (flights.all.size === 0) return false;
    const margin = deps.keepAliveBlocks * groups.tree().blockSize;
    const wanted = [
      ...blocksIn(w.firstIndex - margin, w.lastIndex + margin),
      ...groups.tree().emptyPlaces(w.firstIndex - margin, w.lastIndex + margin),
    ];
    const walks = isCursor();
    const gone = [...flights.all].filter((flight) => {
      const past = flight.first + flight.count;
      const kept = wanted.some(
        ({ scope, blockIndex: b }) =>
          scope === flight.scope && b >= flight.first && (walks || b < past),
      );
      return !kept && !(flight.started && groups.isHidden(pathOf(flight.scope)));
    });
    flights.drop(gone);
    return gone.length > 0 && deps.runQueuedRestart();
  };

  /** Fills blocks from children the adapter sent inline with the group. True when any landed. */
  const seedBlocks = (wanted: readonly GroupTreeWindowBlock[]): boolean => {
    const tree = groups.tree();
    const bs = tree.blockSize;
    let seeded = false;
    for (const { scope, blockIndex, state } of wanted) {
      if (state !== "missing" && state !== "stale") continue;
      const pathKey = pathOf(scope);
      const inline = groups.inlineChildren(pathKey);
      if (inline === undefined || typeof inline === "string") continue;
      const counts = tree.countsOf(pathKey);
      const items = inline.kind === "rows" ? inline.rows : inline.groups;
      const { length } = items;
      const known = (isLeafScope(pathKey) ? counts?.rowCount : counts?.childCount) ?? length;
      const start = blockIndex * bs;
      // Only what the inline list really covers; the rest is requested (INV-4).
      if (length < known && start + bs > length) continue;
      const epoch = diagnostics.epoch();
      if (!tree.request(pathKey, blockIndex, epoch)) continue;
      if (inline.kind === "rows") deps.beforeLanding(inline.rows.map(ctx.getRowId));
      // These were seen, as in a page: an estimate that is too low does not cut them later (D-P3-34).
      const got = Math.min(bs, length - start);
      const last = start + bs >= length;
      countAfter(pathKey, { issued: 0, offset: start, got, limit: bs, last }, known);
      landBlock(pathKey, blockIndex, epoch, items, 0, known);
      seeded = true;
    }
    return seeded;
  };

  const reasonFor = (scope: PathKey, run: BlockRun, reason: FetchReason): FetchReason => {
    if (reason.kind === "retry") return reason;
    const stale = staleReason(run, (b) => stateOf(scope, b), reason);
    if (stale) return stale;
    return scope === ROOT_PATH_KEY
      ? reason
      : { kind: run.first === 0 ? "group-expand" : "group-window", pathKey: scope };
  };

  /** Seeds the window from inline children; every pass fills at least one block. */
  const seedInline = (): { w: VisibleRange; wanted: readonly GroupTreeWindowBlock[] } => {
    const w = deps.window();
    const wanted = [...blocksIn(w.firstIndex, w.lastIndex), ...emptiesIn(w)];
    return seedBlocks(wanted) ? seedInline() : { w, wanted };
  };

  const plan: GroupFetch["plan"] = (reason, retry) => {
    const tree = groups.tree();
    if (dropFlights(deps.window())) return "settled";
    const { w, wanted: inWindow } = seedInline();
    const wanted = [...inWindow];
    const { maxBlocksPerRequest } = deps.geometry();
    for (const { scope, blockIndex, state } of emptiesIn(w)) {
      if (state !== "stale") continue;
      looks += 1;
      // One request reads as many of them as it can.
      for (let b = blockIndex + 1; b < blockIndex + maxBlocksPerRequest; b += 1) {
        if (stateOf(scope, b) !== "stale") break;
        wanted.push({ scope, blockIndex: b, state: "stale" });
      }
    }
    for (const { scope, state } of inWindow) {
      const list = tree.listOf(pathOf(scope))?.key;
      if (!list || !isRequestable(state, false)) continue;
      // Only their list brings them again: it is read in their place.
      if (groups.inlineChildren(pathOf(scope)) !== "listed") continue;
      tree.cache.markRangeStale(list.queryKey, list.scope, list.blockIndex, list.blockIndex);
      wanted.push({ ...list, state: "stale" });
    }
    const keys = wanted.map((b) => cacheKey(b.scope, b.blockIndex));
    // The lists that hold the groups on display stay with them: their children may have come inline.
    const lists = [...new Set(wanted.map((b) => tree.listOf(pathOf(b.scope))))];
    tree.cache.pin([...keys, ...lists.flatMap((list) => (list ? [list.key] : []))]);
    tree.cache.touch(keys);
    evict(); // what came inline has just filled blocks
    const visible = new Set(
      blocksIn(w.firstVisibleIndex, w.lastVisibleIndex).map((b) => blockId(b.scope, b.blockIndex)),
    );

    if (ctx.deferred?.stops(w)) return "settled";

    // The answer of a group list brings the children that came inline: those of the groups in a
    // list that this plan (or a request on its way) reads again are not asked for until then.
    const reading = [...flights.all].flatMap((flight) =>
      blocksOf(flight).map((blockIndex) => ({ scope: flight.scope, blockIndex })),
    );
    const listed = groupsIn(
      [...wanted, ...reading].filter((b) => !["ready", "error"].includes(blockOf(b)?.state ?? "")),
    );
    const byScope = new Map<PathKey, number[]>();
    for (const { scope, blockIndex } of wanted) {
      const pathKey = pathOf(scope);
      if (listed.has(pathKey) && typeof groups.inlineChildren(pathKey) === "string") continue;
      byScope.set(pathKey, [...(byScope.get(pathKey) ?? []), blockIndex]);
    }
    const planned: { scope: PathKey; run: BlockRun; reason: FetchReason }[] = [];
    for (const [scope, pinned] of byScope) {
      const isMissing = (b: number): boolean => isRequestable(stateOf(scope, b), retry);
      const canStart = startsIn(scope);
      let blocks: readonly number[] = ascending(pinned);
      if (isCursor()) {
        const isReady = (b: number) => stateOf(scope, b) === "ready";
        const walk = walkCursors(pinned, isMissing, isReady, canStart);
        if (walk.reread) {
          const { from, to } = walk.reread;
          tree.cache.markRangeStale(query.rowKey(), scopeOf(scope), from, to);
        }
        blocks = walk.blocks;
      }
      const runs = planBlockRuns({
        pinned: blocks,
        visible: blocks.filter((b) => visible.has(blockId(scope, b))),
        direction: "none",
        prefetchBlocks: 0,
        maxBlocksPerRequest,
        isMissing,
      });
      const startable = isCursor() ? firstStartable(runs, canStart) : runs;
      for (const run of startable) {
        const priority: FetchPriority =
          scope !== ROOT_PATH_KEY && run.priority === "visible" ? "group-expand" : run.priority;
        planned.push({
          scope,
          run: { ...run, priority },
          reason: reasonFor(scope, run, reason),
        });
      }
    }
    const landing = new Set<Flight>();
    for (const p of planned) issue(p.scope, p.run, p.reason, reason, landing);
    for (const b of visibleBlocks()) {
      const block = blockOf(b);
      // Rows kept by a revalidation are on screen already.
      if (block?.state === "loading" && block.rows.length === 0) return "visible-pending";
    }
    return "settled";
  };

  return {
    plan,
    seedInline,
    windowError() {
      const visible = visibleBlocks();
      const failed = firstError(visible.map(blockOf));
      if (failed !== undefined || !isCursor()) return failed;
      // What has to be read before a block may have failed: it keeps the block from loading.
      const leading = visible.flatMap(({ scope, blockIndex, state }) =>
        leadingTo([blockIndex], () => isRequestable(state, false), startsIn(scope)).map((b) => ({
          scope,
          blockIndex: b,
        })),
      );
      return firstError(leading.map(blockOf));
    },
    failedWithoutRows() {
      const wanted = visibleBlocks();
      const blocks = wanted.map(blockOf);
      const onlyRoot = wanted.every((b) => b.scope === "root");
      return onlyRoot && allFailed(blocks) ? firstError(blocks) : undefined;
    },
    totalCount() {
      // An estimate is never less than the rows that are loaded.
      let loaded = 0;
      if (ctx.capabilities().totalCount === "approximate") {
        for (const { rows } of groups.tree().cache.blocks(query.rowKey())) {
          if (rows[0]?.kind === "row") loaded += rows.length;
        }
      }
      return total && Math.max(total, loaded);
    },
    renew: () => void (looks = 0),
    outdate() {
      cursors.clear();
      looks = 0;
      for (const [scope, extent] of extents) {
        if (scope === ROOT_PATH_KEY || groups.group(scope)) reopenExtent(extent);
        else extents.delete(scope);
      }
    },
    reset() {
      cursors.clear();
      extents.clear();
      total = undefined;
    },
  };
};
