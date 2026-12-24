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
  type GridApi,
  type ListRowsDeps,
  type LivePatch,
  type OffsetRange,
  type Query,
  type RenderRow,
} from "@bmesh/core";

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
interface Page {
  readonly range: OffsetRange | { readonly kind: "cursor" };
  /** A place on screen waits for it. */
  readonly isNeeded: () => boolean;
  answer?: AdapterResult<unknown>;
  done?: (answer: AdapterResult<unknown>) => void;
}

export type Step<TRow> = Extract<
  LivePatch<TRow>,
  { kind: "row-insert" | "row-delete" | "row-move" }
>;
/** A save, and the fields that it changes; undefined when nobody knows which. */
export interface Saved {
  readonly rowId: string;
  readonly fields: readonly string[] | undefined;
}
/** What the edit session knows. */
export interface HeldRowsOwner {
  /** It is being edited or saved. */
  isBusy(rowId: string): boolean;
  /** Without live patches: the saves on their way. */
  saving(): Iterable<Saved>;
  viewport(): {
    readonly scrollTop: number;
    readonly containerHeight: number;
    readonly rowHeight: number;
  };
  /** A page is about to be read; `isNeeded`: for the rows on screen. */
  loads(isNeeded: boolean): void;
  /** The time now, as `sentAt` has it. */
  now(): number;
  /** The held rows are about to go; they went. `renamed`: the new ids of rows, by the old one. */
  leaving(renamed: ReadonlyMap<string, string>): void;
  left(): void;
}

