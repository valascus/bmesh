/**
 * Saved rows that stay where the user edited them (`afterEdit: "hold"`) until the grid has to load more
 * rows. The blocks of the grid are always the server's list, read in whole blocks; what is held is only
 * how it is shown.
 *
 * It sits on the seam of the child rows, as `keepOnTop()` does, and the wrapped adapter asks it before
 * a page of the list is read:
 *
 * - Nothing is touched while no rows are needed: the loaded blocks still have the row where it was. With
 *   live patches the server's own steps about it are kept, in their order.
 * - When rows are needed, the held rows go. With live patches the steps are applied as they came. Without
 *   them nobody says where the rows went, so what is on screen is read again as one state of the server: the
 *   pages are shown in one step, all or none, and the rows of before stay until then.
 * - A row that is being edited or saved then stays: it is drawn beside the rows that it was beside, and left
 *   out at its own place.
 * - A block that was loaded before such a read is older than its neighbours. Until it is read again, places
 *   at that edge load: no row is too few there.
 */
import {
  err,
  gridError,
  noChildRowsApi,
  type AdapterResult,
  type Block,
  type ChildRows,
  type ChildRowsDeps,
  type ChildRowsModel,
  type DataRenderRow,
  type FlatGetRowsResponse,
  type GridApi,
  type ListRowsDeps,
  type LivePatch,
  type OffsetRange,
  type Query,
  type RenderRow,
} from "@bmesh/core";
import { sameValue } from "./cell-values";

/** A held row that is drawn apart from the blocks. */
interface Overlay<TRow> {
  row: DataRenderRow<TRow>;
  /** The rows around it, the nearest first; the first of them that is loaded says where it is drawn. */
  beside: readonly {
    readonly rowId: string;
    readonly isAfter: boolean;
    /** It changes its place too: it counts only until the rows are here. */
    readonly isMoving?: boolean;
  }[];
  /** The rows of the block that it was drawn in, to count from its neighbour. */
  drawn?: readonly RenderRow<TRow>[];
}
interface Wanted {
  /** What is edited or saved stays. */
  readonly keepsBusy: boolean;
  /** Rows are needed: those that are not edited or saved any more when they land go. */
  readonly isDue: boolean;
}
interface Page {
  /** A place on screen waits for it. */
  readonly isNeeded: () => boolean;
  answer?: AdapterResult<unknown>;
  done?: (answer: AdapterResult<unknown>) => void;
}

/** What the edit session knows. */
export interface HeldRowsOwner<TRow> {
  /** It is being edited or saved. */
  isBusy(rowId: string): boolean;
  /** Without live patches: the saves on their way, as the patches that they may become. */
  saving(): Iterable<LivePatch<TRow> & { readonly rowId: string }>;
  viewport(): {
    readonly scrollTop: number;
    readonly containerHeight: number;
    readonly rowHeight: number;
  };
  /** A page is about to be read; `isNeeded`: for the rows on screen. */
  loads(isNeeded: boolean): void;
  loaded(): void;
  /** The held rows are about to go; they went. */
  leaving(): void;
  left(): void;
}

export interface HeldRows<TRow> {
  /** Until the returned function is called; the rows go then. */
  own(owner: HeldRowsOwner<TRow>): () => void;
  /** It is drawn apart from the blocks: a step about it can be applied. */
  isApart(rowId: string): boolean;
  /** Keeps a step of the server about a held row. */
  keep(step: LivePatch<TRow> & { readonly rowId: string }): void;
  isKept(rowId: string): boolean;
  /** Another row changes its place: the steps that were kept come first, and their rows are drawn apart. */
  takeKept(): readonly LivePatch<TRow>[];
  /** The row is gone: nothing is drawn of it. */
  drop(rowId: string): void;
  /** Draws these loaded rows where they are, wherever the server has them. */
  setApart(rowIds: Iterable<string>): void;
  /** Without live patches: the save of this row may have moved it. */
  mayHaveMoved(patch: LivePatch<TRow> & { readonly rowId: string }): void;
  /** Reads a page of the list for the grid. */
  page<T>(
    range: Query<TRow>["range"],
    signal: AbortSignal | undefined,
    read: () => Promise<AdapterResult<T>>,
  ): Promise<AdapterResult<T>>;
  /** Reads a range of the list on screen, for a Shift range or a copy, as items with an id. */
  gap<T>(
    range: OffsetRange,
    idOf: ((item: T) => string) | undefined,
    read: (range: OffsetRange) => Promise<AdapterResult<readonly T[]>>,
  ): Promise<AdapterResult<readonly T[]>>;
}

