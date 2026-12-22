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
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import type { Range } from "../adapter/query";
import type { BlockCacheCore } from "../fetch/block-cache";
import { isRestart } from "../fetch/flights";
import { countOf } from "../fetch/short-page";
import { encodePathKey, ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import type { GroupRow } from "../grouping/group-rows";
import { deepValueEquals } from "../grid/state-codec";
import type { StructuralPatch } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import type {
  DeferredLive,
  DeferredLiveDeps,
  DeferredPage,
  LiveModel,
  LiveOptions,
  LiveState,
  WaitingPatch,
} from "./live-model";
import type { LivePatch } from "./patch";
import {
  firstPlaceOf,
  growthOf,
  isMovedAway,
  toList,
  toServer,
  type LoggedChange,
} from "./position-log";

const DEFAULT_HIGHLIGHT = { className: "bmesh-row-changed", ttlMs: 8_000 };
/** Inserts, deletes and moves that are kept to place answers, also after `maxPending`. */
const MAX_LOG = 5_000;
/** Requests for one page while changes keep coming that it may or may not contain. */
const MAX_TRIES = 4;

type Applied = AdapterResult<{ readonly changedRowIds: readonly string[] }>;

const isPositional = <TRow>(patch: LivePatch<TRow>): patch is StructuralPatch<TRow> =>
  patch.kind === "row-insert" || patch.kind === "row-delete" || patch.kind === "row-move";

const sameRow = (a: unknown, b: unknown): boolean => {
  const before = a as Record<string, unknown>;
  const after = b as Record<string, unknown>;
  return [...Object.keys(before), ...Object.keys(after)].every((field) =>
    deepValueEquals(before[field], after[field]),
  );
};

/** Which of `values` are not part of a longest increasing run: the ones that changed their order. */
const outOfOrder = (values: readonly number[]): ReadonlySet<number> => {
  /** For each length, where the run of that length with the lowest end stops. */
  const ends: number[] = [];
  const before: number[] = [];
  values.forEach((value, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    before.push(ends[low - 1] ?? -1);
    ends[low] = i;
  });
  const out = new Set(values.keys());
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]!) out.delete(i);
  return out;
};

/**
 * How many moves of one push only follow from its other changes. An adapter that compares two
 * versions of its view sends a move for every row whose index changed, also when an insert above is
 * all that happened to it.
 */
const impliedMoves = <TRow>(patches: readonly LivePatch<TRow>[]): number => {
  const moves = patches
    .flatMap((patch) => (patch.kind === "row-move" ? [patch] : []))
    .sort((a, b) => a.fromIndex - b.fromIndex);
  const moved = outOfOrder(moves.map(({ toIndex }) => toIndex)).size;
  // Rows that all kept their order were moved by something else, or one by one.
  const alone = moved === 0 && !patches.some((p) => isPositional(p) && p.kind !== "row-move");
  return alone ? 0 : moves.length - moved;
};

/** What waits. */
interface Waiting<TRow> {
  /** Values and group rows, in order; a later change of the same cell replaces the earlier one. */
  readonly values: Map<string, { patch: LivePatch<TRow>; readonly issued: number }>;
  log: LoggedChange<TRow>[];
  /** Moves in the log that are no change of their own. */
  implied: number;
  /** Deleted rows: they leave the selection when the list without them is on screen. */
  readonly gone: Set<string>;
  /** The rows have to be read again to show what changed. */
  reread: "invalidate" | "marked" | undefined;
  since: number | undefined;
}
const nothing = <TRow>(): Waiting<TRow> => ({
  values: new Map(),
  log: [],
  implied: 0,
  gone: new Set(),
  reread: undefined,
  since: undefined,
});
interface Sizes {
  readonly values: { readonly size: number };
  readonly log: { readonly length: number };
}
const isEmpty = ({ values, log, reread }: Pick<Waiting<unknown>, "reread"> & Sizes): boolean =>
  values.size + log.length === 0 && reread === undefined;
const countIn = ({
  values,
  log,
  implied,
  reread,
}: Pick<Waiting<unknown>, "reread" | "implied"> & Sizes): number =>
  reread === "invalidate" ? 1 : values.size + log.length - implied;

