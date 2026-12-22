/**
 * Deferred live mode (master plan §7.14, §8.9, D-21): live changes wait until the app shows them.
 *
 * Order. Requests and patches share one numbering (D-P3-23). A patch that waits keeps the number it
 * got when it came, a request the one it got when it reached the adapter:
 *
 * - A value patch is applied to a row unless a request with a higher number brought it: that answer
 *   has the change already, or a later one.
 * - Inserts, deletes and moves are applied in place, in order. When an answer landed since they
 *   came, the rows are read again as well, because nothing tells which of them it contained.
 * - Whatever reads everything again (refresh, reset, invalidate, a query change, start, another
 *   adapter) replaces what waits.
 *
 * Meanwhile the list keeps its own positions. A request made for a scroll asks for the place where
 * the server has those rows now (`offset`). An answer that still contradicts the rows on screen
 * marks the list stale; it moves none of them.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { Flight } from "../fetch/flights";
import { deepValueEquals } from "../grid/state-codec";
import type { StructuralPatch } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import type {
  DeferredLive,
  DeferredLiveDeps,
  LiveModel,
  LiveOptions,
  LiveState,
  PatchAge,
} from "./live-model";
import type { LivePatch } from "./patch";

const DEFAULT_HIGHLIGHT = { className: "bmesh-row-changed", ttlMs: 8_000 };

type Applied = AdapterResult<{ readonly changedRowIds: readonly string[] }>;

interface Waiting<TRow> {
  readonly patch: LivePatch<TRow>;
  readonly issued: number;
}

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

const create = <TRow>(options: LiveOptions, deps: DeferredLiveDeps<TRow>): DeferredLive<TRow> => {
  const { ctx, fetch, query, store } = deps;
  const { getRowId } = ctx;
  const { changedHighlight = DEFAULT_HIGHLIGHT, maxPending = 5_000 } = options;
  const tasks = createTaskScope(ctx.scheduler);
  let mode = options.mode;

  // ─── What waits ──────────────────────────────────────────────────────────────
  /** In the order they came; a later change of the same cell takes the place of the earlier one. */
  const patches = new Map<string, Waiting<TRow>>();
  /** Inserts, deletes and moves among them. */
  let positional = 0;
  /** Moves among them that are no change of their own. */
  let implied = 0;
  /** The rows have to be read again to show what changed. */
  let reread: "invalidate" | "marked" | undefined;
  /** An answer landed while changes waited that cannot be told apart from what it contained. */
  let mixed = false;
  /** Rows that landed since the first waiting patch, with the number of their request. */
  const landed = new Map<string, number>();
  /** The rows on display are not older than this: positions of earlier patches are in them. */
  let base = 0;
  let since: number | undefined;
  /** An `applyPending` that is reading, or that failed: the state it is to clear. */
  let open: { readonly count: number; readonly since: number | undefined } | undefined;
  let failed = false;
  let running:
    | { readonly promise: Promise<Applied>; end(result: Applied): void; settled(): void }
    | undefined;

  const stateNow = (): LiveState => {
    const stale = open !== undefined || reread !== undefined || patches.size > 0;
    const waiting = (open?.count ?? 0) + patches.size - implied;
    return {
      mode,
      stale,
      pendingCount: reread === "invalidate" ? Math.max(1, waiting) : waiting,
      staleSince: stale ? (open?.since ?? since) : undefined,
      reason: reread ?? (patches.size > 0 ? "patches" : open && "marked"),
    };
  };
  let published = stateNow();
  store.update((s) => ({ ...s, live: published }));
  let cancelPublish: (() => void) | undefined;
  const publish = (): void => {
    cancelPublish?.();
    cancelPublish = undefined;
    const next = running && !failed ? { ...stateNow(), reason: reading } : stateNow();
    if (deepValueEquals(published, next)) return;
    published = next;
    store.update((s) => ({ ...s, live: next }));
  };
  /** At once when the list becomes stale; the count then follows once per frame. */
  const publishSoon = (): void => {
    if (!published.stale) publish();
    else cancelPublish ??= tasks.frame(publish);
  };
  let reading: LiveState["reason"];

  const drop = (): void => {
    patches.clear();
    landed.clear();
    positional = 0;
    implied = 0;
    mixed = false;
    reread = undefined;
    since = undefined;
  };
  const noteStale = (): void => {
    since ??= Date.now();
    publishSoon();
  };
  const readAgain = (reason: "invalidate" | "marked"): void => {
    if (reason === "invalidate") drop();
    reread = reread === "invalidate" ? reread : reason;
    noteStale();
  };

  const wait = (patch: LivePatch<TRow>): void => {
    const issued = fetch.stamp();
    let key: string;
    let next = patch;
    if (isPositional(patch)) {
      positional += 1;
      key = `#${issued}`;
    } else if (patch.kind === "group-update") {
      key = `/${patch.pathKey}`;
      const earlier = patches.get(key)?.patch;
      if (earlier?.kind === patch.kind) next = { ...earlier, ...patch };
    } else {
      const field = patch.kind === "cell-update" ? patch.field : "";
      key = `=${patch.rowId}\u0000${field}`;
      const earlier = patches.get(key)?.patch;
      if (patch.kind === "cell-update" && earlier?.kind === "cell-update") {
        next = { ...patch, previousValue: earlier.previousValue };
      } else if (patch.kind === "row-update" && earlier?.kind === "row-update") {
        next = { ...patch, previousRow: earlier.previousRow };
      }
    }
    patches.delete(key);
    patches.set(key, { patch: next, issued });
  };

  // ─── Positions ───────────────────────────────────────────────────────────────
  interface Shift {
    /** Where the server has the first row of the request. */
    readonly at: number;
    /** Rows that the server has more than the list shows. */
    readonly total: number;
  }
  const shifts = new WeakMap<Flight, Shift>();
  const shiftOf = (flight: Flight, offset: number): Shift => {
    let shift = shifts.get(flight);
    if (!shift) {
      let at = offset;
      let total = 0;
      if (positional > 0 && !flight.restart) {
        for (const { patch, issued } of patches.values()) {
          if (!isPositional(patch) || issued < base) continue;
          const from = patch.kind === "row-move" ? patch.fromIndex : patch.index;
          const to = patch.kind === "row-move" ? patch.toIndex : patch.index;
          if (patch.kind !== "row-insert") {
            if (from < at) at -= 1;
            total -= 1;
          }
          if (patch.kind !== "row-delete") {
            if (to <= at) at += 1;
            total += 1;
          }
        }
      }
      shifts.set(flight, (shift = { at, total }));
    }
    return shift;
  };

  /** The answer that is landing was not asked for by a refresh: rows on screen stay. */
  let quiet = false;
  const end: DeferredLive<TRow>["end"] = (flight, told, blocks, size) => {
    if (!quiet) return told;
    let shown = 0;
    for (const { key, rows } of blocks) {
      const own = key.blockIndex >= flight.first && key.blockIndex < flight.first + flight.count;
      if (!own && rows.length > 0) shown = Math.max(shown, key.blockIndex * size + rows.length);
    }
    if (shown <= told) return told;
    readAgain("marked");
    return shown;
  };

  // ─── Applying ────────────────────────────────────────────────────────────────
  const finish = (result: Applied): void => {
    const done = running;
    running = undefined;
    done?.end(result);
  };
  const superseded = (): void => {
    open = undefined;
    failed = false;
    finish(err(gridError("aborted", "The rows are read again for another reason.")));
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

  const applyPending = (): Promise<Applied> => {
    if (running) return running.promise;
    if (!ctx.isLive()) {
      return Promise.resolve(
        err(gridError("lifecycle", "applyPending needs a grid that is running.")),
      );
    }
    const was = stateNow();
    if (!was.stale) return Promise.resolve(ok({ changedRowIds: [] }));
    const before = new Map(deps.rows.getLoadedRows().map((row) => [getRowId(row), row]));
    const added = new Set<string>();
    const moved = new Set<string>();
    const taken: { patch: LivePatch<TRow>; age: PatchAge }[] = [];
    let again = reread !== undefined || mixed || open !== undefined;
    for (const { patch, issued } of patches.values()) {
      if (patch.kind === "group-update") {
        taken.push({ patch, age: { issued, loaded: true } });
        continue;
      }
      // A grouped view cannot tell where a row went (ADR-0003).
      if (query.isGrouped()) again = true;
      if (isPositional(patch)) {
        if (issued < base) continue;
        if (patch.kind !== "row-delete") {
          (patch.kind === "row-move" ? moved : added).add(patch.rowId);
        }
      }
      taken.push({ patch, age: { issued, loaded: (landed.get(patch.rowId) ?? 0) < issued } });
    }
    drop();
    failed = false;
    if (!(again && query.isGrouped())) deps.live.apply(taken);
    const complete = (): Applied => {
      const changedRowIds = changes(before, added, moved);
      open = undefined;
      publish();
      if (changedHighlight && changedRowIds.length > 0) {
        highlight(changedRowIds, changedHighlight.className, changedHighlight);
      }
      return ok({ changedRowIds });
    };
    if (!again) return Promise.resolve(complete());

    open = { count: was.pendingCount, since: was.staleSince };
    reading = was.reason;
    let resolve!: (result: Applied) => void;
    const promise = new Promise<Applied>((r) => (resolve = r));
    const settled = (): void => {
      const { queryState } = store.getSnapshot();
      const error =
        queryState.kind === "error"
          ? queryState.error
          : queryState.kind === "success"
            ? queryState.blockError
            : undefined;
      if (error !== undefined && open !== undefined) {
        failed = true;
        reread ??= was.reason === "marked" ? "marked" : "invalidate";
        finish(err(error));
        publish();
        return;
      }
      const result = complete();
      finish(result);
      publish();
      // The mode changed meanwhile: nothing waits in `apply` mode.
      if (mode === "apply" && (patches.size > 0 || reread === "invalidate")) void applyPending();
    };
    running = { promise, end: resolve, settled };
    fetch.refresh("revalidate", { kind: "apply-pending" });
    publish();
    return promise;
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
      setLiveMode(next) {
        if (next === mode) return ok(undefined);
        if (next === "defer") deps.live.flushNow();
        mode = next;
        publish();
        if (next === "apply") void applyPending();
        return ok(undefined);
      },
    },
    active: () => mode === "defer",
    waiting: () => patches.size > 0 || reread !== undefined,
    patches(list) {
      if (mode !== "defer") return false;
      if (reread === "invalidate") return true; // everything is read again after this
      for (const patch of list) wait(patch);
      implied += impliedMoves(list);
      if (patches.size > maxPending) {
        ctx.events.diagnostic.emit({
          kind: "patch-queue-overwhelmed",
          details: {
            rawCount: patches.size,
            coalescedCount: patches.size,
            structuralCount: positional,
          },
        });
        readAgain("invalidate");
      } else if (patches.size > 0) noteStale();
      return true;
    },
    invalidated() {
      if (mode !== "defer") return false;
      readAgain("invalidate");
      return true;
    },
    offset: (flight, offset) => shiftOf(flight, offset).at,
    landing(flight, rows) {
      quiet = mode === "defer" && !flight.restart;
      const issued = flight.started ?? flight.issued;
      if (positional > 0 || (query.isGrouped() && patches.size > 0)) mixed = true;
      const loaded = fetch.cache.blocks().some(({ key }) => key.queryKey === flight.viewKey);
      if (flight.restart || !loaded) base = issued;
      const shown = quiet ? new Set(store.getSnapshot().rowIdByIndex) : undefined;
      return rows.map((row) => {
        const rowId = getRowId(row);
        const copy = shown?.has(rowId)
          ? fetch.cache
              .locate(rowId)
              .find(({ block }) => block.state === "ready" && block.key.queryKey === flight.viewKey)
          : undefined;
        if (copy) return copy.block.rows[copy.index]!;
        if (patches.size > 0) landed.set(rowId, issued);
        return row;
      });
    },
    page(flight, facts, size) {
      if (!quiet) return facts;
      const { offset, got } = facts;
      const count =
        facts.count === undefined
          ? undefined
          : Math.max(0, facts.count - shiftOf(flight, offset).total);
      const told =
        facts.exact && count !== undefined
          ? count
          : facts.last || got === 0
            ? offset + got
            : Infinity;
      const kept = end(flight, told, fetch.cache.blocks(), size);
      return kept > told ? undefined : { ...facts, count };
    },
    end,
    holds() {
      if (quiet) readAgain("marked");
      return quiet;
    },
    shown(rowId, copies) {
      if (mode !== "defer" || copies.length < 2) return undefined;
      const { rowIdByIndex, rowsStartIndex } = store.getSnapshot();
      const i = rowIdByIndex.indexOf(rowId);
      if (i < 0) return undefined;
      const distance = ({ block, index }: (typeof copies)[number]): number =>
        Math.abs(block.start + index - rowsStartIndex - i);
      return [...copies].sort((a, b) => distance(a) - distance(b))[0];
    },
    unique(rows, rowIds, first, visible = first, placeholder) {
      const { rowIdByIndex, rowsStartIndex, viewport } = store.getSnapshot();
      const end = visible + Math.ceil(viewport.containerHeight / viewport.rowHeight);
      const places = new Map<string, number>();
      /** In the viewport, and there already. */
      const claim = (rowId: string, i: number): number => {
        const at = first + i;
        if (at < visible || at > end) return 0;
        return rowIdByIndex[at - rowsStartIndex] === rowId ? 2 : 1;
      };
      rowIds.slice().forEach((rowId, i) => {
        const other = places.get(rowId);
        const wins = other === undefined || claim(rowId, i) > claim(rowId, other);
        if (wins) places.set(rowId, i);
        if (other === undefined) return;
        const out = wins ? other : i;
        rows[out] = placeholder(`${first + out}:${rowId}`);
        rowIds[out] = rows[out].rowId;
      });
    },
    superseded() {
      drop();
      open = undefined;
      failed = false;
      publish();
    },
    settled: () => running?.settled(),
    retry() {
      if (failed) void applyPending();
      return failed || running !== undefined;
    },
    reset(kind) {
      if (kind === "invalidate") return;
      // Rows kept for an undone query change do not have what waited.
      if (kind === "query" && stateNow().stale) fetch.outdateViews();
      base = 0;
      drop();
      superseded();
      publish();
    },
    start() {
      // An adapter that sends patches was not heard: every loaded row is read again.
      if (!ctx.adapter().subscribe) return;
      drop();
      superseded();
      publish();
    },
    halt() {
      if (running) {
        reread ??= "marked";
        since = open?.since;
        superseded();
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
