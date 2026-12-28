/**
 * Deferred live mode (master plan §7.14, §8.9, D-21): live changes wait until the app shows them.
 *
 * While changes wait, the list on screen is the list of when the first of them came, plus what the
 * user asked for since. Every answer is placed in that list (`page`), with the log of the inserts,
 * deletes and moves that wait (`position-log.ts`) and the values that changed:
 *
 * - The request asks for the place where the server has those rows now. In the answer inserted rows
 *   are taken out, deleted ones put back, and values that wait are what they were.
 * - The answer fits when the server's count less the log is the size of the list, and it repeats no
 *   loaded row. If it does not fit, or the log cannot tell (an invalidate, too many changes, a grouped
 *   view), the grid does not guess: the answer is dropped, the list is marked stale and nothing more
 *   is requested (`stops`). When the user then scrolls to a row that is not loaded, the rows on
 *   screen are read again as one newer list. It stays marked until the app applies it.
 *
 * Requests and patches share one numbering (D-P3-23), a request from when it reached the adapter. A
 * value that waits is replaced by the one of a later answer, so the newest wins when it is applied.
 */
import { changedFields } from "../grid/internal/equality";
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import {
  destroyedErr,
  err,
  gridError,
  ok,
  type AdapterResult,
  type GridError,
} from "../adapter/errors";
import type { Range } from "../adapter/query";
import type { Block, BlockCacheCore, BlockScope } from "../fetch/block-cache";
import type { FetchReason } from "../diagnostics/fetch-reason";
import type { GridApi } from "../grid/grid-api";
import { reportContradictions } from "./patch-check";
import { isRestart } from "../fetch/flights";
import { countOf } from "../fetch/short-page";
import { pathKeyOf, ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import type { GroupRow } from "../grouping/group-rows";
import { deepValueEquals } from "../grid/state-codec";
import type { StructuralPatch } from "../grid/internal/seams";
import { definedProps } from "../grid/internal/defined-props";
import { createOptionLock } from "../grid/internal/option-lock";
import { createTaskScope } from "../grid/internal/task-scope";
import type {
  LiveApi,
  DeferredLive,
  DeferredLiveDeps,
  LiveModel,
  LiveOptions,
  LiveState,
  WaitingPatch,
} from "./live-model";
import { isSaved } from "./live-controller";
import { isValuePatch, rowAfter, type ValuePatch } from "./names-field";
import type { LivePatch } from "./patch";
import { outOfOrder } from "./structural-steps";
import {
  firstPlaceOf,
  growthOf,
  isMovedAway,
  originOf,
  toList,
  toServer,
  type LoggedChange,
} from "./position-log";

declare const process: { readonly env: Record<string, string | undefined> };

const DEFAULT_HIGHLIGHT = { className: "bmesh-row-changed", ttlMs: 8_000 };
/** Inserts, deletes and moves that are kept to place answers, also after `maxPending`. */
const MAX_LOG = 5_000;
/** Requests for one page while changes keep coming that it may or may not contain. */
const MAX_TRIES = 4;
/** Rows of one page that are asked for one by one, because they wait to move away. */
const MAX_MOVED = 5;

type Applied = AdapterResult<{ readonly changedRowIds: readonly string[] }>;

const isPositional = <TRow>(patch: LivePatch<TRow>): patch is StructuralPatch<TRow> =>
  patch.kind === "row-insert" || patch.kind === "row-delete" || patch.kind === "row-move";

const aborted = (message: string): AdapterResult<never> => err(gridError("aborted", message));

const sameRow = (a: unknown, b: unknown): boolean =>
  changedFields(a, b, deepValueEquals).length === 0;

/** What waits. */
interface Waiting<TRow> {
  /** Values and group rows, in order; a later change of the same cell replaces the earlier one. */
  readonly values: Map<string, { patch: LivePatch<TRow>; readonly issued: number }>;
  log: LoggedChange<TRow>[];
  /** Deleted rows: they leave the selection when the list without them is on screen. */
  readonly gone: Set<string>;
  /** Rows that got another id, by the old one: for the selection the old row is gone as well. */
  readonly renamed: Map<string, string>;
  /** The rows have to be read again to show what changed. */
  reread: "invalidate" | "marked" | undefined;
  since: number | undefined;
}
const nothing = <TRow>(): Waiting<TRow> => ({
  values: new Map(),
  log: [],
  gone: new Set(),
  renamed: new Map(),
  reread: undefined,
  since: undefined,
});
interface Sizes {
  readonly values: { readonly size: number };
  readonly log: { readonly length: number };
}
const isEmpty = ({ values, log, reread }: Pick<Waiting<unknown>, "reread"> & Sizes): boolean =>
  values.size + log.length === 0 && reread === undefined;
const countIn = ({ values, log, reread }: Pick<Waiting<unknown>, "reread"> & Sizes): number =>
  reread === "invalidate" ? 1 : values.size + log.length;

const create = <TRow>(options: LiveOptions, deps: DeferredLiveDeps<TRow>): DeferredLive<TRow> => {
  const { ctx, fetch, groupTree, live, query, selection, store } = deps;
  /** The api without the option, from {@link DeferredLive.extend} on. */
  let base: Pick<GridApi<TRow>, "clearHighlight" | "getLoadedRows" | "getRow" | "highlight">;
  const { getRowId } = ctx;
  const { changedHighlight = DEFAULT_HIGHLIGHT, maxPending = 5_000 } = options;
  const tasks = createTaskScope(ctx.scheduler);
  let mode = options.mode;
  const refusal = createOptionLock("live", "its mode");

  let stamps = 0;
  /** Numbers requests, when they reach the adapter, and patches, when they come. */
  const stamp = (): number => (stamps += 1);
  let waiting = nothing<TRow>();
  /** What a refresh, an `applyPending` or a newer list is reading; kept until it has landed. */
  let taken: Waiting<TRow> | undefined;
  /** False: the log does not lead from the list on screen to the one of the server any more. */
  let certain = true;
  /** Changes whenever the list on screen becomes another one: answers of before are not placed. */
  let frame = 0;
  /** The rows are being read as a newer list, because the user scrolled past the loaded ones. */
  let newer = false;
  /**
   * The grid did that by itself already. An adapter can give up the same page every time, and neither
   * that nor its answer is a new reason. What the user does is one (a scroll, another size, a group that
   * opens or closes), and so is another list: an insert, a delete or a move that comes since, an apply,
   * a refresh. An invalidate is none: with it an adapter also says that it gives a page up.
   */
  let hasReadNewer = false;
  let failed = false;
  /** The adapter gave a page of what is being read up, for no reason of the grid. */
  let givenUp: GridError | undefined;
  /** An apply moved blocks, and their pages are read again: a row that one gives up is in another. */
  let confirming = false;
  /** Another query, or a start: it is read once nothing is on its way any more. */
  let opening = false;
  /** Blocks with rows of the list on screen. Others were left by a refresh: they have older rows. */
  let exact = new WeakSet<object>();
  /**
   * The last landing of before the list on screen: what landed later has rows of the list. Infinite
   * after a query change, until the next plan has set the view.
   */
  let begins = Infinity;
  /** What the pages of the refresh told: they have to be of one state of the server. */
  let told: {
    readonly scope: string;
    readonly block: number | null | undefined;
    /** A page that was dropped before it landed tells nothing. */
    readonly signal: AbortSignal;
    readonly count: number | undefined;
    readonly places: ReadonlyMap<string, number>;
  }[] = [];
  /** No page has been answered that is still wanted: a scroll drops those of before it. */
  const isUntold = (): boolean => told.every(({ signal }) => signal.aborted);
  let torn = false;
  /** The size of the list before that newer one, and the rows that it has more: they do not show. */
  let cap: number | undefined;
  let hidden = 0;
  /** When the first page of a view was asked for again with changes that came meanwhile in it. */
  let clearedAt = 0;
  /** The pinned rows of the view. They hold totals, so they change with the list only. */
  let bands: Pick<GetRowsResponse<TRow>, "pinnedTop" | "pinnedBottom"> | undefined;
  let bandsHeld = false;
  let complete: (() => Applied) | undefined;
  /** The rows that the current apply moves. */
  let movers: ReadonlySet<string> = new Set();
  let running: { readonly promise: Promise<Applied>; end(result: Applied): void } | undefined;

  // ─── State ───────────────────────────────────────────────────────────────────
  const stateNow = (): LiveState => {
    const parts = [...(taken ? [taken] : []), waiting].filter((part) => !isEmpty(part));
    return {
      mode,
      stale: parts.length > 0,
      pendingCount: parts.reduce((n, part) => n + countIn(part), 0),
      staleSince: parts[0]?.since,
      reason: parts[0] && (parts.find(({ reread }) => reread)?.reread ?? "patches"),
    };
  };
  let cancelPublish: (() => void) | undefined;
  const publish = (): void => {
    cancelPublish?.();
    cancelPublish = undefined;
    const next = stateNow();
    if (deepValueEquals(store.getSnapshot().live, next)) return;
    store.update((s) => ({ ...s, live: next }));
  };
  publish();
  /** At once when the list becomes stale; the count then follows once per frame. */
  const publishSoon = (): void => {
    waiting.since ??= Date.now();
    if (!store.getSnapshot().live!.stale) publish();
    else cancelPublish ??= tasks.frame(publish);
  };

  /** The block holds rows of the list on screen. */
  const isOwn = (block: Pick<Block<unknown>, "state" | "landed">): boolean =>
    block.state === "ready" || exact.has(block) || block.landed > begins;
  const lastLanding = (): number =>
    viewBlocks().reduce((last, { landed }) => Math.max(last, landed), 0);
  /** A refresh has landed: what it read is the list, and what lands from here on. */
  const renewList = (): void => {
    exact = new WeakSet(viewBlocks().filter(({ state }) => state === "ready"));
    begins = lastLanding();
  };
  const viewBlocks = (): readonly Block<unknown>[] => {
    const blocks = blocksNow();
    return blocks.blocks(blocks.currentKey() ?? "");
  };
  /** Something of the view was answered. */
  const hasList = (): boolean => (query.isGrouped() ? groupTree.hasRoot() : fetch.hasData());
  const isAsking = (): boolean => viewBlocks().some(({ state }) => state === "loading");
  /** Where a flat list on screen has the row, when it is loaded. */
  const locateOwn = (rowId: string) => {
    const queryKey = fetch.blockCache.currentKey();
    return fetch.blockCache
      .locate(rowId)
      .find(({ block }) => block.key.queryKey === queryKey && isOwn(block));
  };
  /** The patch is a step from the list that the log leads to, as far as its rows are loaded. */
  const follows = (patch: StructuralPatch<TRow>): boolean => {
    if (patch.kind === "row-insert") {
      const size = sizeOf("root");
      const isInside = size === undefined || patch.index <= size + growthOf(waiting.log);
      return isInside && (!locateOwn(patch.rowId) || waiting.gone.has(patch.rowId));
    }
    const from = originOf(waiting.log, patch.kind === "row-move" ? patch.fromIndex : patch.index);
    if (typeof from === "string") return from === patch.rowId;
    const block = viewBlocks().find(
      (b) => isOwn(b) && from >= b.start && from < b.start + b.rows.length,
    );
    return !block || block.ids[from - block.start] === patch.rowId;
  };

  // ─── What waits ──────────────────────────────────────────────────────────────
  const wait = (patch: LivePatch<TRow>, issued = stamp(), to = waiting): void => {
    if (isPositional(patch)) {
      hasReadNewer = false;
      if (to === waiting && !taken && !query.isGrouped() && !follows(patch)) certain = false;
      if (patch.kind === "row-delete") to.gone.add(patch.rowId);
      if (patch.kind === "row-insert") to.gone.delete(patch.rowId);
      if (to.log.length < MAX_LOG) {
        // Its row, when it is loaded in the list: an older block may have an older value, and so has the
        // list that is being read again.
        const at =
          !taken &&
          patch.kind === "row-move" &&
          fetch.blockCache.locate(patch.rowId).find(({ block }) => isOwn(block));
        const row = at ? at.block.rows[at.index] : undefined;
        // As the list has it: the values that come later are of a row that was inserted again.
        const kept =
          patch.kind === "row-delete" ? { ...patch, row: asInList(patch.row, 0) } : patch;
        to.log.push({ patch: kept, issued, row });
      } else certain = false;
      // The positions in a grouped view are not told by a patch (ADR-0003).
      if (query.isGrouped()) certain = false;
      return;
    }
    if (to.reread === "invalidate") return; // every value is read again
    const { values } = to;
    let key: string;
    let next = patch;
    if (patch.kind === "group-update") {
      key = `/${patch.pathKey}`;
      const earlier = values.get(key)?.patch;
      if (earlier?.kind === patch.kind) next = { ...earlier, ...patch };
    } else {
      key = keyOf(patch.rowId, patch.kind === "cell-update" ? patch.field : "");
      const earlier = values.get(key)?.patch;
      if (patch.kind === "cell-update" && earlier?.kind === "cell-update") {
        next = { ...patch, previousValue: earlier.previousValue };
      } else if (patch.kind === "row-update") {
        // The row as it is in the list, before the cells that changed first; it replaces those.
        let previousRow = patch.previousRow;
        for (const field of Object.keys(patch.previousRow as object)) {
          const cell = values.get(keyOf(patch.rowId, field))?.patch;
          if (cell?.kind !== "cell-update") continue;
          previousRow = { ...previousRow, [field]: cell.previousValue };
          values.delete(keyOf(patch.rowId, field));
        }
        next = {
          ...patch,
          previousRow: earlier?.kind === "row-update" ? earlier.previousRow : previousRow,
        };
      }
    }
    values.delete(key);
    values.set(key, { patch: next, issued });
  };
  const keyOf = (rowId: string, field: string): string => `=${rowId}\u0000${field}`;
  const readAgain = (reason: "invalidate" | "marked"): void => {
    if (reason === "invalidate") {
      noteValues();
      waiting.values.clear();
    }
    if (waiting.reread !== "invalidate") waiting.reread = reason;
    publishSoon();
  };
  /** Rows are about to be read again: a ticked row that is not loaded has its new values from here. */
  const noteValues = (): void => {
    for (const { patch } of waiting.values.values()) live.notePatch(patch);
  };
  /** The rows that these changes deleted are not in the list any more. */
  const forget = ({ gone, renamed }: Waiting<TRow>): void => {
    for (const rowId of [...gone, ...renamed.keys()]) {
      if (waiting.gone.has(rowId)) continue;
      selection.pruneDeleted(rowId);
      live.forgetRow(rowId);
    }
  };
  /** `after` behind `before`, in one. */
  const join = (before: Waiting<TRow>, after: Waiting<TRow>): Waiting<TRow> => {
    for (const { patch, issued } of after.values.values()) wait(patch, issued, before);
    before.log.push(...after.log);
    for (const rowId of after.gone) before.gone.add(rowId);
    for (const [rowId, id] of after.renamed) before.renamed.set(rowId, id);
    if (before.reread !== "invalidate") before.reread = after.reread ?? before.reread;
    before.since ??= after.since;
    return before;
  };
  /**
   * The list on screen is about to become another one: moves what waits to `taken`. `isRead`: by reading it
   * again, and that has to tell a cell range which rows may have moved.
   */
  const take = (isRead = true): Waiting<TRow> => {
    noteValues();
    for (const { patch } of isRead ? [...waiting.values.values(), ...waiting.log] : []) {
      deps.corners.note(patch);
    }
    for (const block of viewBlocks()) if (block.state === "ready") exact.add(block);
    taken = taken ? join(taken, waiting) : waiting;
    waiting = nothing();
    frame += 1;
    certain = true;
    givenUp = undefined;
    failed = newer = bandsHeld = opening = torn = false;
    told = [];
    cap = undefined;
    hidden = 0;
    hasReadNewer = false;
    return taken;
  };
  /** What was being read did not come: it waits again, and the next try reads all of it. */
  const giveBack = (was: Waiting<TRow>): void => {
    waiting = join(was, waiting);
    taken = undefined;
    waiting.reread ??= "marked";
    waiting.since ??= Date.now();
    certain = newer = opening = false;
  };
  /** What was kept for the list is over, and so is an apply that is still reading it. */
  const abandon = (): void => {
    bands = undefined;
    complete = undefined;
    finish(aborted("The rows are read again for another reason."));
  };
  /** Another query, or a start: what waits goes when the rows have been read, not before. */
  const open = (): void => {
    take();
    opening = true;
    abandon();
  };
  /** Nothing waits any more: the list is read from the start. */
  const drop = (): void => {
    forget(take());
    taken = undefined;
    exact = new WeakSet();
    begins = Infinity;
    abandon();
  };

  /** The blocks of the view, flat or grouped. */
  const blocksNow = (): Pick<BlockCacheCore<unknown>, "blocks" | "currentKey" | "get" | "locate"> =>
    query.isGrouped() ? groupTree.tree().cache : fetch.blockCache;
  const countsExactly = (): boolean => ctx.adapter().capabilities.totalCount === "exact";
  /** How many items the list of `scope` has on screen, when the server counts exactly. */
  const sizeOf = (scope: string): number | undefined => {
    if (!countsExactly()) return undefined;
    if (!query.isGrouped()) return fetch.totals().known;
    if (scope === "root") return groupTree.tree().countsOf(ROOT_PATH_KEY)?.childCount ?? undefined;
    // A group row that is out of date does not say how many children it has.
    const group = groupTree.isListed(scope as PathKey)
      ? groupTree.group(scope as PathKey)
      : undefined;
    const isLeaf = group?.path.length === groupTree.tree().getGroupBy().length;
    return (isLeaf ? group?.rowCount : group?.childCount) ?? undefined;
  };

  // ─── Pages ───────────────────────────────────────────────────────────────────
  /** The row with the values that it has in the list. What waits takes the answer's newer ones. */
  const asInList = (row: TRow, readAt: number): TRow => {
    const { values } = waiting;
    if (values.size === 0) return row;
    const rowId = getRowId(row);
    const keys = ["", ...Object.keys(row as object)].map((field) => keyOf(rowId, field));
    const own = keys.flatMap((key) => values.get(key) ?? []).sort((a, b) => b.issued - a.issued);
    let shown = row;
    for (const entry of own) {
      const { patch, issued } = entry;
      if (patch.kind === "cell-update") {
        if (issued < readAt) entry.patch = { ...patch, value: row[patch.field] };
        shown = { ...shown, [patch.field]: patch.previousValue };
      } else if (patch.kind === "row-update") {
        if (issued < readAt) entry.patch = { ...patch, row };
        shown = patch.previousRow;
      }
    }
    return shown;
  };
  /**
   * A row that a scroll read again, for the cursor after it or with the rows next to it, stays as it
   * is on screen. Another value that no patch has told makes the list stale.
   */
  const asLoaded = (row: TRow): TRow => {
    const copy = locateOwn(getRowId(row));
    const loaded = copy?.block.rows[copy.index];
    if (loaded === undefined || sameRow(loaded, row)) return row;
    readAgain("marked");
    return loaded;
  };
  const groupInList = (group: GroupRow<TRow>, readAt: number): GroupRow<TRow> => {
    const { children } = group;
    if (!children) return group;
    return {
      ...group,
      children:
        children.kind === "rows"
          ? { ...children, rows: children.rows.map((row) => asInList(row, readAt)) }
          : { ...children, groups: children.groups.map((g) => groupInList(g, readAt)) },
    };
  };

  /** A row that waits to move away from the page: it is asked for where it went. */
  const findMoved = async (
    log: readonly LoggedChange<TRow>[],
    rowId: string,
    range: Range,
    ask: (range: Range) => Promise<GetRowsResult<TRow>>,
  ): Promise<TRow | undefined> => {
    const last = log.map(({ patch }) => patch.rowId).lastIndexOf(rowId);
    const { patch } = log[last]!;
    if (patch.kind !== "row-move") return patch.row;
    if (range.kind === "cursor") return undefined;
    const { from } = toServer(log.slice(last + 1), patch.toIndex, patch.toIndex + 1);
    const answer = await ask({ ...range, offset: from, limit: 1 });
    const row = answer.ok && answer.value.kind === "flat" ? answer.value.rows[0] : undefined;
    return row !== undefined && getRowId(row) === rowId ? row : undefined;
  };

  const page: DeferredLive<TRow>["page"] = (init, range, blockSize, o, whole, askRest, signal) => {
    if (mode !== "defer" && isEmpty(waiting) && !taken) return undefined;
    const { scope } = init;
    const flat = scope === "root" && !query.isGrouped();
    const offset = (init.block ?? 0) * blockSize;
    /** The app asked for the newest rows: they need not fit those on screen. */
    const { reason } = init;
    // After an apply the moved blocks are read again. That confirms the list, it is no newer one.
    const confirms = reason.kind === "invalidate" && reason.source === "row";
    const refreshes = taken !== undefined || (isRestart(reason) && !confirms);
    /** Nothing of the view has been answered, not even a page that waits for the others. */
    const isFresh = (): boolean => isUntold() && !hasList();
    let tries = 1;
    const at = frame;
    /** The list was asked for in another state, or nobody waits for the page: it tells nothing. */
    const isOver = (): boolean => signal.aborted || at !== frame;
    let readAt = 0;
    let logged = 0;
    let place = { from: offset, to: offset + range.limit };
    const start = (): Range => {
      if (
        isUntold() &&
        (!hasList() || (refreshes && !flat && scope === "root")) &&
        (waiting.log.length > 0 || waiting.reread === "invalidate")
      ) {
        // The answer has these changes, and there is no list to keep.
        const was = waiting;
        waiting = { ...nothing(), values: was.values, since: was.since };
        forget(was);
        certain = true;
        clearedAt = stamp();
        publish();
      }
      readAt = stamp();
      logged = flat ? waiting.log.length : 0;
      if (logged === 0) return range;
      const { from, to } = toServer(
        waiting.log,
        offset,
        offset + range.limit,
        range.kind === "cursor",
      );
      place = { from: Math.max(0, from), to: Math.max(1, to) };
      const limit = Math.max(1, Math.min(place.to - place.from, range.limit));
      return range.kind === "cursor"
        ? { ...range, limit }
        : { ...range, offset: place.from, limit };
    };
    /** The answer cannot be placed: the app is told. */
    const lose = (): void => {
      certain = false;
      readAgain("marked");
    };
    const refuse = (): GetRowsResult<TRow> => {
      lose();
      fetch.demand();
      return aborted("The answer does not fit the list on screen.");
    };

    let asked = range;
    const ask = async (of: Range): Promise<GetRowsResult<TRow>> => whole(await askRest(of), of);
    const finishPage = async (answer: GetRowsResult<TRow>): Promise<GetRowsResult<TRow>> => {
      if (!answer.ok && !isOver()) givenUp = answer.error;
      if (!answer.ok || isOver()) return answer;
      const again = async (): Promise<GetRowsResult<TRow>> => {
        tries += 1;
        o.onStart?.();
        return finishPage(await ask(start()));
      };
      const reread = refreshes || isFresh();
      // What came meanwhile does not tell where its rows belong: without a count nothing else would say
      // that they are of a newer list.
      if (!reread && !certain) return refuse();
      const known = sizeOf(scope);
      let { value } = answer;
      const count = countOf(value);
      let rows = value.kind === "flat" ? value.rows : [];
      const log = waiting.log.slice(0, logged);
      if (logged > 0) {
        // The place on the server is wider than a page, or the adapter cut the page short.
        while (rows.length < place.to - place.from) {
          const limit = Math.min(range.limit, place.to - place.from - rows.length);
          const next = place.from + rows.length;
          if (
            range.kind === "cursor" ? value.nextCursor === undefined : next >= (count ?? next + 1)
          )
            break;
          const more = await ask(
            range.kind === "cursor"
              ? { ...range, cursor: value.nextCursor!, limit }
              : { ...range, offset: next, limit },
          );
          if (!more.ok || isOver()) return more;
          if (countOf(more.value) !== count) return tries < MAX_TRIES ? again() : refuse();
          if (more.value.kind !== "flat" || more.value.rows.length === 0) break;
          rows = [...rows, ...more.value.rows];
          const { nextCursor: _, ...head } = value;
          value = { ...head, ...more.value, rows };
        }
      }

      // Changes that came while the answer did may be in it or not.
      const late = waiting.log.slice(flat ? logged : waiting.log.length);
      const counted = known !== undefined && count !== undefined;
      const size = (known ?? 0) + hidden;
      const growth = growthOf(log);
      const fits = (n: number): boolean => count === size + growth + growthOf(late.slice(0, n));
      const touches = late.some((change) => firstPlaceOf(change) < place.to);
      const sure = !touches || (counted && fits(0) && !late.some((_, i) => fits(i + 1)));
      if (readAt < clearedAt || (late.length > 0 && (reread || !sure))) {
        if (tries < MAX_TRIES) return again();
        if (!reread) return refuse();
        lose();
      }
      if (!reread && counted && ![undefined, ...late].some((_, i) => fits(i))) return refuse();

      /** Rows of the answer. Others come from the log: what waits is newer than those. */
      const answered = new Set(rows);
      // The page as the list has it.
      if (logged > 0) {
        const list = toList(log, place.from, rows, getRowId);
        if (!list || list.at > offset) {
          if (!reread) return refuse();
          lose();
        } else {
          const own: TRow[] = [];
          let asked = 0;
          for (const item of list.items.slice(offset - list.at).slice(0, range.limit)) {
            if (!isMovedAway(item)) {
              own.push(item);
              continue;
            }
            const row =
              (asked += 1) > MAX_MOVED
                ? undefined
                : await findMoved(log, item.movedAway, range, ask);
            if (isOver()) return answer;
            if (row === undefined) return refuse();
            answered.add(row);
            own.push(row);
          }
          rows = own;
        }
      }
      const exactly = count !== undefined && countsExactly();
      let shown = count;
      if (counted || (reread && exactly)) {
        shown = counted && !reread ? known : count! - growth;
        if (newer && flat) {
          cap ??= known;
          hidden = Math.max(0, shown - (cap ?? shown));
          shown -= hidden;
        }
        rows = rows.slice(0, Math.max(0, shown - offset));
      } else if (waiting.log.length > 0) shown = undefined; // an estimate of another list

      const { queryKey } = init;
      const ids =
        value.kind === "flat"
          ? rows.map(getRowId)
          : value.groups.map((group) => `\u0000group:${pathKeyOf(group)}`);
      const places = new Map(ids.map((id, i) => [id, offset + i]));
      // The two parts of a page that was cut short: one of the places would load for ever.
      const repeats = places.size < ids.length;
      if (repeats && reread && !taken) {
        // The first page of a query: there is no refresh that would read it again (`torn`).
        if (tries < MAX_TRIES) return again();
        // Nor does a newer list: the same page would be asked for as often again.
        hasReadNewer = true;
        lose();
      }
      if (reread) {
        // Pages that differ in the count, or have a row in two places, are of different moments.
        const total = shown === undefined ? undefined : shown + hidden;
        torn ||=
          taken !== undefined &&
          (repeats ||
            told.some(
              (page) =>
                page.scope === scope &&
                !page.signal.aborted &&
                ((exactly && page.count !== total) ||
                  ids.some((id) => (page.places.get(id) ?? places.get(id)) !== places.get(id))),
            ));
        told.push({ scope, block: init.block, signal, count: total, places });
      } else {
        // Loaded rows show once, and none of them is past the end.
        const blocks = blocksNow();
        const isElsewhere = (id: string, i: number): boolean =>
          blocks
            .locate(id)
            .some(
              ({ block, index }) =>
                block.key.queryKey === queryKey &&
                isOwn(block) &&
                !(flat && block.start + index === offset + i),
            );
        const short = !counted && ids.length < range.limit && value.nextCursor === undefined;
        const past = offset + ids.length;
        const isPast = ({ state, key, rows: own }: Block<unknown>): boolean =>
          state === "ready" && own.length > 0 && key.blockIndex * blockSize >= past;
        if (
          repeats ||
          ids.some(isElsewhere) ||
          (short && blocks.blocks(queryKey, scope as "root").some(isPast))
        ) {
          return refuse();
        }
      }

      const keeps = flat && !refreshes && (confirms || reason.kind === "window");
      const { pinnedTop, pinnedBottom, totalCount: _, ...rest } = value;
      const own = definedProps({ pinnedTop, pinnedBottom });
      if (bands && !reread && !isEmpty(waiting)) {
        bandsHeld ||= !deepValueEquals(bands, own);
      } else if (scope === "root") bands = own;
      const total = value.kind === "flat" ? shown : value.totalCount;
      const page = {
        ...rest,
        ...(scope === "root" ? bands : own),
        ...definedProps({ totalCount: total }),
        ...(value.kind === "flat"
          ? {
              rows: rows.map((row) => {
                const own = answered.has(row) ? asInList(row, readAt) : row;
                return keeps ? asLoaded(own) : own;
              }),
            }
          : { groups: value.groups.map((group) => groupInList(group, readAt)) }),
      } as GetRowsResponse<TRow>;
      return ok(page);
    };
    return {
      start: () => (asked = start()),
      finish: async (answer) => finishPage(await whole(answer, asked)),
    };
  };

  const stops: DeferredLive<TRow>["stops"] = (w, scrolls) => {
    if (begins === Infinity) begins = lastLanding();
    if (certain || taken || !hasList()) return false;
    const { pagination, totalCount } = ctx.capabilities();
    const grows = pagination === "cursor" || totalCount === "none";
    // A view that grows cannot show that more follows: a scroll looks ahead.
    if (
      scrolls && grows
        ? isBlank(w.firstIndex, w.lastIndex)
        : isBlank(w.firstVisibleIndex, w.lastVisibleIndex)
    ) {
      readNewerOnce();
    }
    return true;
  };
  /**
   * A place from `first` to `last` has no row of the list, and none is on its way. Rows that a refresh
   * left behind are of an older list. An apply moves blocks: one may have the rows of the next.
   */
  const isBlank = (first: number, last: number): boolean => {
    const cache = blocksNow();
    const queryKey = cache.currentKey()!;
    const lacks = (scope: BlockScope, blockIndex: number): boolean => {
      const block = cache.get({ queryKey, scope, blockIndex });
      return !block || (block.state === "stale" && !isOwn(block));
    };
    if (query.isGrouped()) {
      const tree = groupTree.tree();
      return tree.size() > 0
        ? tree.windowBlocks(first, last).some((b) => lacks(b.scope, b.blockIndex))
        : lacks("root", 0);
    }
    const own = viewBlocks().filter(isOwn);
    const end = Math.min(last, (fetch.totals().known ?? Infinity) - 1);
    for (let at = first; at <= end; at += 1) {
      const isHere = own.some((b) => b.start <= at && at < b.start + b.ids.length);
      if (!isHere && lacks("root", Math.floor(at / fetch.blockGeometry().blockSize))) return true;
    }
    return false;
  };
  const reread = (reason: FetchReason): void => {
    selection.countsStale();
    fetch.refresh("revalidate", reason);
  };
  const readNewer = (): void => {
    take();
    newer = hasReadNewer = true;
    reread({ kind: "invalidate", source: "row", detail: "newer-list" });
  };
  const readNewerOnce = (): void => {
    if (!hasReadNewer) readNewer();
  };
  const { demand, expansionChanged } = fetch;
  fetch.demand = (reason, isAct) => {
    if (isAct) hasReadNewer = false;
    demand(reason, isAct);
  };
  fetch.expansionChanged = (kind) => {
    hasReadNewer = false;
    expansionChanged(kind);
  };

  // ─── Applying ────────────────────────────────────────────────────────────────
  const finish = (result: Applied): void => {
    const done = running;
    running = undefined;
    done?.end(result);
  };

  /** The loaded rows with other values than `before`, the new ones, and those of `moved` that did. */
  const changes = (
    before: ReadonlyMap<string, TRow>,
    added: ReadonlySet<string>,
    moved: ReadonlySet<string>,
  ): string[] => {
    const now = base.getLoadedRows().map((row) => ({ rowId: getRowId(row), row }));
    const changed = new Set(
      now.flatMap(({ rowId, row }) => {
        const old = before.get(rowId);
        const isNew = old === undefined && added.has(rowId);
        return isNew || (old !== undefined && old !== row && !sameRow(old, row)) ? [rowId] : [];
      }),
    );
    if (moved.size > 0) {
      const places = new Map([...before.keys()].map((rowId, i) => [rowId, i]));
      const kept = now.filter(({ rowId }) => places.has(rowId));
      for (const i of outOfOrder(kept.map(({ rowId }) => places.get(rowId)!))) {
        if (moved.has(kept[i]!.rowId)) changed.add(kept[i]!.rowId);
      }
    }
    return [...changed];
  };

  const applyPending = (): Promise<Applied> => {
    if (running) return running.promise;
    if (!ctx.isLive()) {
      return Promise.resolve(
        err(gridError("lifecycle", "applyPending needs a grid that is running.")),
      );
    }
    const hasError = fetchError() !== undefined;
    if (!stateNow().stale && !hasError) return Promise.resolve(ok({ changedRowIds: [] }));
    const before = new Map(base.getLoadedRows().map((row) => [getRowId(row), row]));
    const added = new Set(waiting.renamed.values());
    const moved = new Set<string>();
    for (const { patch } of waiting.log) {
      if (patch.kind !== "row-delete") {
        (patch.kind === "row-move" ? moved : added).add(patch.rowId);
      }
    }
    const grouped = query.isGrouped();
    // Older rows would be taken for rows of the list. A block with a retained row (INV-8), or one on
    // screen, has to stay: then all is read again instead.
    // A move does not bring its row, so one that is not loaded cannot be put in its place. A row with two
    // steps may be lost in between, at a place that is not loaded; and one that went and came back would
    // leave the selection.
    const canMove =
      new Set(waiting.log.map(({ patch }) => patch.rowId)).size === waiting.log.length &&
      waiting.log.every(
        ({ patch: { kind, rowId } }) =>
          kind !== "row-move" || fetch.blockCache.locate(rowId).some(({ block }) => isOwn(block)),
      );
    const canPlace = certain && !taken && !grouped;
    const old = canPlace && waiting.log.length > 0 ? viewBlocks().filter((b) => !isOwn(b)) : [];
    const onScreen = new Set(store.getSnapshot().rowIdByIndex);
    const kept = old.filter(
      (b) =>
        b.state === "loading" || b.ids.some((rowId) => onScreen.has(rowId) || deps.retained(rowId)),
    );
    const inPlace = canPlace && canMove && kept.length === 0;
    if (inPlace) for (const block of old) fetch.blockCache.remove(block.key);
    const all: readonly WaitingPatch<TRow>[] = [...waiting.values.values(), ...waiting.log].sort(
      (a, b) => a.issued - b.issued,
    );
    const again =
      hasError ||
      (canPlace && !inPlace) ||
      !!taken ||
      waiting.reread !== undefined ||
      bandsHeld ||
      (grouped ? all.some(({ patch }) => patch.kind !== "group-update") : !certain);
    movers = moved;
    const { since, reread: wanted } = take(again);
    // Pages on their way, or waiting for each other, are of the list of before.
    fetch.askAgain();
    if (inPlace || !again) {
      live.reset("query"); // what `getLastChange` tells is about these changes
      live.apply(all.map(({ patch }) => patch));
      confirming = true;
      // It is still stale until the rest has landed.
      taken = again ? { ...nothing(), since, reread: wanted ?? "marked" } : undefined;
    }
    complete = () => {
      complete = undefined;
      movers = new Set();
      const changedRowIds = changes(before, added, moved);
      if (changedHighlight && changedRowIds.length > 0) {
        highlight(changedRowIds, changedHighlight.className, changedHighlight);
      }
      return ok({ changedRowIds });
    };
    if (!again) {
      publish();
      return Promise.resolve(complete());
    }
    let end!: (result: Applied) => void;
    const promise = new Promise<Applied>((resolve) => (end = resolve));
    running = { promise, end };
    reread({ kind: "apply-pending" });
    publish();
    return promise;
  };

  /** How often in a row a refresh was read again because its pages were of different moments. */
  let mended = 0;
  /**
   * The row at `index` of a flat view is there only as a refresh left it behind: it is of an older list.
   * What stands between the rows only moves them down, so a row above its own place is one that is kept
   * on top.
   */
  const isLeftBehind = (rowId: string, index: number): boolean => {
    const copies = fetch.blockCache
      .locate(rowId)
      .filter(({ block }) => block.key.queryKey === fetch.blockCache.currentKey());
    return (
      copies.length > 0 &&
      copies.every(
        ({ block, index: at }) =>
          block.state === "stale" && !isOwn(block) && block.start + at <= index,
      )
    );
  };
  /**
   * Detail rows shift the places of the rows, so a plan can take a gap on screen for overscan. And the
   * page that the user scrolled to can be given up (an outdated cursor): what a refresh left there is
   * a gap too. A list that is not certain any more, and has one, is read again as a newer one.
   */
  const fillGap = (): void => {
    if (certain || failed || isAsking()) return;
    const snapshot = store.getSnapshot();
    const { rows, rowsStartIndex, viewport, renderRowMetrics } = snapshot;
    const { rowsStartOffset = 0, scrollHeight = 0 } = snapshot;
    const first = Math.floor(viewport.scrollTop / viewport.rowHeight) - rowsStartIndex;
    const last = first + Math.ceil(viewport.containerHeight / viewport.rowHeight);
    const from = Math.max(0, first);
    const onScreen = rows.slice(from, last);
    const grouped = query.isGrouped();
    // Nothing at all, although the list has rows: the page was given up (an outdated cursor).
    const size = grouped ? sizeOf("root") : fetch.totals().known;
    // Or the last ones: an apply took a loaded row away, and the page with the next one was refused. No
    // place is drawn behind the last loaded row. A page that failed waits for its retry.
    const end = rowsStartOffset + (renderRowMetrics?.totalHeight ?? 0);
    const bottom = Math.min(viewport.scrollTop + viewport.containerHeight, scrollHeight);
    const hasGap =
      (onScreen.length === 0 && size !== 0) ||
      (!grouped && end + 0.5 < bottom && !fetchError()) ||
      onScreen.some((row, i) =>
        row.kind === "placeholder"
          ? row.state === "loading"
          : !grouped && isLeftBehind(row.rowId, rowsStartIndex + from + i),
      ) ||
      (grouped && isBlank(rowsStartIndex + from, rowsStartIndex + from + onScreen.length - 1));
    if (hasGap) readNewerOnce();
  };
  const settled = (): void => {
    if (!isAsking()) confirming = false;
    if (!taken) {
      if (mode === "defer") fillGap();
      return;
    }
    let error = fetchError();
    // While the rows are asked for the error can be the one from before.
    if ((opening || error) && isAsking()) return;
    // Scrolled away before any of it landed: it goes on with the pages that are on screen now. One that
    // was answered can still wait for the page next to it.
    const cache = blocksNow();
    const queryKey = cache.currentKey()!;
    const isOut = ({ signal, scope, block }: (typeof told)[number]): boolean =>
      signal.aborted ||
      cache.get({ queryKey, scope: scope as BlockScope, blockIndex: block ?? -1 })?.state ===
        "loading";
    if (!error && told.every(isOut)) {
      // Or nothing will come any more: an apply that somebody waits for has failed.
      if (!running || isAsking()) return;
      error = givenUp;
      if (!error) return;
    }
    const was = taken;
    if (error) {
      giveBack(was);
      failed = true;
      finish(err(error));
      publish();
      return;
    }
    if (torn && mended < MAX_TRIES) {
      mended += 1;
      torn = false;
      told = [];
      reread({ kind: "invalidate", source: "row", detail: "torn" });
      return;
    }
    if (torn) waiting.reread ??= "marked"; // the server never rests: at least it is said
    else mended = 0;
    taken = undefined;
    opening = false;
    renewList();
    forget(was);
    if (newer) {
      // The user sees newer rows, but the app has not applied anything.
      waiting.reread ??= was.reread ?? "marked";
      waiting.since = was.since;
      newer = false;
    }
    const result = complete?.();
    publish();
    // Without one there is no apply that anybody waits for.
    if (result) finish(result);
    // The mode changed meanwhile: nothing waits in `apply` mode.
    if (mode === "defer") fillGap();
    else if (!isEmpty(waiting) && waiting.reread !== "marked") void applyPending();
  };
  /** A refresh leaves no old error behind, so one that is there now is its own, on screen or not. */
  const fetchError = (): GridError | undefined => {
    const { queryState } = store.getSnapshot();
    if (queryState.kind === "error") return queryState.error;
    return viewBlocks().find(({ error }) => error)?.error;
  };

  /** In `apply` mode only behind what waits still: an older value must not come after a newer one. */
  const waits = (): boolean => mode === "defer" || running !== undefined || !isEmpty(waiting);

  // ─── Highlights with an end ──────────────────────────────────────────────────
  interface Timed {
    readonly className: string;
    /** Those that were not highlighted again since: they end later, or never. */
    readonly rowIds: Set<string>;
  }
  const timed = new Set<Timed>();
  /** The api takes a class off every row that has it: the others get it back. */
  const endHighlight = (ended: Timed): void => {
    timed.delete(ended);
    const { className, rowIds } = ended;
    if (rowIds.size === 0) return;
    const others = [...(store.getSnapshot().highlights ?? [])].flatMap(([rowId, classes]) =>
      classes.has(className) && !rowIds.has(rowId) ? [rowId] : [],
    );
    base.clearHighlight(className);
    if (others.length > 0) base.highlight(others, className);
  };
  const highlight: GridApi<TRow>["highlight"] = (rowIds, className, o) => {
    for (const earlier of timed) {
      if (earlier.className === className) for (const rowId of rowIds) earlier.rowIds.delete(rowId);
    }
    const result = base.highlight(rowIds, className);
    if (!result.ok || o?.ttlMs === undefined) return result;
    const own: Timed = { className, rowIds: new Set(rowIds) };
    timed.add(own);
    tasks.after(o.ttlMs, () => endHighlight(own));
    return result;
  };

  const liveApi: LiveApi = {
    applyPending,
    markStale: () => {
      readAgain("marked");
      return ok(undefined);
    },
    setLiveMode(next, byOption = false) {
      const refused = refusal(byOption);
      if (next === mode) return ok(undefined);
      if (refused) return refused;
      if (next === "defer") live.flushNow();
      mode = next;
      // The groups that a change of before belongs to: they wait with the rest, for the apply.
      if (next === "defer" && fetch.dropPaced()) readAgain("marked");
      publish();
      if (next === "apply") void applyPending();
      return ok(undefined);
    },
  };

  /** What failed before is read again, or the newer changes would wait for ever. */
  const applyAnyway = (): void => {
    if (mode === "apply" && !taken) void applyPending();
  };
  /** The other id that this value gives to its row. */
  const idAfter = (patch: LivePatch<TRow>): string | undefined => {
    if (!isValuePatch(patch)) return undefined;
    const row = rowAfter(patch, base.getRow(patch.rowId));
    const id = row && getRowId(row);
    return id === patch.rowId ? undefined : id;
  };
  /** Takes what the adapter pushed. */
  const takeIn = (list: readonly LivePatch<TRow>[]): void => {
    try {
      if (process.env.NODE_ENV !== "production") {
        // Where the server has a loaded row by the log; -1 when that does not tell.
        reportContradictions(deps, list, (rowId, place, block) =>
          taken || !isOwn(block) || waiting.log.some(({ patch }) => patch.rowId === rowId)
            ? -1
            : toServer(waiting.log, place, place + 1).from,
        );
      }
    } catch {
      // Neither a bundler nor Node: nothing to say.
    }
    for (const patch of list) {
      selection.announced(patch, true);
      const id = idAfter(patch);
      if (id !== undefined) {
        // Another row, and nothing in the log says so: the rows are read again to show it.
        waiting.renamed.set((patch as ValuePatch<TRow>).rowId, id);
        certain = false;
      }
      wait(patch);
    }
    const all = countIn(waiting);
    if (waiting.reread !== "invalidate" && all > maxPending) {
      ctx.events.diagnostic.emit({
        kind: "patch-queue-overwhelmed",
        details: { rawCount: all, coalescedCount: all, structuralCount: waiting.log.length },
      });
      readAgain("invalidate");
    } else if (!isEmpty(waiting)) publishSoon();
    applyAnyway();
  };
  /**
   * The user's own save: the list has it at once, and what waits from before it for the same fields is
   * over. The rows of an insert or a delete that waits get it too: they can come back into the list.
   */
  const show = (patch: ValuePatch<TRow>): void => {
    const { rowId } = patch;
    const fields = patch.kind === "cell-update" ? { [patch.field]: patch.value } : patch.row;
    const withSaved = (row: TRow): TRow => ({ ...row, ...fields }) as TRow;
    for (const of of [waiting, taken]) {
      if (!of) continue;
      for (const [key, entry] of of.values) {
        const { patch: old } = entry;
        if (old.kind === "group-update" || old.rowId !== rowId) continue;
        if (old.kind === "cell-update") {
          if (old.field in (fields as object)) of.values.delete(key);
        } else if (old.kind === "row-update") {
          const [row, previousRow] = [withSaved(old.row), withSaved(old.previousRow)];
          if (sameRow(row, previousRow)) of.values.delete(key);
          else entry.patch = { ...old, row, previousRow };
        }
      }
      of.log = of.log.map((change) => {
        const { patch: old, row } = change;
        if (old.rowId !== rowId) return change;
        return {
          ...change,
          patch: old.kind === "row-move" ? old : { ...old, row: withSaved(old.row) },
          row: row && withSaved(row),
        };
      });
      if (isEmpty(of)) of.since = undefined;
    }
    if (query.isGrouped() && !taken && !isAsking() && stateNow().stale) {
      // Reading the groups again would show what waits: the row stays in its group until the apply.
      // When they are being read already, that answer can be older than the save: they are read again.
      selection.announced(patch, true);
      live.notePatch(patch);
      live.applyValue(patch);
      waiting.reread ??= "marked";
    } else live.apply([patch]);
    publish();
  };
  /** `refresh()` or `invalidate()`: once its answer has landed, nothing has to wait. */
  const rereads = (): void => {
    if (ctx.isLive() && (mode === "defer" || !isEmpty(waiting) || taken)) take();
  };
  /** A change waits that passes the test; without a patch it is one that does not say what changed. */
  const waitsFor = (test: (patch: LivePatch<TRow> | undefined) => boolean): boolean =>
    [waiting, taken].some(
      (of) =>
        of !== undefined &&
        ((of.reread !== undefined && test(undefined)) ||
          of.log.some(({ patch }) => test(patch)) ||
          [...of.values.values()].some(({ patch }) => test(patch))),
    );

  return {
    extend(api) {
      base = { ...api };
      const { invalidate, refresh, retry } = api;
      Object.assign(api, liveApi, {
        highlight,
        markStale: () => (api.status === "destroyed" ? destroyedErr() : liveApi.markStale()),
        refresh(o) {
          rereads();
          return refresh(o);
        },
        invalidate(reason) {
          rereads();
          return invalidate(reason);
        },
        retry() {
          if (!ctx.isLive() || (!failed && (certain || taken))) return retry();
          if (failed) void applyPending();
          else readNewer();
          return ok(undefined);
        },
      } satisfies Partial<GridApi<TRow>>);
    },
    observe(observer) {
      // It was not heard until now: every loaded row is read again.
      if (hasList()) open();
      else drop();
      publish();
      return {
        onPatches(patches) {
          if (!waits()) {
            observer.onPatches!(patches);
            return;
          }
          const others = patches.filter((patch) => !isSaved(patch));
          if (others.length > 0 || patches.length === 0) takeIn(others);
          patches.filter(isSaved).forEach(show);
        },
        onInvalidate(reason) {
          if (!waits()) {
            observer.onInvalidate!(reason);
            return;
          }
          selection.announced(undefined, true);
          certain = false;
          readAgain("invalidate");
          applyAnyway();
        },
      };
    },
    anchors: (rowId) => (movers.has(rowId!) ? false : mode === "defer" || undefined),
    whole: () => confirming || (taken !== undefined && !opening),
    page,
    stops,
    settled,
    doubtsRow: (rowId) =>
      waitsFor((patch) => !patch || ("rowId" in patch && patch.rowId === rowId)),
    doubtsCount: (rows) =>
      // A row with a new id is another one for the selection, but the count is of the list on screen.
      [waiting, taken].some((of) =>
        [...(of?.renamed.keys() ?? [])].some((rowId) => !rows || rows.has(rowId)),
      ) ||
      waitsFor((patch) =>
        rows
          ? patch?.kind === "row-delete" && rows.has(patch.rowId)
          : !patch || ctx.named(patch, true) !== undefined,
      ),
    async readIds(offset, size, max, read) {
      const unknown = err(gridError("adapter", "The rows changed meanwhile."));
      if (!certain || taken?.reread || taken?.log.length) return unknown;
      const log = waiting.log.map(({ patch, issued }) => ({
        issued,
        patch: { ...patch, row: patch.rowId } as StructuralPatch<string>,
      }));
      const { from, to } = toServer(log, offset, offset + size);
      const at = Math.max(0, from);
      const limit = Math.min(Math.max(1, to - from), max);
      const answer = await read({ kind: "offset", offset: at, limit });
      if (!answer.ok) return answer;
      const page = toList(log, at, answer.value, (id) => id);
      if (!page || page.at > offset) return unknown;
      return ok(
        page.items
          .slice(offset - page.at)
          .slice(0, size)
          .map((item) => (isMovedAway(item) ? item.movedAway : item)),
      );
    },
    reset(kind) {
      if (kind === "query") {
        // Rows kept for an undone query change do not have what waited.
        if (stateNow().stale) {
          selection.countsStale();
          fetch.outdateViews();
          open();
        } else drop();
      } else if (kind === "adapter-swap") drop();
      else if (kind === "refresh") bands = undefined;
      publish();
    },
    halt() {
      if (taken) {
        giveBack(taken);
        finish(aborted("The grid was stopped."));
      }
      tasks.cancelAll();
      cancelPublish = undefined;
      timed.forEach(endHighlight);
      publish();
    },
  };
};

/**
 * Makes live changes wait until the app shows them: `createGrid({ live: deferredLive() })`, or the
 * same option of `useGridApi`. `snapshot.live` says whether the list is out of date and how many
 * changes wait; `api.applyPending()` shows them. With `mode: "apply"` the grid starts with the usual
 * behaviour and can be switched (`api.setLiveMode`).
 */
export const deferredLive = (options: Partial<LiveOptions> = {}): LiveModel => {
  const all: LiveOptions = { mode: "defer", ...options };
  return { ...all, create: (deps) => create(all, deps) };
};