const create = <TRow>(options: LiveOptions, deps: DeferredLiveDeps<TRow>): DeferredLive<TRow> => {
  const { ctx, fetch, query, store } = deps;
  const { getRowId } = ctx;
  const { changedHighlight = DEFAULT_HIGHLIGHT, maxPending = 5_000 } = options;
  const tasks = createTaskScope(ctx.scheduler);
  let mode = options.mode;
  let controlled = false;

  let waiting = nothing<TRow>();
  /** What a refresh, an `applyPending` or a newer list is reading; kept until it has landed. */
  let taken: Waiting<TRow> | undefined;
  /** False: the log does not lead from the list on screen to the one of the server any more. */
  let certain = true;
  /** Changes whenever the list on screen becomes another one: answers of before are not placed. */
  let frame = 0;
  /** The rows are being read as a newer list, because the user scrolled past the loaded ones. */
  let newer = false;
  let failed = false;
  /** The size of the list before that newer one, and the rows that it has more: they do not show. */
  let cap: number | undefined;
  let hidden = 0;
  /** When the first page of a view was asked for again with changes that came meanwhile in it. */
  let clearedAt = 0;
  /** The pinned rows of the view. They hold totals, so they change with the list only. */
  let bands: Pick<GetRowsResponse<TRow>, "pinnedTop" | "pinnedBottom"> | undefined;
  let bandsHeld = false;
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
  let published = stateNow();
  store.update((s) => ({ ...s, live: published }));
  let cancelPublish: (() => void) | undefined;
  const publish = (): void => {
    cancelPublish?.();
    cancelPublish = undefined;
    const next = stateNow();
    if (deepValueEquals(published, next)) return;
    published = next;
    store.update((s) => ({ ...s, live: next }));
  };
  /** At once when the list becomes stale; the count then follows once per frame. */
  const publishSoon = (): void => {
    waiting.since ??= Date.now();
    if (!published.stale) publish();
    else cancelPublish ??= tasks.frame(publish);
  };

  // ─── What waits ──────────────────────────────────────────────────────────────
  const wait = (patch: LivePatch<TRow>, issued = fetch.stamp(), to = waiting): void => {
    if (isPositional(patch)) {
      if (patch.kind === "row-delete") to.gone.add(patch.rowId);
      if (patch.kind === "row-insert") to.gone.delete(patch.rowId);
      if (to.log.length < MAX_LOG) {
        const row = patch.kind === "row-move" ? fetch.blockCache.row(patch.rowId) : undefined;
        to.log.push({ patch, issued, row });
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
      if (patch.rowCount !== undefined) certain = false;
      key = `/${patch.pathKey}`;
      const earlier = values.get(key)?.patch;
      if (earlier?.kind === patch.kind) next = { ...earlier, ...patch };
    } else {
      key = keyOf(patch.rowId, patch.kind === "cell-update" ? patch.field : "");
      const earlier = values.get(key)?.patch;
      if (patch.kind === "cell-update" && earlier?.kind === "cell-update") {
        next = { ...patch, previousValue: earlier.previousValue };
      } else if (patch.kind === "row-update" && earlier?.kind === "row-update") {
        next = { ...patch, previousRow: earlier.previousRow };
      }
    }
    values.delete(key);
    values.set(key, { patch: next, issued });
  };
  const keyOf = (rowId: string, field: string): string => `=${rowId}\u0000${field}`;
  const readAgain = (reason: "invalidate" | "marked"): void => {
    if (reason === "invalidate") waiting.values.clear();
    if (waiting.reread !== "invalidate") waiting.reread = reason;
    publishSoon();
  };
  /** The rows that these changes deleted are not in the list any more. */
  const forget = ({ gone }: Waiting<TRow>): void => {
    for (const rowId of gone) if (!waiting.gone.has(rowId)) deps.live.forgetRow(rowId);
  };
  /** `after` behind `before`, in one. */
  const join = (before: Waiting<TRow>, after: Waiting<TRow>): Waiting<TRow> => {
    for (const { patch, issued } of after.values.values()) wait(patch, issued, before);
    before.log.push(...after.log);
    before.implied += after.implied;
    for (const rowId of after.gone) before.gone.add(rowId);
    if (before.reread !== "invalidate") before.reread = after.reread ?? before.reread;
    before.since ??= after.since;
    return before;
  };
  /** The list on screen is about to become another one: moves what waits to `taken`. */
  const take = (): Waiting<TRow> => {
    taken = taken ? join(taken, waiting) : waiting;
    waiting = nothing();
    frame += 1;
    certain = true;
    failed = newer = bandsHeld = false;
    cap = undefined;
    hidden = 0;
    return taken;
  };
  /** What was being read did not come: it waits again, and the next try reads all of it. */
  const giveBack = (was: Waiting<TRow>): void => {
    waiting = join(was, waiting);
    taken = undefined;
    waiting.reread ??= "marked";
    certain = newer = false;
  };
  /** Nothing waits any more: the list is read from the start. */
  const drop = (): void => {
    forget(take());
    taken = undefined;
    bands = undefined;
    finish(err(gridError("aborted", "The rows are read again for another reason.")));
  };

  /** The blocks of the view, flat or grouped. */
  const blocksNow = (): Pick<BlockCacheCore<unknown>, "blocks" | "currentKey" | "locate"> =>
    query.isGrouped() ? deps.groups.tree().cache : fetch.blockCache;
  /** How many items the list of `scope` has on screen, when the server counts exactly. */
  const sizeOf = (scope: string): number | undefined => {
    if (ctx.adapter().capabilities.totalCount !== "exact") return undefined;
    const { groups } = deps;
    if (!query.isGrouped()) return fetch.totals().known;
    if (scope === "root") return groups.tree().countsOf(ROOT_PATH_KEY)?.childCount ?? undefined;
    // A group row that is out of date does not say how many children it has.
    const group = groups.isListed(scope as PathKey) ? groups.group(scope as PathKey) : undefined;
    const isLeaf = group?.path.length === groups.tree().getGroupBy().length;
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
    const { blockCache } = fetch;
    const queryKey = blockCache.currentKey();
    const copy = blockCache
      .locate(getRowId(row))
      .find(({ block }) => block.key.queryKey === queryKey);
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
    ask: Parameters<DeferredPage<TRow>["finish"]>[1],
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

  const page: DeferredLive<TRow>["page"] = (init, range, blockSize, o) => {
    if (mode !== "defer" && isEmpty(waiting) && !taken) return undefined;
    const { scope } = init;
    const flat = scope === "root" && !query.isGrouped();
    const offset = (init.block ?? 0) * blockSize;
    /** The app asked for the newest rows: they need not fit those on screen. */
    const refreshes = isRestart(init.reason) || taken !== undefined;
    const isFresh = (): boolean => !(query.isGrouped() ? deps.groups.hasRoot() : fetch.hasData());
    let tries = 1;
    let at = frame;
    let readAt = 0;
    let logged = 0;
    let place = { from: offset, to: offset + range.limit };
    const start = (): Range => {
      if ((isFresh() || (refreshes && !flat && scope === "root")) && waiting.log.length > 0) {
        // The answer has these changes, and there is no list to keep.
        forget(waiting);
        waiting.log = [];
        waiting.implied = 0;
        waiting.gone.clear();
        certain = true;
        clearedAt = fetch.stamp();
        publish();
      }
      at = frame;
      readAt = fetch.stamp();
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
      return err(gridError("aborted", "The answer does not fit the list on screen."));
    };

    const finishPage: DeferredPage<TRow>["finish"] = async (answer, ask) => {
      if (!answer.ok || at !== frame) return answer;
      const again = async (): Promise<GetRowsResult<TRow>> => {
        tries += 1;
        o.onStart?.();
        return finishPage(await ask(start()), ask);
      };
      // Without an up-to-date row on screen there is no list that it has to fit.
      const isReady = ({ state }: { readonly state: string }): boolean => state === "ready";
      const scoped = blocksNow().blocks(init.queryKey, scope as "root");
      const reread = refreshes || !(scope === "root" ? scoped : [{ state: "ready" }]).some(isReady);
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
          if (!more.ok || at !== frame) return more;
          if (countOf(more.value) !== count) return tries < MAX_TRIES ? again() : refuse();
          if (more.value.kind !== "flat" || more.value.rows.length === 0) break;
          rows = [...rows, ...more.value.rows];
          const { nextCursor: _, ...head } = value;
          value = { ...head, ...more.value, rows };
        }
      }

      // Changes that came while the answer did may be in it or not.
      const late = waiting.log.slice(flat ? logged : waiting.log.length);
      const exact = known !== undefined && count !== undefined;
      const size = (known ?? 0) + hidden;
      const growth = growthOf(log);
      const fits = (n: number): boolean => count === size + growth + growthOf(late.slice(0, n));
      const touches = late.some((change) => firstPlaceOf(change) < place.to);
      const sure = !touches || (!reread && exact && fits(0) && !late.some((_, i) => fits(i + 1)));
      if (readAt < clearedAt || (late.length > 0 && (reread || !sure))) {
        if (tries < MAX_TRIES) return again();
        if (!reread) return refuse();
        lose();
      }
      if (!reread && exact && ![undefined, ...late].some((_, i) => fits(i))) return refuse();

      // The page as the list has it.
      if (logged > 0) {
        const list = toList(log, place.from, rows, getRowId);
        const items = list?.items.slice(Math.max(0, offset - list.at)).slice(0, range.limit);
        if (!list || !items || list.at > offset) {
          if (!reread) return refuse();
          lose();
        } else {
          const own: TRow[] = [];
          for (const item of items) {
            if (!isMovedAway(item)) {
              own.push(item);
              continue;
            }
            const row = await findMoved(log, item.movedAway, range, ask);
            if (at !== frame) return answer;
            if (row === undefined) return refuse();
            own.push(row);
          }
          rows = own;
        }
      }
      let shown = count;
      if (
        exact ||
        (reread && count !== undefined && ctx.adapter().capabilities.totalCount === "exact")
      ) {
        shown = exact && !reread ? known : count! - growth;
        if (newer && flat) {
          cap ??= known;
          hidden = Math.max(0, shown - (cap ?? shown));
          shown -= hidden;
        }
        if (value.kind === "flat") rows = rows.slice(0, Math.max(0, shown - offset));
      } else if (waiting.log.length > 0) shown = undefined; // an estimate of another list

      // Loaded rows show once, and none of them is past the end.
      if (!reread) {
        const { queryKey } = init;
        const ids =
          value.kind === "flat"
            ? rows.map(getRowId)
            : value.groups.map(
                ({ path }) =>
                  `\u0000group:${encodePathKey(path.map((p) => ({ field: String(p.field), value: p.key })))}`,
              );
        const blocks = blocksNow();
        const isOther = ({ block }: ReturnType<typeof blocks.locate>[number]): boolean =>
          block.state === "ready" && block.key.queryKey === queryKey;
        const short = !exact && ids.length < range.limit && value.nextCursor === undefined;
        const past = offset + ids.length;
        if (
          ids.some((id) => blocks.locate(id).some(isOther)) ||
          (short &&
            blocks
              .blocks(queryKey, scope as "root")
              .some(
                ({ state, key, rows: own }) =>
                  state === "ready" && own.length > 0 && key.blockIndex * blockSize >= past,
              ))
        ) {
          return refuse();
        }
      }

      const keeps = flat && !refreshes && init.reason.kind === "window";
      const { pinnedTop, pinnedBottom, totalCount: _, ...rest } = value;
      const own = { ...(pinnedTop && { pinnedTop }), ...(pinnedBottom && { pinnedBottom }) };
      if (bands && !reread && !isEmpty(waiting)) {
        bandsHeld ||= !deepValueEquals(bands, own);
      } else if (scope === "root") bands = own;
      const total = value.kind === "flat" ? shown : value.totalCount;
      return ok({
        ...rest,
        ...(scope === "root" ? bands : own),
        ...(total !== undefined && { totalCount: total }),
        ...(value.kind === "flat"
          ? {
              rows: rows.map((row) => {
                const own = asInList(row, readAt);
                return keeps ? asLoaded(own) : own;
              }),
            }
          : { groups: value.groups.map((group) => groupInList(group, readAt)) }),
      } as GetRowsResponse<TRow>);
    };
    return { start, finish: finishPage };
  };

  const stops: DeferredLive<TRow>["stops"] = (isBlank) => {
    if (certain || taken) return false;
    if (isBlank()) readNewer();
    return true;
  };
  const readNewer = (): void => {
    take();
    newer = true;
    fetch.refresh("revalidate", { kind: "invalidate", source: "row", detail: "newer-list" });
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
    const now = deps.rows.getLoadedRows().map((row) => ({ rowId: getRowId(row), row }));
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

  let complete: (() => Applied) | undefined;
  const applyPending = (): Promise<Applied> => {
    if (running) return running.promise;
    if (!ctx.isLive()) {
      return Promise.resolve(
        err(gridError("lifecycle", "applyPending needs a grid that is running.")),
      );
    }
    if (!stateNow().stale) return Promise.resolve(ok({ changedRowIds: [] }));
    const before = new Map(deps.rows.getLoadedRows().map((row) => [getRowId(row), row]));
    const added = new Set<string>();
    const moved = new Set<string>();
    for (const { patch } of waiting.log) {
      if (patch.kind !== "row-delete") {
        (patch.kind === "row-move" ? moved : added).add(patch.rowId);
      }
    }
    const grouped = query.isGrouped();
    const inPlace = certain && !taken && !grouped;
    const all: readonly WaitingPatch<TRow>[] = [...waiting.values.values(), ...waiting.log].sort(
      (a, b) => a.issued - b.issued,
    );
    const again =
      !!taken ||
      waiting.reread !== undefined ||
      bandsHeld ||
      (grouped ? all.some(({ patch }) => patch.kind !== "group-update") : !certain);
    const now = take();
    if (inPlace || !again) {
      deps.live.apply(all);
      now.values.clear();
      now.log = [];
      now.implied = 0;
      now.gone.clear();
      // It is still stale until the rest has landed.
      if (again) now.reread ??= "marked";
    }
    complete = () => {
      complete = undefined;
      const changedRowIds = changes(before, added, moved);
      if (changedHighlight && changedRowIds.length > 0) {
        highlight(changedRowIds, changedHighlight.className, changedHighlight);
      }
      return ok({ changedRowIds });
    };
    if (!again) {
      taken = undefined;
      publish();
      return Promise.resolve(complete());
    }
    let end!: (result: Applied) => void;
    const promise = new Promise<Applied>((resolve) => (end = resolve));
    running = { promise, end };
    fetch.refresh("revalidate", { kind: "apply-pending" });
    publish();
    return promise;
  };

  /**
   * The server changed between two pages of one refresh: a row is in both, and one of its places
   * would load for ever. The list is read again, but not without end from a server that never rests.
   */
  let mended = 0;
  const mend = (): void => {
    const blocks = blocksNow();
    const queryKey = blocks.currentKey();
    if (!certain) {
      // Detail rows shift the places of the rows, so a plan can take a gap on screen for overscan.
      const { rows, rowsStartIndex, viewport } = store.getSnapshot();
      const first = Math.floor(viewport.scrollTop / viewport.rowHeight) - rowsStartIndex;
      const last = first + Math.ceil(viewport.containerHeight / viewport.rowHeight);
      const hasGap = rows
        .slice(Math.max(0, first), last)
        .some((row) => row.kind === "placeholder" && row.state === "loading");
      const isAsking = blocks.blocks(queryKey ?? "").some(({ state }) => state === "loading");
      if (hasGap && !isAsking && !failed) readNewer();
      return;
    }
    const isTorn = store
      .getSnapshot()
      .rowIdByIndex.some(
        (rowId) =>
          blocks
            .locate(rowId)
            .filter(({ block }) => block.state === "ready" && block.key.queryKey === queryKey)
            .length > 1,
      );
    if (!isTorn) mended = 0;
    else if (mended < MAX_TRIES) {
      mended += 1;
      readAgain("marked");
      readNewer();
    }
  };
  const settled = (): void => {
    if (!taken) {
      if (mode === "defer") mend();
      return;
    }
    const error = fetchError();
    const was = taken;
    if (error) {
      giveBack(was);
      failed = true;
      finish(err(error));
      publish();
      return;
    }
    taken = undefined;
    forget(was);
    if (newer) {
      // The user sees newer rows, but the app has not applied anything.
      waiting.reread ??= was.reread ?? "marked";
      waiting.since = was.since;
      newer = false;
    }
    const result = complete?.() ?? ok({ changedRowIds: [] });
    publish();
    finish(result);
    // The mode changed meanwhile: nothing waits in `apply` mode.
    if (mode === "defer") mend();
    else if (waiting.values.size + waiting.log.length > 0) void applyPending();
  };
  /** A refresh leaves no old error behind, so one that is there now is its own, on screen or not. */
  const fetchError = (): GridError | undefined => {
    const { queryState } = store.getSnapshot();
    if (queryState.kind === "error") return queryState.error;
    const blocks = blocksNow();
    return blocks.blocks(blocks.currentKey() ?? "").find(({ error }) => error)?.error;
  };

  // ─── Highlights with an end ──────────────────────────────────────────────────
  const timed = new Map<string, Map<string, object>>();
  const highlight: DeferredLive<TRow>["api"]["highlight"] = (rowIds, className, o) => {
    const own = timed.get(className) ?? new Map<string, object>();
    timed.set(className, own);
    for (const rowId of rowIds) own.delete(rowId);
    deps.marks.highlight(rowIds, className);
    if (o?.ttlMs === undefined) return;
    const turn = {};
    for (const rowId of rowIds) own.set(rowId, turn);
    tasks.after(o.ttlMs, () => {
      const over = rowIds.filter((rowId) => own.get(rowId) === turn && own.delete(rowId));
      if (over.length > 0) deps.marks.clearHighlight(className, over);
    });
  };

  return {
    api: {
      highlight,
      applyPending,
      markStale: () => readAgain("marked"),
      setLiveMode(next, byOption = false) {
        controlled ||= byOption;
        if (next === mode) return ok(undefined);
        if (controlled && !byOption) {
          const message = '"live" is controlled by the useGridApi option; change its mode there.';
          return err({ ...gridError("validation", message), code: "controlled-option" });
        }
        if (next === "defer") deps.live.flushNow();
        mode = next;
        publish();
        if (next === "apply") void applyPending();
        return ok(undefined);
      },
    },
    active: () => mode === "defer",
    page,
    stops,
    settled,
    patches(list) {
      // In `apply` mode only behind what still waits: an older value must not come after a newer one.
      if (mode === "apply" && !running && isEmpty(waiting)) return false;
      for (const patch of list) wait(patch);
      waiting.implied += impliedMoves(list);
      const { values, log } = waiting;
      if (waiting.reread !== "invalidate" && values.size + log.length > maxPending) {
        ctx.events.diagnostic.emit({
          kind: "patch-queue-overwhelmed",
          details: {
            rawCount: values.size + log.length,
            coalescedCount: values.size + log.length,
            structuralCount: log.length,
          },
        });
        readAgain("invalidate");
      } else if (!isEmpty(waiting)) publishSoon();
      return true;
    },
    invalidated() {
      if (mode === "apply" && !running) return false;
      certain = false;
      readAgain("invalidate");
      return true;
    },
    rereads() {
      if (!isEmpty(waiting) || taken) take();
      frame += 1;
    },
    retry() {
      if (failed) void applyPending();
      else if (!certain && !taken) readNewer();
      else return false;
      return true;
    },
    reset(kind) {
      if (kind === "query") {
        // Rows kept for an undone query change do not have what waited.
        if (stateNow().stale) fetch.outdateViews();
        drop();
      } else if (kind === "adapter-swap") drop();
      else if (kind === "refresh") bands = undefined;
      publish();
    },
    start() {
      // An adapter that sends patches was not heard: every loaded row is read again.
      if (!ctx.adapter().subscribe) return;
      drop();
      publish();
    },
    halt() {
      if (taken) {
        giveBack(taken);
        finish(err(gridError("aborted", "The grid was stopped.")));
      }
      tasks.cancelAll();
      cancelPublish = undefined;
      for (const [className, own] of timed) {
        if (own.size > 0) deps.marks.clearHighlight(className, [...own.keys()]);
      }
      timed.clear();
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