export interface HeldRows<TRow> {
  /** Until the returned function is called; the rows go then. */
  own(owner: HeldRowsOwner): () => void;
  /**
   * The server says that a row comes, goes or changes its place; returns what the grid gets now. `sentAt`: when
   * the saves of the user were sent that may be the cause; undefined for the change of a colleague. `isExit`: it
   * left the filter, and was not deleted.
   */
  step(
    patch: Step<TRow>,
    sentAt: readonly number[] | undefined,
    isExit: boolean,
  ): readonly LivePatch<TRow>[];
  /** The old id of a row that has this one now, while it is still drawn under the old one. */
  oldId(rowId: string | undefined): string | undefined;
  /** The row is gone: nothing is drawn of it. */
  drop(rowId: string): void;
  /** Without live patches: this save may have moved its row. */
  mayHaveMoved(save: Saved): void;
  /** Reads a page of the list for the grid. `isRename`: only because a row has another id now. */
  page<T>(
    range: Query<TRow>["range"],
    signal: AbortSignal | undefined,
    read: () => Promise<AdapterResult<T>>,
    isRename?: boolean,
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
  now: () => 0,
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
  let owner: Partial<Pick<HeldRowsOwner, "viewport">> & Omit<HeldRowsOwner, "viewport"> = NOBODY;
  /** In display order. */
  const apart = new Map<string, Overlay<TRow>>();
  /** With live patches: what the server said about the held rows, in its order. */
  let kept: Step<TRow>[] = [];
  /**
   * The views that were read, by key: one of before can still be on screen, or come back. `names`: the fields
   * that its query names. `moved`, without live patches: rows that may be elsewhere, and when that was found.
   */
  const views = new Map<
    string,
    { readonly names: ReturnType<typeof query.names>; readonly moved: Map<string, number> }
  >();
  const viewNow = () => {
    const key = query.rowKey();
    let own = views.get(key);
    if (!own) views.set(key, (own = { names: query.names(), moved: new Map() }));
    return own;
  };
  /** Blocks from before a read, and how many rows may have crossed their edges since. */
  const older = new WeakMap<object, { readonly landed: number; readonly by: number }>();
  let clock = 0;
  /** When the last page of the list was answered, by the time of the owner. */
  let loadedAt = 0;
  let version = 0;
  /** The blocks that the held rows are drawn in. */
  let places = "";
  /** What is on screen is being read as one state. */
  let reading:
    | {
        readonly since: number;
        readonly landed: number;
        /** The held rows go with it, but for those that are edited or saved when it lands. */
        isDue: boolean;
        asked: number;
        /** Pages of it that failed: they wait for `retry()`, and the rest of it goes on. */
        readonly failed: Page[];
      }
    | undefined;
  /** Saves that were on their way while pages were read: they may be in some of them and not in others. */
  const unsure = new Set<string>();
  let going: ReadonlySet<string> = new Set();
  let isLanding = false;
  /** Rows went since the query changed: from then on the first row on screen keeps its place. */
  let hasGone = false;
  /** The next read of the list is not to let the held rows go; the grid can let it wait for the one before. */
  let isRecheck = false;
  /**
   * From when rows change their place until that is shown: the rows on screen, which may not be loaded any more.
   * `index`: where one was that changes its place, for the view must not follow it.
   */
  const before = new Map<string, { readonly index: number | undefined; row: RenderRow<TRow> }>();
  /** Rows that have another id now, by the old one, until nothing is drawn under it. */
  const renamed = new Map<string, string>();
  const pages = new Set<Page>();
  /** A view whose blocks are gone is read anew when it comes back: nothing of before is in its rows. */
  const forget = (): void => {
    for (const key of views.keys()) if (cache.blocks(key).length === 0) views.delete(key);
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
  /** May it move its row in a view of these names? */
  const isNamed = (names: ReturnType<typeof query.names>, { fields }: Saved): boolean =>
    !fields || names.has("") || fields.some((field) => names.has(field)); // "": any field
  /** Rows whose saves are on their way, and may move them. */
  const saving = (): string[] =>
    Array.from(owner.saving()).flatMap((save) =>
      isNamed(viewNow().names, save) ? [save.rowId] : [],
    );
  /** Rows that the server may have elsewhere than the blocks. */
  const pending = (): Set<string> =>
    new Set([
      ...kept.map(({ rowId }) => rowId),
      ...viewNow().moved.keys(),
      // What is read while it is drawn apart, or not loaded, may have it or not. Its answer tells: `unsure`.
      // The same for one that is read under another id, and is edited or saved under the old one.
      ...[...saving(), ...[...renamed.keys()].filter(owner.isBusy)].filter(
        (rowId) => !apart.has(rowId) && locate(rowId),
      ),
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
  /** Draws these loaded rows where they are, wherever the server has them. */
  const setApart = (rowIds: Iterable<string>): void => {
    const own = new Set(rowIds);
    // Also for one that is not loaded: it changes its place, and the first row on screen keeps its own.
    if (own.size > 0) hasGone = true;
    // Also one that is drawn apart itself: it is elsewhere, and what stands beside it would follow it there.
    const isMoving = new Set([...pending(), ...apart.keys()]);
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
  const oldId = (next: string | undefined): string | undefined =>
    [...renamed].find(([, id]) => id === next)?.[0];
  /** Also what is still drawn under an old id. */
  const write = (rowId: string, change: (row: TRow) => TRow): TRow | undefined => {
    let next: TRow | undefined;
    for (const own of [before.get(rowId), apart.get(rowId), apart.get(oldId(rowId) ?? "")]) {
      if (own?.row.kind !== "data") continue;
      own.row = { ...own.row, row: (next = change(own.row.row)) };
      version += 1;
    }
    return next;
  };
  /** What is drawn apart under an old id gets the new one, once it is not edited or saved any more. */
  const rename = (): boolean => {
    const was = version;
    for (const [rowId, next] of renamed) {
      if (!apart.has(rowId) && !locate(rowId)) renamed.delete(rowId);
      const row = cache.row(next);
      if (!apart.has(rowId) || owner.isBusy(rowId) || !row) continue;
      owner.leaving(renamed);
      const all = [...apart];
      apart.clear();
      for (const [id, own] of all) {
        if (id !== rowId) apart.set(id, own);
        else apart.set(next, { ...own, row: { ...own.row, rowId: next, row } });
      }
      renamed.delete(rowId);
      version += 1;
    }
    return version > was;
  };
  /** Held, and not edited or saved any more: they go when rows have to load. */
  const over = (): string[] => [...apart.keys()].filter((rowId) => !owner.isBusy(rowId));
  const ownerOf = (row: RenderRow<TRow>): string =>
    ("parentRowId" in row ? row.parentRowId : undefined) ?? row.rowId ?? "";

  // ── Reading the list again ──

  const noteScreen = (moving: Iterable<string>): void => {
    const { window, renderRow, indexOf } = deps.projection();
    const movers = new Set(moving);
    for (const { rowId = "" } of window()) {
      const row = renderRow(rowId);
      if (row) before.set(rowId, { row, index: movers.has(rowId) ? indexOf(rowId) : undefined });
    }
  };
  /** Shows the list with the first row on screen in its place, whatever went above it. */
  const show = (change: () => void): void => {
    hasGone = true;
    change();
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
  const mend = (): boolean => {
    const all = blocks();
    let isCut = false;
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
            if (it && inner && !apart.has(inner))
              it.beside = [{ rowId: inner, isAfter: isEnd }, ...it.beside];
            version += 1;
          }
        }
      }
      if (count <= 0) continue;
      if (isEnd) cache.setRows(above.key, above.start, above.rows.slice(0, -count));
      else cache.setRows(below.key, below.start + count, below.rows.slice(count));
      isCut = true;
    }
    return isCut;
  };
  /**
   * Rows are about to land. What is out of date goes on before the first and behind the last of them that it
   * has: a row that was not loaded moved past it, and nobody knew by how much that shifts it. Else it is cut
   * at the wrong row, and while a row is held on screen it is not read again.
   */
  const align = (landing: readonly TRow[], offset: number | undefined): void => {
    // Without live patches, and while all is read again, `mend()` knows which edges are not sure.
    const isLive = ctx.adapter().subscribe !== undefined;
    if (offset === undefined || !isLive || reading || isByCursor()) return;
    const first = landing[0] === undefined ? "" : ctx.getRowId(landing[0]);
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
  /** Other places are on screen now, and nobody scrolled: the grid does not know that one has to load. */
  const fill = (): void => {
    if (isNeeded({ kind: "offset", offset: 0, limit: Infinity })) fetch.demand();
  };
  let isHooked = false;
  const hook = (): void => {
    if (isHooked) return;
    isHooked = true;
    const projection = deps.projection();
    const { republish } = projection;
    projection.republish = () => {
      // All pages, or none. A walk by cursor asks for its next one in the same task.
      if (isLanding) return void Promise.resolve().then(isAllHere);
      const isCut = mend();
      republish();
      if (isCut) fill();
    };
  };
  /** Not `isWhole`: a walk by cursor failed on its way, and what it read is newer than the rest. */
  const finish = (isWhole: boolean): void => {
    const { since, landed, isDue, asked } = reading!;
    // With those whose save was on its way meanwhile: the pages are from before it or after it.
    const own = viewNow().moved;
    const ended = [...own].flatMap(([rowId, at]) => (at > since ? [rowId] : []));
    const crossing = new Set([...going, ...saving(), ...ended]);
    // Neighbours that changed their place have done so now, one that was saved later too: what is drawn beside
    // them does not follow, in this read or the next one.
    for (const own of apart.values()) {
      own.beside = own.beside.filter((each) => !each.isMoving && !crossing.has(each.rowId));
    }
    unsure.clear();
    if (asked > 1) for (const rowId of saving()) unsure.add(rowId);
    reading = undefined;
    isLanding = false;
    if (isWhole && isDue && isByCursor()) apart.clear();
    for (const block of blocks()) {
      if (block.landed > landed) continue;
      older.set(block, { landed: block.landed, by: byOf(block) + crossing.size });
    }
    if (isWhole) {
      takeOut(new Set([...going].filter((rowId) => !apart.has(rowId))));
      for (const [rowId, at] of own) if (at <= since) own.delete(rowId);
    }
    version += 1;
    rename();
    show(() => deps.projection().republish());
    if (isWhole) fill(); // after a failure nothing is asked for by itself (INV-1)
  };
  /** What is edited or saved is drawn where it is, whatever is read; not when a page by cursor is due. */
  const stay = (isDue = true): void => {
    if (!isDue || !isByCursor()) setApart([...pending()].filter(owner.isBusy));
  };
  const readAgain = (isDue: boolean): void => {
    hook();
    stay(isDue);
    isRecheck = !isDue;
    fetch.refresh("revalidate", REREAD);
  };
  const isLoading = (counts: (block: Block<TRow>) => boolean = () => true): boolean =>
    cache.blocks(query.rowKey()).some((block) => block.state === "loading" && counts(block));
  /** By its index: a block that was never read has no place of its own yet. */
  const has = ({ range }: Page, index: number): boolean => {
    if (range.kind === "cursor") return true;
    const start = index * fetch.flightDeps.blockSize();
    return range.offset <= start && start < range.offset + range.limit;
  };
  /** The pages that are on their way: once all have answered they land together, or fail together. */
  const settle = (): void => {
    const all = [...pages];
    if (all.length === 0 || all.some(({ answer }) => answer === undefined)) return;
    pages.clear();
    const { since, asked, isDue, landed, failed: failures } = reading!;
    const newer = viewNow().moved;
    const failed = all.find(({ answer }) => !answer!.ok)?.answer;
    if (!failed && asked > 1 && [...newer.values()].some((at) => at > since)) {
      // A save ended in between: the pages are from before it and after it.
      for (const page of all) page.done!(cancelled());
      reading = undefined; // what landed of it is not shown: `isLanding` stays until the next one is here
      readAgain(isDue);
      return;
    }
    if (failed) {
      failures.push(...all);
      // One of the same plan may still have to start. Without `reading` it would have all read again, for
      // no reason but that this one failed (INV-1).
      const isOver = !isLoading(({ key }) => !failures.some((page) => has(page, key.blockIndex)));
      if (isOver && blocks().some((block) => block.landed > landed)) finish(false);
      else if (isOver) {
        reading = undefined;
        isLanding = false;
      }
    } else {
      const isFirst = !isLanding;
      isLanding = true;
      // An editor may have been opened in one since they were asked for.
      stay(isDue);
      // Rows load, so those go that are not edited or saved any more.
      const gone = isDue || all.some((page) => page.isNeeded()) ? over() : [];
      if (isFirst) {
        // What stays apart keeps its place beside the same rows, and the view goes by it.
        const moving = [...going, ...saving(), ...newer.keys()].filter(
          (rowId) => !apart.has(rowId),
        );
        noteScreen([...moving, ...gone]);
      }
      for (const rowId of gone) apart.delete(rowId);
    }
    for (const page of all) page.done!(failed ?? page.answer!);
  };
  /** Pages have landed. The rows of before stay while the server cut one short, or the next one is on its way. */
  const isAllHere = (): void => {
    if (!isLanding || !reading?.asked || pages.size > 0 || isLoading()) return;
    finish(reading.failed.length === 0);
  };

  /** The rows that are not busy go. True when the list is read again for it. */
  const release = (): boolean => {
    owner.leaving(renamed);
    const rows = pending();
    const gone = new Set(over());
    for (const rowId of gone) apart.delete(rowId);
    takeOut(gone);
    stay();
    version += 1;
    if (kept.length > 0) {
      const steps = kept.map(asSaved);
      kept = [];
      noteScreen([...rows, ...apart.keys()]);
      show(() => push(steps));
    } else if (rows.size > 0) {
      readAgain(true);
      return true;
    } else {
      show(() => deps.projection().republish());
      fill();
    }
    return false;
  };
  /** The first and the last index on screen. */
  const seen = (): readonly [number, number] => {
    const { scrollTop = 0, containerHeight = 0, rowHeight = 1 } = owner.viewport?.() ?? {};
    const first = Math.floor(scrollTop / rowHeight);
    return [first, Math.max(first, Math.ceil((scrollTop + containerHeight) / rowHeight) - 1)];
  };
  const isInView = (rowId: string): boolean => {
    const at = deps.projection().indexOf(rowId) ?? -1;
    const [first, last] = seen();
    return first <= at && at <= last;
  };
  /** The places on screen that a page has: the first one, and the one behind the last. */
  const placesOf = ({ offset, limit }: OffsetRange): readonly [number, number] => {
    const { known } = fetch.totals();
    const [firstIndex, seenLast] = seen();
    // Without a count the list ends with what was read: at its end the place behind it is wanted as well, or
    // the user could not scroll on.
    const lastIndex = known === undefined ? seenLast + 1 : seenLast;
    const { firstVisibleIndex: first, lastVisibleIndex: last } = deps.projection().serverRange({
      firstIndex,
      lastIndex,
      firstVisibleIndex: firstIndex,
      lastVisibleIndex: lastIndex,
    });
    return [Math.max(offset, first), Math.min(offset + limit, last + 1, known ?? Infinity)];
  };
  /** A place on screen has no row, and this page has it. Else the grid reads ahead, or once more. */
  const isNeeded = (range: Query<TRow>["range"]): boolean => {
    if (range.kind !== "offset" || owner.viewport === undefined) return true;
    const [first, end] = placesOf(range);
    let at = first;
    for (const { key, start, ids } of blocks()) {
      // A row that a newer page has too is drawn there only: its old place is blank.
      const isHere = (rowId: string | undefined): boolean =>
        rowId !== undefined && cache.locate(rowId).at(-1)?.block.key === key;
      while (at < end && isHere(ids[at - start])) at += 1;
    }
    return at < end;
  };
  /** Rows on screen are out of date, for a reason that is not the held rows, and this page has them. */
  const isInDoubt = (range: Query<TRow>["range"]): boolean => {
    if (range.kind !== "offset") return false;
    const [first, end] = placesOf(range);
    return blocks().some(
      ({ state, start, rows: own }) =>
        state !== "ready" && start < end && start + own.length > first,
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
      // In its time: what is loaded is older than each of its saves.
      loadedAt = next.now();
      return () => {
        if (owner !== next) return;
        // A save on its way can still move its row.
        owner = { ...NOBODY, saving: next.saving };
        const isHolding = kept.length + apart.size + viewNow().moved.size > 0;
        if (isHolding && ctx.isLive()) release();
      };
    },
    step(patch, sentAt, isExit) {
      const { kind, rowId } = patch;
      if (apart.has(rowId)) return [patch]; // the blocks do not hold it
      const isBack = kind === "row-insert" && !kept.some((step) => step.rowId === rowId);
      // Another row changes its place: the steps that were kept come first, and their rows are drawn apart.
      if (sentAt === undefined || isBack || (kind === "row-delete" && !isExit)) {
        return [...takeKept(), patch];
      }
      // Rows that were loaded since the save was sent may be from after this step: the blocks get it now.
      // So do they while pages are read as one: some can be from before it, and the grid asks for those again.
      if (reading || sentAt.some((at) => at < loadedAt)) {
        setApart([rowId]);
        return [...takeKept(), patch];
      }
      kept.push(patch);
      return [];
    },
    oldId,
    drop(rowId) {
      if (apart.delete(rowId)) version += 1;
    },
    mayHaveMoved(save) {
      if (query.isGrouped()) return;
      for (const { names, moved } of views.values()) {
        if (isNamed(names, save)) moved.set(save.rowId, (clock += 1));
      }
      if (unsure.delete(save.rowId) && !reading && ctx.isLive()) {
        setApart([save.rowId]);
        readAgain(false);
      }
      forget();
    },
    async page(range, signal, read, isRename) {
      if (query.isGrouped()) return read();
      viewNow();
      const known = pending();
      owner.loads(isNeeded(range));
      // The first page of another query: there is nothing that it has to fit to.
      if (!reading && blocks().length > 0 && known.size + apart.size > 0) {
        await undefined; // the grid is in the middle of its plan
        if (signal?.aborted) return cancelled();
        const isFree = [...known, ...apart.keys()].every(
          (rowId) => owner.isBusy(rowId) || !isInView(rowId),
        );
        if (isFree || isNeeded(range)) {
          if (release()) return cancelled();
        } else if (kept.length > 0 && isInDoubt(range)) {
          // The rows stay where they are, drawn apart, and the list under them is read.
          push(takeKept().map(asSaved));
        } else if (known.size > 0) return cancelled(); // not for rows that nobody sees yet
        if (signal?.aborted) return cancelled();
      }
      if (!reading) {
        const answer = await read();
        if (!answer.ok) return answer; // nothing landed, and it is no reason to read anything
        loadedAt = owner.now();
        // A save went out meanwhile: the page is from before it or after it.
        const isPast = blocks().length > 0 && [...pending()].some((rowId) => !known.has(rowId));
        const isMore = blocks().length > 0;
        for (const rowId of saving()) {
          if (apart.has(rowId) || (isMore && !locate(rowId))) unsure.add(rowId);
        }
        if (signal?.aborted) return cancelled();
        // The user scrolled on, and what is on screen now waits for this page: the held rows go.
        const isOver = isNeeded(range) && over().length > 0;
        if (!reading && (isPast || isOver) && release()) return cancelled();
        return answer;
      }
      const page: Page = { range, isNeeded: () => isNeeded(range) };
      if (isRename && reading.asked === 0 && !isByCursor()) {
        // The same rows as before, so the held ones stay (the owner: until MORE rows have to load).
        setApart(going);
        reading.isDue = false;
      }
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
      loadedAt = owner.now();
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
    version() {
      // The rows of a block are kept until this changes: where a held row stands goes with the blocks around it.
      const now = [...apart.keys()].map((rowId) => slotOf(rowId)?.start).join();
      if (now !== places) version += 1;
      places = now;
      return version + under.version();
    },
    active: () => hasGone || apart.size > 0 || under.active(),
    place(all, start) {
      if (apart.size === 0) return under.place(all, start);
      const slots = [...apart].flatMap(([rowId, { row }]) => {
        const slot = slotOf(rowId);
        return slot ? [{ ...slot, row }] : [];
      });
      // Also under its new id.
      const away = new Set(slots.flatMap(({ row }) => [row.rowId, renamed.get(row.rowId)]));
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
    row(rowId) {
      const own = before.get(rowId)?.row;
      return (
        apart.get(rowId)?.row.row ??
        under.row(rowId) ??
        (own?.kind === "data" ? own.row : undefined)
      );
    },
    top(rowId) {
      const { index: was, row } = before.get(rowId) ?? {};
      if (was !== undefined) return { index: was, row: row! };
      const slot = slotOf(rowId);
      if (slot === undefined) return under.top?.(rowId);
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
      before.clear(); // the rows are where they went now: the view goes by that from here on
      under.published();
      if (rename()) return deps.projection().republish();
      // Over, and out of view: they go without a request, for the blocks have them where they are.
      if (over().length === 0 || reading || pending().size > 0 || over().some(isInView)) return;
      release();
    },
    patch: (rowId, change) => write(rowId, change) ?? under.patch?.(rowId, change),
    heard(patch) {
      under.heard?.(patch);
      if (patch.kind !== "row-update" && patch.kind !== "cell-update") return;
      const { rowId } = patch;
      const change = (row: TRow): TRow =>
        patch.kind === "row-update" ? patch.row : { ...row, [patch.field]: patch.value };
      const row = write(rowId, change) ?? cache.row(rowId);
      const next = row && ctx.getRowId(change(row));
      if (next !== undefined && next !== rowId) renamed.set(rowId, next);
    },
    landed(all, offset) {
      under.landed?.(all, offset);
      // A row that lands under a new id is the one of before in the old pages: they join there, and the grid
      // takes it out of them.
      for (const [old, id] of renamed) {
        const row = all.find((each) => ctx.getRowId(each) === id);
        for (const { block, index } of row ? cache.locate(old) : []) {
          const { key, start, rows: own } = block;
          cache.setRows(
            key,
            start,
            own.map((each, i) => (i === index ? row! : each)),
          );
        }
      }
      align(all, offset);
      for (const row of all) write(ctx.getRowId(row), () => row);
    },
    halt() {
      under.halt();
      isRecheck = false;
      reading = undefined;
      isLanding = false;
    },
    outdate() {
      under.outdate();
      going = pending();
      // Whoever has the list read: the held rows go, but for those that are edited or saved.
      const isDue = !isRecheck;
      isRecheck = false;
      if (going.size + apart.size === 0 || query.isGrouped()) return void (kept = []);
      hook();
      const landed = Math.max(0, ...blocks().map((block) => block.landed));
      clock += 1;
      // Their steps will not be applied. That they moved is known until the list was read: a stop can come first.
      if (kept.length > 0) {
        for (const { rowId } of kept) viewNow().moved.set(rowId, clock);
        kept = [];
      }
      reading = { since: clock, landed, isDue, asked: 0, failed: [] };
    },
    reset(kind) {
      under.reset(kind);
      if (kind === "invalidate") return;
      // The view of before can come back, when its query does before the answer.
      for (const block of cache.blocks(cache.displayKey() ?? "")) {
        if (kept.length > 0)
          older.set(block, { landed: block.landed, by: byOf(block) + kept.length });
      }
      before.clear();
      renamed.clear();
      apart.clear();
      kept = [];
      reading = undefined;
      isLanding = hasGone = false;
      isRecheck = false;
      if (kind !== "query") views.clear();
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
