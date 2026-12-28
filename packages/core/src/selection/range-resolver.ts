/**
 * Shift-range (master plan §7.5, §8.4.4, D-12): the rows between two rows on display, loaded or not.
 *
 * What is on display is read at the gesture, in one step; only its gaps are asked for. An answer about
 * a gap counts only when it can be nothing else than what was there at the gesture (DV-05-34): the
 * list may have changed on the way, and a row that the user did not cover must never be selected.
 *
 * Functions, not `GridApi` methods, like the others of the selection: a grid that does not import them
 * does not bundle them (DV-05-6).
 */
import { gridError, invalid, ok, type AdapterResult, type GridError } from "../adapter/errors";
import { countOf, itemsOf } from "../fetch/short-page";
import type { GridApi } from "../grid/grid-api";
import { scopedGroupQuery } from "../grid/group-scope";
import type { GroupRow } from "../grouping/group-rows";
import { ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import type { OffsetRange } from "../adapter/query";
import type { ReadIds } from "../live/live-model";
import type { SelectionIdRef } from "./sel";
import {
  noSelectionError,
  peekSelectionHost,
  rowsChanged,
  selectionHostOf,
  type RangeRun,
  type SelectionHost,
} from "./selection-host";

/** One end of a range: a data row, its group (`""` in a flat view) and its server offset in it. */
export interface RangeEndpoint {
  readonly rowId: string;
  readonly scope: PathKey;
  readonly offset: number;
  /** The canonical query it was read under: under any other the endpoint is stale. */
  readonly queryKey: string;
}

export interface ResolveRangeOptions {
  /** The most rows of a range; the ones nearest to the anchor stay. Default 1,000. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/**
 * Why a range is shorter than what is between its ends: `limit`, or `unloaded` when the adapter cannot
 * read the rows from there on (a gap of a cursor view, INV-23).
 */
export type RangeCapReason = "limit" | "unloaded";

export type RangeResult =
  | {
      readonly status: "ok";
      /** In display order. */
      readonly ids: readonly SelectionIdRef[];
      readonly count: number;
      readonly capped: boolean;
      readonly reason?: RangeCapReason;
    }
  /** The query changed since the anchor, or its row is not on display any more. */
  | { readonly status: "stale-anchor" }
  | { readonly status: "error"; readonly error: GridError };

/** Requests that one read of a range may take; it ends before the gap that needs more. */
const MAX_REQUESTS = 100;

/** Slots of one list that are not loaded: rows of a group, or groups. */
interface Gap<TRow> {
  readonly scope: PathKey;
  /** Whose children they are; undefined for the root. */
  readonly group: GroupRow<TRow> | undefined;
  readonly groups: boolean;
  from: number;
  /** Undefined: all children of a group that nobody counted. */
  size: number | undefined;
  /** What is loaded right before and right after it. */
  before?: string | undefined;
  after?: string | undefined;
  /** The limit ends the range inside it. */
  cut?: boolean;
  /**
   * Then: the row that the range was made on, or the size of the list when that row is in another one.
   * It is still in its place unless something came or went before it.
   */
  far?: string | number | null | undefined;
}
/** A place in a list on display. */
interface Slot {
  readonly scope: PathKey;
  readonly offset: number;
  /** A row id, or the path key of a group; undefined when it is not loaded. */
  readonly id?: string | undefined;
  readonly groups?: boolean;
  readonly counted?: boolean;
}
type Part<TRow> = SelectionIdRef | Gap<TRow>;
/** What is between the ends, from the anchor on. */
interface Walk<TRow> {
  readonly parts: readonly Part<TRow>[];
  readonly up: boolean;
  readonly capped: RangeCapReason | undefined;
}

const STALE = { status: "stale-anchor" } as const;
const failed = (error: GridError) => ({ status: "error", error }) as const;
/** Stands for the rest of a range that cannot be read. */
const CUT: SelectionIdRef = { id: "", parent: null };

/**
 * An end of a range that is one of the rows on top (`keepOnTop()`): they stand before the first row of the
 * list, the last one at -1. Not at their own place in it, which is left out on screen.
 */
const topEndpoint = <TRow>(
  api: GridApi<TRow>,
  host: SelectionHost<TRow>,
  rowId = "",
): RangeEndpoint | undefined => {
  const tops = api.getKeepOnTopIds?.() ?? [];
  const at = tops.indexOf(rowId);
  return at < 0
    ? undefined
    : { rowId, scope: ROOT_PATH_KEY, offset: at - tops.length, queryKey: host.query.rowKey() };
};

/** Reads the display between the two ends; undefined when one of them is not on it. */
const walk = <TRow>(
  { fetch, groupTree, query, slotOf }: SelectionHost<TRow>,
  anchor: RangeEndpoint,
  focus: RangeEndpoint,
  limit: number,
  tops: readonly string[],
): Walk<TRow> | undefined => {
  const tree = groupTree.tree();
  const grouped = query.isGrouped();
  const slotAt = (i: number): Slot | undefined => {
    if (!grouped) {
      if (i < 0) return { scope: ROOT_PATH_KEY, offset: i, id: tops[i + tops.length] };
      const block = fetch.cache.blocks().find((b) => b.start <= i && i < b.start + b.ids.length);
      const id = block?.ids[i - block.start];
      // A row shows once: an older copy of it is a slot to be read again.
      const shown = id !== undefined && slotOf(id)?.offset === i;
      return { scope: ROOT_PATH_KEY, offset: i, id: shown ? id : undefined };
    }
    const at = tree.locate(i);
    // Rows under a row are not rows of the query (D-25).
    if (!at || (at.kind === "row" && at.childIndex > 0)) return undefined;
    const scope = at.scope === "root" ? ROOT_PATH_KEY : (at.scope as PathKey);
    const { offset = 0 } = at;
    if (at.kind === "row") return { scope, offset, id: at.rowId };
    if (at.kind === "group") return { scope, offset, id: at.pathKey, groups: true };
    return at.kind === "placeholder" && !at.isGroup
      ? { scope, offset, counted: tree.countsOf(scope)?.rowCount !== null }
      : { scope, offset, groups: true, counted: at.offset !== undefined };
  };
  const indexOf = ({ scope, offset }: RangeEndpoint) =>
    grouped ? tree.displayIndexOf(scope, offset) : offset;
  const start = indexOf(anchor);
  const end = indexOf(focus);
  if (start === undefined || end === undefined || slotAt(end)?.id !== focus.rowId) return undefined;
  if (start < -tops.length) return undefined; // it is not on top any more
  const first = slotAt(start)!;
  if (first.id !== undefined && first.id !== anchor.rowId) return undefined;

  const up = end < start;
  const parts: Part<TRow>[] = [];
  /** The last loaded slot of each list. */
  const last = new Map<PathKey, Slot>();
  let gap: Gap<TRow> | undefined;
  const open = ({ scope, offset, groups = false, counted = true }: Slot, size: number): void => {
    const near = last.get(scope);
    gap = {
      scope,
      group: groupTree.group(scope),
      groups,
      from: offset,
      size: counted ? size : undefined,
      before: near?.offset === offset - 1 ? near.id : undefined,
      after: near?.offset === offset + size ? near.id : undefined,
    };
    parts.push(gap);
  };
  let room = limit;
  for (let i = start; ; i += up ? -1 : 1) {
    const slot = i === start ? { ...first, id: anchor.rowId } : slotAt(i);
    const same = gap !== undefined && gap.scope === slot?.scope;
    // The place of a row on top marks the end of a gap, and adds nothing.
    const isLeftOut = i >= 0 && slot?.id !== undefined && tops.includes(slot.id);
    if (slot && !isLeftOut && !(slot.groups && slot.id !== undefined)) {
      if (room === 0) {
        if (same) {
          gap!.cut = true;
          gap!.far = slot.scope === focus.scope ? focus.rowId : tree.countsOf(slot.scope)?.rowCount;
        }
        return { parts, up, capped: "limit" };
      }
      if (!slot.groups) room -= 1;
    }
    if (slot?.id !== undefined) {
      if (same) gap![up ? "before" : "after"] = slot.id;
      gap = undefined;
      last.set(slot.scope, slot);
      if (!slot.groups && !isLeftOut) parts.push({ id: slot.id, parent: slot.scope });
      // An anchor that is not loaded any more is read together with what comes next to it.
      if (i === start && first.id === undefined) {
        open({ ...slot, offset: slot.offset + (up ? 0 : 1) }, 0);
      }
    } else if (slot && same) {
      // A group that is not loaded may take several slots at one place.
      if (gap!.size !== undefined) {
        const to = Math.max(gap!.from + gap!.size, slot.offset + 1);
        gap!.from = Math.min(gap!.from, slot.offset);
        gap!.size = to - gap!.from;
      }
    } else if (slot) {
      open(slot, 1);
    }
    if (i === end) return { parts, up, capped: undefined };
  }
};

/** The answer of a range, once every part is known. */
const finish = <TRow>(
  refs: readonly SelectionIdRef[],
  { capped, up }: Walk<TRow>,
  { gone }: RangeRun<TRow>,
  limit: number,
): RangeResult => {
  const isCut = refs.at(-1) === CUT;
  const all = isCut ? refs.slice(0, -1) : refs;
  const reason =
    all.length > limit ? "limit" : isCut ? (all.length < limit ? "unloaded" : "limit") : capped;
  const ids = all.slice(0, limit).filter(({ id }) => !gone.has(id));
  if (up) ids.reverse();
  return {
    status: "ok",
    ids,
    count: ids.length,
    capped: reason !== undefined,
    ...(reason && { reason }),
  };
};

/**
 * Reads the gaps, twice at most (DV-05-34). The answers count when each gap has the rows around it
 * that it had, no more items than it had, no item twice or shown somewhere else, and none that a live
 * patch named since the gesture. Deleted rows are left out later.
 */
const readGaps = async <TRow>(
  host: SelectionHost<TRow>,
  run: RangeRun<TRow>,
  found: Walk<TRow>,
  anchorId: string,
  limit: number,
  tops: readonly string[],
): Promise<RangeResult> => {
  const { ctx, fetch, groupTree, query, slotOf } = host;
  const { up } = found;
  const adapter = ctx.adapter();
  const { maxPageSize = Infinity, pagination, totalCount } = adapter.capabilities;
  const levels = query.committed().groupBy?.length ?? 0;
  const idsOnly = levels === 0 && adapter.getRowIds !== undefined;
  const childOf = groupTree.child();
  /** A group, or a row: then `pathKey` is its id. */
  type Item = Partial<ReturnType<typeof childOf>> & { readonly pathKey: PathKey };
  const wasLoaded = slotOf(anchorId) !== undefined;
  let requests: number;
  let usable: boolean;

  /**
   * `count` items of a list from `offset`, or fewer where it ends. Each page starts with the last item
   * of the one before: when it does not, rows have moved over the boundary, and one may be missing.
   */
  const page = async (gap: Gap<TRow>, offset: number, count: number): Promise<Item[]> => {
    const items: Item[] = [];
    for (let done = false; !done && items.length < count;) {
      const again = items.length > 0 && maxPageSize > 1 ? 1 : 0;
      const at = offset + items.length - again;
      const size = Math.min(count - items.length + again, maxPageSize);
      const answer = await fetch.aux(
        "resolve-range",
        "interactive",
        run.signal,
        async (signal, reason): Promise<AdapterResult<readonly unknown[]>> => {
          const since = host.now();
          const read = async (range: OffsetRange): Promise<AdapterResult<readonly unknown[]>> => {
            const { group } = gap;
            if (idsOnly) return adapter.getRowIds!({ query: query.toQuery(range), range, signal });
            const native = group && adapter.getGroupChildren;
            const child =
              group && !native ? scopedGroupQuery(query, group, range, host.ctx) : undefined;
            if (child && !child.ok) return child;
            const rowQuery = child?.value ?? query.toQuery(range);
            const got = await (native
              ? adapter.getGroupChildren!({
                  query: rowQuery,
                  path: group.path,
                  range,
                  signal,
                  reason,
                })
              : adapter.getRows(rowQuery, { signal, reason }));
            if (!got.ok) return got;
            const response = got.value;
            if ((response.kind === "grouped") !== gap.groups) {
              return invalid(`Adapter returned a ${response.kind} response.`);
            }
            done =
              totalCount === "exact" &&
              range.offset + itemsOf(response).length >= countOf(response)!;
            if (response.kind === "grouped") return ok(response.groups);
            run.rows.push([response.rows, since]);
            return ok(response.rows.map(ctx.getRowId));
          };
          // While inserts, deletes and moves wait, the server has the rows somewhere else.
          return (
            ctx.deferred?.readIds(at, size, maxPageSize, read as ReadIds) ??
            read({ kind: "offset", offset: at, limit: size })
          );
        },
      );
      if (!answer.ok) {
        run.end(answer.error);
        break;
      }
      const got = answer.value.map((item): Item =>
        gap.groups ? childOf(gap.group, item as GroupRow<TRow>) : { pathKey: item as PathKey },
      );
      if (again && got[0]?.pathKey !== items.at(-1)!.pathKey) {
        usable = false;
        break;
      }
      for (const item of got.slice(again)) items.push(item);
      done ||= got.length <= again;
    }
    return items;
  };

  /** The items of a gap, from the first one; clears `usable` when they may be others than it had. */
  const itemsIn = async (gap: Gap<TRow>): Promise<Item[]> => {
    const { scope, groups, size = limit, before, after, cut, far } = gap;
    /** Where a row around it is now: live patches and answers may have moved it. */
    const place = (id: string | undefined): number | undefined => {
      const at = id === undefined ? undefined : slotOf(id);
      return at?.scope === scope ? at.offset : undefined;
    };
    const head = before === undefined ? 0 : 1;
    const lo = place(before);
    const hi = place(after);
    const from =
      lo !== undefined ? lo + 1 : hi === undefined ? gap.from : head || cut ? hi - size : 0;
    const count = hi === undefined ? size : hi - from;
    if (count < 0 || from < head) {
      usable = false;
      return [];
    }
    // One more at an end that no loaded row marks: the list may have grown. On the way up that is the end
    // of the list, also when the limit cuts the range.
    const more = cut && !up && after === undefined ? 0 : 1;
    const got = await page(gap, from - head, head + count + more);
    if (cut && !up && !groups) {
      // No loaded row marks where it stops: a row that came would push another one out unseen.
      const isRow = typeof far === "string";
      const end_ = isRow ? place(far) : far;
      const tail = typeof end_ === "number" ? await page(gap, end_ - 1, 2) : [];
      usable &&= tail.length === (isRow ? 2 : 1) && (!isRow || tail[1]!.pathKey === far);
    }
    const isElsewhere = (id: string): boolean => {
      const at = slotOf(id);
      return (
        at !== undefined &&
        (at.scope !== scope ||
          at.offset <= (place(before) ?? -1) ||
          at.offset >= (place(after) ?? Infinity))
      );
    };
    // The rows around it are looked for in the answer: a deleted row above has moved them.
    const at = (id: string | undefined, otherwise: number): number =>
      id === undefined ? otherwise : got.findIndex((item) => item.pathKey === id);
    const start = at(before, -1);
    const end = at(after, got.length);
    const inside = got.slice(start + 1, Math.max(0, end));
    const missing = size - inside.length;
    const deleted = [...run.gone.values()].filter(Boolean).length;
    usable &&=
      start >= head - 1 &&
      end >= 0 &&
      (gap.size === undefined ||
        missing === 0 ||
        (!cut && !run.moved && missing > 0 && missing <= deleted)) &&
      (groups || inside.every(({ pathKey: id }) => !run.heard.get(id) && !isElsewhere(id)));
    return inside;
  };

  const read = async (gap: Gap<TRow>): Promise<readonly SelectionIdRef[]> => {
    const { scope, size } = gap;
    requests += Math.ceil((size ?? limit) / (maxPageSize - 1 || 1)) || 1;
    if ((pagination === "cursor" && !idsOnly) || requests > MAX_REQUESTS) return [CUT];
    const items = await itemsIn(gap);
    // Its end is out of reach, and the range comes from there.
    if (size === undefined && up && items.length > limit) return [CUT];
    if (up) items.reverse();
    if (!gap.groups) {
      return items.flatMap(({ pathKey: id }) => (tops.includes(id) ? [] : [{ id, parent: scope }]));
    }
    const inside: Part<TRow>[] = [];
    let room = limit;
    for (const item of items) {
      const { rowCount, childCount, level } = item.group!;
      if (!item.open || rowCount === 0) continue;
      if (room <= 0) {
        inside.push(CUT);
        break;
      }
      room -= rowCount ?? 1;
      const groups = level + 1 < levels;
      inside.push({
        scope: item.pathKey,
        group: item.group,
        groups,
        from: 0,
        size: (groups ? childCount : rowCount) ?? undefined,
      });
    }
    return readAll(inside);
  };
  /** Up to the first part that cannot be read. */
  const readAll = async (parts: readonly Part<TRow>[]): Promise<readonly SelectionIdRef[]> => {
    const all = (await Promise.all(parts.map((p) => ("id" in p ? [p] : read(p))))).flat();
    const end = all.indexOf(CUT);
    return end < 0 ? all : all.slice(0, end + 1);
  };

  for (let again = false; !run.error; again = true) {
    requests = 0;
    usable = true;
    run.rows.length = 0;
    const refs = await readAll(found.parts);
    if (usable && new Set(refs.map((ref) => ref.id)).size === refs.length) {
      return finish(refs, found, run, limit);
    }
    if (again) break;
  }
  // An anchor that was not loaded may have been somewhere else all along.
  return wasLoaded || slotOf(anchorId) ? failed(rowsChanged()) : STALE;
};

/** The rows between the ends: at once when they are loaded. */
const resolve = <TRow>(
  host: SelectionHost<TRow>,
  run: RangeRun<TRow>,
  anchor: RangeEndpoint,
  focus: RangeEndpoint,
  limit: number,
  tops: readonly string[] = [],
): RangeResult | Promise<RangeResult> => {
  if (run.error) return failed(run.error);
  const key = host.query.rowKey();
  const found =
    anchor.queryKey === key && focus.queryKey === key
      ? walk(host, anchor, focus, limit, tops)
      : undefined;
  if (!found) return STALE;
  if (found.parts.every((part) => "id" in part)) return finish(found.parts, found, run, limit);
  const guard = host.guard("resolveRange");
  if (guard && !guard.ok) return failed(guard.error);
  run.wait();
  return Promise.race([
    readGaps(host, run, found, anchor.rowId, limit, tops).catch((reason: unknown) =>
      run.end(gridError("adapter", String(reason), reason)),
    ),
    // An adapter may never answer, not even to an abort.
    new Promise<void>((given) => run.signal.addEventListener("abort", () => given())),
  ]).then((result) => (result && !run.error ? result : failed(run.error!)));
};

/** Where a data row of the grid is, for {@link resolveRange}; undefined when it is not loaded. */
export const rangeEndpoint = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
): RangeEndpoint | undefined => {
  const host = peekSelectionHost(api);
  return host && (topEndpoint(api, host, rowId) ?? host.endpoint(rowId));
};

/**
 * The data rows from `anchor` to `focus`, both included, in display order (master plan §7.5). Rows
 * that are not loaded are asked for by id; group headers, collapsed groups and rows under a row add
 * nothing. Selects nothing: `selectRange` does. A change of the query, `stop()` and `destroy()` give it
 * up (an `aborted` error).
 */
export const resolveRange = async <TRow>(
  api: GridApi<TRow>,
  anchor: RangeEndpoint,
  focus: RangeEndpoint,
  options: ResolveRangeOptions = {},
): Promise<RangeResult> => {
  const host = selectionHostOf(api, "resolveRange");
  const tops = api.getKeepOnTopIds?.();
  return host.ok ? resolveOn(host.value, anchor, focus, options, tops) : failed(host.error);
};

/** @internal The same for a host that says itself which rows are loaded. */
export const resolveOn = async <TRow>(
  host: SelectionHost<TRow>,
  anchor: RangeEndpoint,
  focus: RangeEndpoint,
  { limit = 1000, signal }: ResolveRangeOptions = {},
  tops?: readonly string[],
): Promise<RangeResult> => {
  const run = host.startRange(false, signal);
  const result = await resolve(host, run, anchor, focus, limit, tops);
  run.end();
  return result;
};

/**
 * Shift+click, Shift+Space and Shift+Enter (master plan §8.4.4): selects from the anchor (the last row
 * that was toggled) to `rowId`, as `SelectionPolicy.rangeMode` says. Rows that are loaded are selected
 * before it returns; otherwise `snapshot.rangeResolving` is set until the rest is known. Without an
 * anchor that is still on display it is a click on that row alone. `events.rangeSelect` tells the end
 * of it, unless something newer took its place or `cancelRange` gave it up.
 */
export const selectRange = async <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  { limit = 1000, signal }: ResolveRangeOptions = {},
): Promise<RangeResult> => {
  const host = peekSelectionHost(api);
  if (!host) {
    api.selectRows([rowId]); // says once that there is no selection
    return failed(noSelectionError());
  }
  const toggles = api.getSelectionPolicy().rangeMode === "toggle-to-target";
  const on = !toggles || !api.isRowSelected(rowId);
  if (host.isDestroyed()) {
    return failed(gridError("lifecycle", "Grid has been destroyed."));
  }
  const run = host.startRange(true, signal);
  const anchor = topEndpoint(api, host, api.getSnapshot().selectionAnchorId) ?? host.anchor();
  const focus = rangeEndpoint(api, rowId);
  const tops = api.getKeepOnTopIds?.();
  const found = anchor && focus ? resolve(host, run, anchor, focus, limit, tops) : STALE;
  let result = found instanceof Promise ? await found : found;
  // Given up in the moment between the last answer and now.
  if (run.error) result = failed(run.error);
  if (result.status === "error") run.end();
  else if (result.status === "ok") run.select(result.ids, on, anchor!, toggles ? rowId : undefined);
  else run.select([{ id: rowId, parent: null }], on, undefined, rowId);
  if (result.status !== "error" || result.error.kind !== "aborted") {
    host.ctx.events.rangeSelect.emit({ rowId, result });
  }
  return result;
};

/** Gives up the range that the last `selectRange` is still reading; Escape does it. */
export const cancelRange = <TRow>(api: GridApi<TRow>): void =>
  peekSelectionHost(api)?.cancelRange();