/** Neighbours that are remembered: some of them can be gone, or not loaded, when the row is drawn. */
const NEIGHBOURS = 16;
const ignore = (): void => {};
const NOBODY = {
  isBusy: () => false,
  saving: () => [],
  loads: ignore,
  loaded: ignore,
  leaving: ignore,
  left: ignore,
};
const asSaved = <TRow>(step: LivePatch<TRow>) => ({ ...step, origin: "save" }) as LivePatch<TRow>;
const REREAD = { kind: "invalidate", source: "adapter", detail: "held-rows" } as const;
const cancelled = (): AdapterResult<never> => err(gridError("aborted", "Request cancelled."));

const create = <TRow>(
  deps: ListRowsDeps<TRow>,
  inner: ChildRows<TRow> | undefined,
  push: (patches: readonly LivePatch<TRow>[]) => void,
): { readonly model: ChildRows<TRow>; readonly rows: HeldRows<TRow> } => {
  const { ctx, fetch, query } = deps;
  const { blockCache: cache } = fetch;
  let owner: Partial<Pick<HeldRowsOwner<TRow>, "viewport">> &
    Omit<HeldRowsOwner<TRow>, "viewport"> = NOBODY;
  /** In display order. */
  const apart = new Map<string, Overlay<TRow>>();
  /** With live patches: what the server said about the held rows, in its order. */
  let kept: (LivePatch<TRow> & { readonly rowId: string })[] = [];
  /** Without them: rows that may be elsewhere, by the key of the view, and when that was found. */
  const moved = new Map<string, Map<string, number>>();
  /** What the views that were read name: one of before can still be on screen, or come back. */
  const namesOf = new Map<string, ReturnType<typeof query.names>>();
  /** Blocks from before a read, and how many rows may have crossed their edges since. */
  const older = new WeakMap<object, { readonly landed: number; readonly by: number }>();
  let clock = 0;
  let version = 0;
  /** What is on screen is being read as one state. */
  let reading:
    | (Wanted & { readonly since: number; readonly landed: number; asked: number })
    | undefined;
  /** Saves that were on their way while pages were read: they may be in some of them and not in others. */
  const unsure = new Set<string>();
  let going: ReadonlySet<string> = new Set();
  let isLanding = false;
  /** Rows went since the query changed: from then on the first row on screen keeps its place. */
  let hasGone = false;
  let isGoing = false;
  /** While the list is shown again: where the rows that go were. */
  const goneFrom = new Map<string, { readonly index: number; readonly row: RenderRow<TRow> }>();
  /** For the next read of the list, which the grid can let wait for the one before. */
  let wanted: Wanted | undefined;
  /** While pages that landed are not shown: the rows of before, which are on screen and not loaded any more. */
  const onScreen = new Map<string, TRow>();
  const pages = new Set<Page>();
  /** A view whose blocks are gone is read anew when it comes back: nothing of before is in its rows. */
  const forget = (): void => {
    for (const views of [moved, namesOf]) {
      for (const key of views.keys()) if (cache.blocks(key).length === 0) views.delete(key);
    }
  };

  const same = <T>(value: T): T => value;
  const nothing = (): undefined => undefined;
  const under: ChildRows<TRow> = inner ?? {
    api: {
      ...noChildRowsApi(ctx),
      _groupedRowCount: deps.groupTree.api._groupedRowCount,
      _parentGroupId: deps.groupTree.api._parentGroupId,
    },
    version: () => 0,
    active: () => false,
    mark: same,
    place: same as ChildRows<TRow>["place"],
    below: () => [],
    parentOf: nothing,
    row: nothing,
    serverRange: same,
    published: nothing,
    patched: nothing,
    outdate: nothing,
    restarting: () => false,
    reset: nothing,
    halt: nothing,
  };

  const blocks = (): readonly Block<TRow>[] =>
    cache.blocks(query.rowKey(), "root").filter(({ rows }) => rows.length > 0);
  const locate = (rowId: string) =>
    cache
      .locate(rowId)
      .filter(({ block }) => block.key.queryKey === query.rowKey())
      .at(-1);
  /** Rows whose saves are on their way, and may move them. */
  const saving = (): string[] =>
    Array.from(owner.saving()).flatMap((patch) => (ctx.named(patch) ? [patch.rowId] : []));
  /** May this new value move its row in the view? `ctx.named` says it of the query of now only. */
  const isNamed = (patch: LivePatch<TRow> & { readonly rowId: string }, key: string): boolean => {
    const names = namesOf.get(key);
    if (key === query.rowKey() || !names) return ctx.named(patch) !== undefined;
    const has = (field: string): boolean => names.has(field) || names.has(""); // "": any field
    if (patch.kind === "cell-update") return has(patch.field);
    if (patch.kind !== "row-update") return true;
    const next = patch.row as Record<string, unknown>;
    return [patch.previousRow, cache.row(patch.rowId)].some(
      (row) =>
        row !== undefined &&
        Object.keys({ ...row, ...next }).some(
          (field) => has(field) && !sameValue((row as typeof next)[field], next[field]),
        ),
    );
  };
  /** Rows that the server may have elsewhere than the blocks. */
  const pending = (): Set<string> =>
    new Set([
      ...kept.map(({ rowId }) => rowId),
      ...(moved.get(query.rowKey())?.keys() ?? []),
      // What is read while it is drawn apart, or not loaded, may have it or not. Its answer tells: `unsure`.
      ...saving().filter((rowId) => !apart.has(rowId) && locate(rowId)),
    ]);

  // ── What is drawn apart ──

  const slotOf = (rowId: string) => {
    for (const each of apart.get(rowId)?.beside ?? []) {
      if (each.isMoving && !reading) continue;
      const at = apart.has(each.rowId) ? undefined : locate(each.rowId); // not one of their own
      if (at) return { ...each, start: at.block.start };
    }
    return undefined;
  };
  const setApart: HeldRows<TRow>["setApart"] = (rowIds) => {
    const own = new Set(rowIds);
    // Also for one that is not loaded: it changes its place, and the first row on screen keeps its own.
    if (own.size > 0) hasGone = true;
    const isMoving = pending();
    // By their index: across rows that are not loaded, nobody is a neighbour.
    const ids: string[] = [];
    for (const block of blocks()) block.ids.forEach((id, i) => (ids[block.start + i] = id));
    ids.forEach((rowId, at) => {
      if (!own.has(rowId) || apart.has(rowId)) return;
      const beside: Overlay<TRow>["beside"][number][] = [];
      for (let by = 1, sure = 0; by < ids.length && sure < NEIGHBOURS; by += 1) {
        for (const isAfter of [false, true]) {
          const next = ids[at + (isAfter ? -by : by)];
          if (next === undefined || own.has(next)) continue;
          beside.push({ rowId: next, isAfter, isMoving: isMoving.has(next) });
          if (!isMoving.has(next)) sure += 1;
        }
      }
      apart.set(rowId, { row: { kind: "data", rowId, row: cache.row(rowId)! }, beside });
      version += 1;
    });
  };
  const write = (rowId: string, change: (row: TRow) => TRow): TRow | undefined => {
    const waits = onScreen.get(rowId);
    if (waits !== undefined) onScreen.set(rowId, change(waits));
    const own = apart.get(rowId);
    if (own === undefined) return onScreen.get(rowId);
    const row = change(own.row.row);
    own.row = { ...own.row, row };
    version += 1;
    return row;
  };
  const ownerOf = (row: RenderRow<TRow>): string =>
    ("parentRowId" in row ? row.parentRowId : undefined) ?? row.rowId ?? "";

  // ── Reading the list again ──

  /** Where these rows are drawn, before they change their place: the view must not follow them. */
  const noteGoing = (rowIds: Iterable<string>): void => {
    const projection = deps.projection();
    for (const rowId of rowIds) {
      const [index, row] = [projection.indexOf(rowId), projection.renderRow(rowId)];
      if (index !== undefined && row !== undefined) goneFrom.set(rowId, { index, row });
    }
  };
  /** Shows the list with the first row on screen in its place, whatever went above it. */
  const show = (change: () => void): void => {
    hasGone = isGoing = true;
    change();
    isGoing = false;
    goneFrom.clear();
    owner.left();
  };
  const byOf = (block: Block<TRow>): number => {
    const known = older.get(block);
    return known?.landed === block.landed ? known.by : 0;
  };
  /** These rows went: an older block still has them where they were. */
  const takeOut = (gone: ReadonlySet<string>): void => {
    for (const block of blocks()) {
      if (byOf(block) === 0) continue;
      const rows = block.rows.filter((_, i) => !gone.has(block.ids[i]!));
      if (rows.length < block.rows.length) cache.setRows(block.key, block.start, rows);
    }
  };
  /** A cursor names a row and not a place: nothing can be drawn apart there. */
  const isByCursor = (): boolean => ctx.adapter().capabilities.pagination === "cursor";
  /**
   * Where an older block meets a newer one, the places that may be of other rows load. A row that is edited or
   * saved stays (INV-20), and with it the rows between it and the rest of its block: one place that loads at
   * the edge is enough to say that something may be missing there.
   */
  const mend = (): void => {
    const all = blocks();
    for (let i = 1; i < all.length; i += 1) {
      const [above, below] = [all[i - 1]!, all[i]!];
      const by = byOf(above) - byOf(below);
      const gap = below.start - above.start - above.rows.length;
      let count = Math.abs(by) - gap;
      if (by === 0 || count <= 0) continue;
      const isEnd = by > 0;
      /** From the edge inwards. */
      const ids = isEnd ? above.ids.slice().reverse() : below.ids.slice();
      if (!isByCursor()) {
        /** Rows that are drawn apart at this edge, by the one that they stand beside. */
        const beside = new Map<string, Overlay<TRow>>();
        for (const [rowId, own] of apart) {
          const near = slotOf(rowId);
          if (near?.isAfter === isEnd) beside.set(near.rowId, own);
        }
        const first = ids.findIndex((rowId) => owner.isBusy(rowId) || beside.has(rowId));
        if (first >= 0 && first < count) {
          count = Math.max(first, 1 - gap);
          for (const rowId of ids.slice(first, count)) {
            // No place is left for it, or for the one that it stands beside.
            const [inner, outer] = [ids[count], isEnd ? below.ids[0]! : above.ids.at(-1)!];
            if (owner.isBusy(rowId)) setApart([rowId]);
            const own = beside.get(rowId);
            if (own) own.beside = [{ rowId: outer, isAfter: !isEnd }, ...own.beside];
            const it = apart.get(rowId);
            if (it && inner) it.beside = [{ rowId: inner, isAfter: isEnd }, ...it.beside];
            version += 1;
          }
        }
      }
      if (count <= 0) continue;
      if (isEnd) cache.setRows(above.key, above.start, above.rows.slice(0, -count));
      else cache.setRows(below.key, below.start + count, below.rows.slice(count));
    }
  };
  /** Where the pages that were answered start, by their first row. */
  const offsets = new Map<string, number>();
  /**
   * Rows are about to land. What is out of date goes on before the first and behind the last of them that it
   * has: a row that was not loaded moved past it, and nobody knew by how much that shifts it. Else it is cut
   * at the wrong row, and while a row is held on screen it is not read again.
   */
  const align = (landing: readonly TRow[]): void => {
    const first = landing[0] === undefined ? "" : ctx.getRowId(landing[0]);
    const offset = offsets.get(first);
    // With the rest of a page that was cut short.
    for (const [rowId, at] of offsets) {
      if (at >= offset! && at < offset! + landing.length) offsets.delete(rowId);
    }
    // Without live patches `mend()` knows which edges are not sure.
    if (offset === undefined || ctx.adapter().subscribe === undefined) return;
    const end = offset + landing.length;
    const lands = new Set(landing.map(ctx.getRowId));
    const all = blocks();
    /** The places of the first of them, and behind the last one, now. */
    let from: number | undefined;
    let next: number | undefined;
    for (const { state, start, ids } of all) {
      if (state === "ready" || start > end) continue;
      const last = start + ids.length;
      if (ids.includes(first)) from = start + ids.indexOf(first);
      // A row further down in a block that is not read can have come from there: only its first ones count.
      const isRead = state === "loading";
      if (!isRead && next !== start && last <= end) continue;
      ids.every((rowId, i) => {
        if (lands.has(rowId)) next = start + i + 1;
        return isRead || lands.has(rowId);
      });
    }
    // Only what joins on to it: behind places that were not loaded nobody knows what follows.
    const shift = (isUp: boolean, by: number, edge: number): void => {
      for (let i = isUp ? all.length - 1 : 0; i >= 0 && i < all.length; i += isUp ? -1 : 1) {
        const { key, state, start, rows } = all[i]!;
        const last = start + rows.length;
        if (isUp ? start >= edge : last <= edge) continue;
        if (state === "ready" || (isUp ? last < edge : start > edge)) return;
        edge = isUp ? start : last;
        if (isUp && state === "loading") continue;
        if (start + by < 0) {
          // The list has no room for it: one of these rows went, nobody said which, and a place loads.
          cache.setRows(key, start, rows.slice(0, Math.max(0, last + by - 1 - start)));
          return;
        }
        // It gives way to one that stays.
        const beside = all[isUp ? i - 1 : i + 1];
        const its = beside && beside.start + (isUp ? beside.rows.length : 0);
        const isFree = !beside || (beside.state !== "ready" && its === edge);
        const over = isFree ? 0 : Math.max(0, isUp ? its! - start - by : last + by - its!);
        const cut = isUp ? over : 0;
        cache.setRows(key, start + by + cut, rows.slice(cut, rows.length - over + cut));
      }
    };
    if (next !== undefined && next !== end) shift(false, end - next, next);
    // One that came in before them can be anywhere there: a place at the edge loads then.
    if (from !== undefined && from > offset) shift(true, offset - from, from);
  };
  let isHooked = false;
  const hook = (): void => {
    if (isHooked) return;
    isHooked = true;
    const projection = deps.projection();
    const { republish } = projection;
    projection.republish = () => {
      if (isLanding) return; // all pages, or none
      mend();
      republish();
    };
  };
  /** Not `isWhole`: a walk by cursor failed on its way, and what it read is newer than the rest. */
  const finish = (isWhole: boolean): void => {
    const { since, landed, keepsBusy, asked } = reading!;
    // With those whose save was on its way meanwhile: the pages are from before it or after it.
    const own = moved.get(query.rowKey()) ?? new Map<string, number>();
    const ended = [...own].flatMap(([rowId, at]) => (at > since ? [rowId] : []));
    const crossing = new Set([...going, ...saving(), ...ended]);
    unsure.clear();
    if (asked > 1) for (const rowId of saving()) unsure.add(rowId);
    reading = undefined;
    isLanding = false;
    if (isWhole && !keepsBusy) apart.clear();
    for (const block of blocks()) {
      if (block.landed > landed) continue;
      older.set(block, { landed: block.landed, by: byOf(block) + crossing.size });
    }
    if (isWhole) {
      takeOut(new Set([...going].filter((rowId) => !apart.has(rowId))));
      for (const [rowId, at] of own) if (at <= since) own.delete(rowId);
    }
    version += 1;
    show(() => deps.projection().republish());
  };
  /** What is edited or saved is drawn where it is, whatever is read. */
  const stay = (): void => setApart([...pending()].filter((rowId) => owner.isBusy(rowId)));
  const readAgain = (next: Wanted): void => {
    hook();
    if (next.keepsBusy) stay();
    wanted = next;
    fetch.refresh("revalidate", REREAD);
  };
  /** The pages that are on their way: once all have answered they land together, or fail together. */
  const settle = (): void => {
    const all = [...pages];
    if (all.length === 0 || all.some(({ answer }) => answer === undefined)) return;
    pages.clear();
    const { since, asked, keepsBusy, isDue } = reading!;
    const newer = moved.get(query.rowKey()) ?? new Map<string, number>();
    if (asked > 1 && [...newer.values()].some((at) => at > since)) {
      // A save ended in between: the pages are from before it and after it.
      for (const page of all) page.done!(cancelled());
      reading = undefined; // what landed of it is not shown: `isLanding` stays until the next one is here
      readAgain({ keepsBusy, isDue });
      return;
    }
    const failed = all.find(({ answer }) => !answer!.ok)?.answer;
    isLanding = failed === undefined;
    // An editor may have been opened in one since they were asked for.
    if (isLanding && keepsBusy) stay();
    if (isLanding && goneFrom.size === 0) {
      noteGoing([...going, ...saving(), ...newer.keys(), ...apart.keys()]);
    }
    // Rows load, so those go that are not edited or saved any more.
    if (isLanding && (isDue || all.some((page) => page.isNeeded()))) {
      for (const rowId of apart.keys()) if (!owner.isBusy(rowId)) apart.delete(rowId);
    }
    if (isLanding && onScreen.size === 0) {
      const projection = deps.projection();
      for (const { rowId = "" } of projection.window()) {
        const row = projection.api.getRow(rowId);
        if (row !== undefined) onScreen.set(rowId, row);
      }
    }
    for (const page of all) page.done!(failed ?? page.answer!);
    void (async () => {
      // The grid takes them in, in its own promises; nothing is painted in between.
      for (let i = 0; i < 40; i += 1) await undefined;
      if (reading?.since !== since) return; // it was given up
      if (failed) {
        const { landed } = reading;
        if (blocks().some((block) => block.landed > landed)) finish(false);
        else reading = undefined;
      }
      // A page that the server cut short, or the next one of a walk by cursor: the rows of before stay.
      else if (reading && !cache.blocks(query.rowKey()).some(({ state }) => state === "loading")) {
        finish(true);
      }
    })();
  };

  /** The rows that are not busy go. True when the list is read again for it. */
  const release = (isPaged: boolean): boolean => {
    owner.leaving();
    const rows = pending();
    const over = new Set([...apart.keys()].filter((rowId) => !owner.isBusy(rowId)));
    for (const rowId of over) apart.delete(rowId);
    takeOut(over);
    // A cursor names a row and not a place: nothing can be drawn apart there.
    if (isPaged) stay();
    version += 1;
    if (kept.length > 0) {
      const steps = kept.map(asSaved);
      kept = [];
      noteGoing([...rows, ...apart.keys()]);
      show(() => push(steps));
    } else if (rows.size > 0) {
      readAgain({ keepsBusy: isPaged, isDue: true });
      return true;
    } else show(() => deps.projection().republish());
    return false;
  };
  /** The indices of the rows on screen. */
  const seen = () => {
    const { scrollTop = 0, containerHeight = 0, rowHeight = 1 } = owner.viewport?.() ?? {};
    const firstIndex = Math.floor(scrollTop / rowHeight);
    const lastIndex = Math.max(
      firstIndex,
      Math.ceil((scrollTop + containerHeight) / rowHeight) - 1,
    );
    return { firstIndex, lastIndex, firstVisibleIndex: firstIndex, lastVisibleIndex: lastIndex };
  };
  /** A place on screen has no row, and this page has it. Else the grid reads ahead, or once more. */
  const isNeeded = (range: Query<TRow>["range"]): boolean => {
    if (range.kind !== "offset" || owner.viewport === undefined) return true;
    const { firstVisibleIndex, lastVisibleIndex } = deps.projection().serverRange(seen());
    const end = Math.min(
      range.offset + range.limit,
      lastVisibleIndex + 1,
      fetch.totals().known ?? Infinity,
    );
    const all = blocks();
    for (let at = Math.max(range.offset, firstVisibleIndex); at < end; at += 1) {
      if (!all.some(({ start, rows: own }) => start <= at && at < start + own.length)) return true;
    }
    return false;
  };
  const isInView = (rowId: string): boolean => {
    const at = deps.projection().indexOf(rowId) ?? -1;
    const { firstIndex, lastIndex } = seen();
    return firstIndex <= at && at <= lastIndex;
  };

  /** Rows on screen are out of date, for a reason that is not the held rows, and this page has them. */
  const isInDoubt = (range: Query<TRow>["range"]): boolean => {
    if (range.kind !== "offset") return false;
    const { firstVisibleIndex, lastVisibleIndex } = deps.projection().serverRange(seen());
    return blocks().some(
      ({ state, start, rows: { length } }) =>
        state !== "ready" &&
        start <= Math.min(lastVisibleIndex, range.offset + range.limit - 1) &&
        start + length > Math.max(firstVisibleIndex, range.offset),
    );
  };
  /** The steps that were kept, for the blocks; their rows stay where they are drawn. */
  const takeKept = (): typeof kept => {
    const steps = kept;
    setApart(steps.map(({ rowId }) => rowId));
    kept = [];
    return steps;
  };

  const rows: HeldRows<TRow> = {
    own(next) {
      owner = next;
      return () => {
        if (owner !== next) return;
        // A save on its way can still move its row.
        owner = { ...NOBODY, saving: next.saving };
        const isHolding = kept.length + apart.size + (moved.get(query.rowKey())?.size ?? 0) > 0;
        if (isHolding && ctx.isLive()) release(true);
      };
    },
    isApart: (rowId) => apart.has(rowId),
    keep: (step) => void kept.push(step),
    isKept: (rowId) => kept.some((step) => step.rowId === rowId),
    takeKept,
    drop(rowId) {
      if (apart.delete(rowId)) version += 1;
    },
    setApart,
    mayHaveMoved(patch) {
      if (query.isGrouped()) return;
      for (const key of new Set([query.rowKey(), cache.displayKey() ?? ""])) {
        if (!isNamed(patch, key)) continue;
        if (!moved.has(key)) moved.set(key, new Map());
        moved.get(key)!.set(patch.rowId, (clock += 1));
      }
      if (unsure.delete(patch.rowId) && !reading && ctx.isLive()) {
        setApart([patch.rowId]);
        readAgain({ keepsBusy: true, isDue: false });
      }
      forget();
    },
    async page(range, signal, read) {
      if (query.isGrouped()) return read();
      namesOf.set(query.rowKey(), query.names());
      const before = pending();
      owner.loads(isNeeded(range));
      // The first page of another query: there is nothing that it has to fit to.
      if (!reading && blocks().length > 0 && before.size + apart.size > 0) {
        await undefined; // the grid is in the middle of its plan
        if (signal?.aborted) return cancelled();
        const isFree = [...before, ...apart.keys()].every(
          (rowId) => owner.isBusy(rowId) || !isInView(rowId),
        );
        if (isFree || isNeeded(range)) {
          if (release(range.kind === "offset")) return cancelled();
        } else if (kept.length > 0 && isInDoubt(range)) {
          // The rows stay where they are, drawn apart, and the list under them is read.
          push(takeKept().map(asSaved));
        } else if (before.size > 0) return cancelled(); // not for rows that nobody sees yet
        if (signal?.aborted) return cancelled();
      }
      if (!reading) {
        const answer = await read();
        owner.loaded();
        // A save went out meanwhile: the page is from before it or after it.
        const isPast = blocks().length > 0 && [...pending()].some((rowId) => !before.has(rowId));
        const isMore = blocks().length > 0;
        for (const rowId of saving()) {
          if (apart.has(rowId) || (isMore && !locate(rowId))) unsure.add(rowId);
        }
        if (signal?.aborted) return cancelled();
        // The user scrolled on, and what is on screen now waits for this page: the held rows go.
        const isOver = isNeeded(range) && [...apart.keys()].some((rowId) => !owner.isBusy(rowId));
        if (!reading && (isPast || isOver) && release(range.kind === "offset")) return cancelled();
        const got = answer.ok && (answer.value as Partial<FlatGetRowsResponse<TRow>>).rows?.[0];
        if (got && range.kind === "offset") {
          const rowId = ctx.getRowId(got);
          offsets.set(rowId, range.offset);
          signal?.addEventListener("abort", () => offsets.delete(rowId)); // it does not land
        }
        return answer;
      }
      const page: Page = { isNeeded: () => isNeeded(range) };
      reading.asked += 1;
      const leave = (): void => {
        pages.delete(page);
        page.done?.(cancelled());
        settle();
      };
      pages.add(page);
      signal?.addEventListener("abort", leave);
      const answer = await read().catch(
        (error: unknown): AdapterResult<never> =>
          err(gridError("network", "The adapter request rejected.", error)),
      );
      owner.loaded();
      if (signal?.aborted) return cancelled();
      const landed = new Promise<AdapterResult<unknown>>((resolve) => (page.done = resolve));
      page.answer = answer;
      settle();
      const result = await landed;
      signal?.removeEventListener("abort", leave);
      return result as typeof answer;
    },
    async gap(range, given, read) {
      const idOf = given ?? (ctx.getRowId as (item: never) => string);
      const rows_ = pending();
      if (rows_.size === 0) return read(range);
      // The server has other rows there. One that is loaded tells which ones these are.
      const offset = Math.max(0, range.offset - rows_.size);
      const limit = range.offset + range.limit + rows_.size - offset;
      const answer = await read({ ...range, offset, limit });
      if (!answer.ok) return answer;
      const held = blocks().flatMap(({ ids, start }) =>
        ids.flatMap((rowId, i) => (rows_.has(rowId) ? [start + i] : [])),
      );
      const without = (index: number): number => index - held.filter((at) => at < index).length;
      const items = answer.value.filter((item) => !rows_.has(idOf(item as never)));
      for (const [i, item] of items.entries()) {
        const at = locate(idOf(item as never));
        if (!at) continue;
        const from = i + without(range.offset) - without(at.block.start + at.index);
        return { ok: true, value: items.slice(Math.max(0, from), Math.max(0, from) + range.limit) };
      }
      return read(range);
    },
  };

  const model: ChildRows<TRow> = {
    ...under,
    version: () => version + under.version(),
    active: () => hasGone || apart.size > 0 || under.active(),
    place(all, start) {
      if (apart.size === 0) return under.place(all, start);
      const slots = [...apart].flatMap(([rowId, { row }]) => {
        const slot = slotOf(rowId);
        return slot ? [{ ...slot, row }] : [];
      });
      const away = new Set(slots.map(({ row }) => row.rowId));
      const placed = under.place(
        all.filter((row) => !away.has(ownerOf(row))),
        start,
      );
      for (const { rowId, isAfter, start: own, row } of slots) {
        if (own !== start) continue;
        let at = placed.findIndex((each) => each.kind === "data" && each.rowId === rowId);
        if (at < 0) continue;
        // Behind the rows that belong to the neighbour, and before it in the order they came.
        if (isAfter) while (++at < placed.length && ownerOf(placed[at]!) === rowId);
        placed.splice(at, 0, row);
        apart.get(row.rowId)!.drawn = placed;
      }
      return placed;
    },
    row: (rowId) => apart.get(rowId)?.row.row ?? under.row(rowId) ?? onScreen.get(rowId),
    top(rowId) {
      const gone = isGoing ? goneFrom.get(rowId) : undefined;
      const slot = slotOf(rowId);
      if (gone || slot === undefined) return gone ?? under.top?.(rowId);
      const beside = deps.projection().indexOf(slot.rowId);
      const drawn = apart.get(rowId)?.drawn ?? [];
      const at = drawn.findIndex((each) => each.rowId === rowId);
      const from = drawn.findIndex((each) => each.kind === "data" && each.rowId === slot.rowId);
      return beside === undefined || at < 0
        ? undefined
        : { index: beside + at - from, row: drawn[at]! };
    },
    serverRange(range, walk) {
      if (apart.size === 0) return under.serverRange(range, walk);
      // Those that are drawn beside others: the block has them too, where the server has them.
      const away = new Set([...apart.keys()].filter(slotOf));
      const offsetOf = (index: number): number => {
        let offset = index;
        walk((block, all, start) => {
          if (index < start) return false;
          const beyond = index - (start + all.length);
          offset = block.start + block.rows.length + Math.max(0, beyond);
          if (beyond >= 0) return true;
          let at = -1;
          for (let i = index - start; i >= 0 && at < 0; i -= 1) {
            const rowId = all[i]!.rowId ?? "";
            if (!away.has(rowId)) at = block.ids.indexOf(rowId);
          }
          offset = block.start + Math.max(0, at);
          return false;
        });
        return offset;
      };
      const [firstIndex, lastIndex, firstVisibleIndex, lastVisibleIndex] = [
        range.firstIndex,
        range.lastIndex,
        range.firstVisibleIndex,
        range.lastVisibleIndex,
      ].map(offsetOf) as [number, number, number, number];
      return { firstIndex, lastIndex, firstVisibleIndex, lastVisibleIndex };
    },
    retains: (rowId) =>
      [...apart.keys()].some((own) => slotOf(own)?.rowId === rowId) ||
      under.retains?.(rowId) === true,
    published() {
      onScreen.clear();
      goneFrom.clear(); // the rows are where they went now: the view goes by that from here on
      under.published();
      // Over, and out of view: they go without a request, for the blocks have them where they are.
      const isOver = [...apart.keys()].filter((rowId) => !owner.isBusy(rowId));
      if (isOver.length === 0 || reading || pending().size > 0 || isOver.some(isInView)) return;
      release(true);
    },
    patch: (rowId, change) => write(rowId, change) ?? under.patch?.(rowId, change),
    heard(patch) {
      under.heard?.(patch);
      if (patch.kind === "row-update") write(patch.rowId, () => patch.row);
      else if (patch.kind === "cell-update") {
        write(patch.rowId, (row) => ({ ...row, [patch.field]: patch.value }));
      }
    },
    landed(all) {
      under.landed?.(all);
      align(all);
      for (const row of all) write(ctx.getRowId(row), () => row);
    },
    halt() {
      under.halt();
      goneFrom.clear();
      wanted = undefined;
      reading = undefined;
      isLanding = false;
    },
    outdate() {
      under.outdate();
      going = pending();
      // Whoever has the list read: the held rows go, but for those that are edited or saved.
      const next = wanted ?? { keepsBusy: !isByCursor(), isDue: true };
      wanted = undefined;
      if (going.size + apart.size === 0 || query.isGrouped()) return void (kept = []);
      hook();
      if (!isLanding) goneFrom.clear(); // of a read that was given up
      const landed = Math.max(0, ...blocks().map((block) => block.landed));
      clock += 1;
      // Their steps will not be applied. That they moved is known until the list was read: a stop can come first.
      if (kept.length > 0) {
        const own = moved.get(query.rowKey()) ?? new Map<string, number>();
        for (const { rowId } of kept) own.set(rowId, clock);
        moved.set(query.rowKey(), own);
        kept = [];
      }
      reading = { since: clock, landed, ...next, asked: 0 };
    },
    reset(kind) {
      under.reset(kind);
      if (kind === "invalidate") return;
      // The view of before can come back, when its query does before the answer.
      for (const block of cache.blocks(cache.displayKey() ?? "")) {
        if (kept.length > 0)
          older.set(block, { landed: block.landed, by: byOf(block) + kept.length });
      }
      onScreen.clear();
      apart.clear();
      kept = [];
      offsets.clear();
      goneFrom.clear();
      reading = undefined;
      isLanding = hasGone = false;
      wanted = undefined;
      if (kind !== "query") moved.clear();
      forget();
      version += 1;
    },
  };
  return { model, rows };
};

/** The held rows of the grid that a channel is for. */
export const createHeldRows = <TRow>(push: (patches: readonly LivePatch<TRow>[]) => void) => {
  let lists: { readonly deps: ListRowsDeps<TRow>; readonly rows: HeldRows<TRow> }[] = [];
  return {
    over: (inner: ChildRowsModel | undefined): ChildRowsModel => ({
      create<T>(deps: ChildRowsDeps<T>) {
        // The rows of the grid are those of its adapter.
        const own = deps as unknown as ListRowsDeps<TRow>;
        const { model, rows } = create(own, inner?.create<TRow>(own), push);
        // More than one with React's strict mode, and only one of them is started.
        lists = [...lists.filter((list) => !list.deps.isDestroyed()), { deps: own, rows }];
        return model as unknown as ChildRows<T>;
      },
    }),
    of: (api: GridApi<TRow>): HeldRows<TRow> | undefined =>
      lists.find(({ deps }) => deps.projection().api.getRow === api.getRow)?.rows,
    /** Of the grid that runs: it is the one that asks for rows. */
    running: (): HeldRows<TRow> | undefined => lists.find(({ deps }) => deps.ctx.isLive())?.rows,
  };
};
