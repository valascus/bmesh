/**
 * Saved rows that stay where the user edited them (`afterEdit: "hold"`), although the server has them
 * somewhere else by now. So there are two lists: the one on screen and the one of the server. They are the
 * same without the held rows.
 *
 * A held row goes to its real place when the grid asks for rows of the list again (`page`), right before
 * the request leaves. One that is being edited or saved stays: until that is over, each page is made of
 * the server's list as the list on screen has it, so no row is missing or there twice at its edges.
 *
 * With live patches the server says where a row went: a step of its list, which the grid does not get.
 * Without them nobody says it. Then only a row whose new values the query names can have moved, the rows
 * at the edge of what is loaded tell how far a page is off, and every loaded block may have shifted.
 */
import {
  ok,
  type AdapterResult,
  type GridApi,
  type LivePatch,
  type OffsetRange,
} from "@bmesh/core";

interface Place {
  /** Its index in the list on screen. */
  at: number;
  /** Its index in the list of the server. */
  to: number;
}

type Structural<TRow> = Exclude<
  LivePatch<TRow>,
  { kind: "cell-update" | "row-update" | "group-update" }
>;
/** Rows or ids of the server, from `offset`. */
interface Page<TItem> {
  readonly items: readonly TItem[];
  readonly count?: number | undefined;
}

export interface HeldRowsOptions<TRow> {
  readonly api: Pick<GridApi<TRow>, "getRow">;
  readonly push: (patches: readonly LivePatch<TRow>[]) => void;
  /** Rows that may have moved, and nobody says so: there are no live patches. */
  readonly unplaced: () => ReadonlySet<string>;
  /** The most rows that the server sends at once. */
  readonly maxRows: () => number;
  /** It is being edited or saved. */
  readonly isBusy: (rowId: string) => boolean;
  /** The server's list does not have it: it left the filter. */
  readonly isOut: (rowId: string) => boolean;
  /** What is on screen after the scroll: the id of a row, or the index of one that is not loaded. */
  readonly screen: () => readonly (string | number)[];
  /** Where a loaded row is that is not on screen then. */
  readonly sideOf: (rowId: string) => "above" | "below" | undefined;
  /** These rows are where the server has them from now on. */
  readonly released: (rowIds: readonly string[]) => void;
}

export interface HeldRows<TRow> {
  /** The row is held, and the server moved it. */
  has(rowId: string): boolean;
  /** Rows wait to go to their places. */
  isHolding(): boolean;
  /** The server moved a row that stays where it is. */
  hold(patch: Extract<LivePatch<TRow>, { kind: "row-move" }>): void;
  /** The row keeps its place, and what is loaded between it and its real place is read again. */
  confirm(rowId: string): void;
  /** Another step of the server's list, as one of the list on screen. */
  step(patch: Structural<TRow>): Structural<TRow>;
  /** Lets the rows go that are not busy, or all of them. */
  release(isAll?: boolean): void;
  /**
   * Reads a range of the list on screen; `ask` reads one of the server's. `isLanding`: these rows
   * are for the list, and tell where the next ones are.
   */
  page<TItem>(
    range: OffsetRange,
    idOf: (item: TItem) => string,
    itemOf: (rowId: string) => TItem | undefined,
    ask: (range: OffsetRange) => Promise<AdapterResult<Page<TItem>>>,
    signal?: AbortSignal,
    isLanding?: boolean,
  ): Promise<AdapterResult<Page<TItem>>>;
  /** The rows are read in the order of the server again. */
  clear(): void;
}

/** A move of no row: what is loaded from `fromIndex` on is read again. */
const EVERYWHERE = {
  kind: "row-move",
  rowId: "",
  fromIndex: 0,
  toIndex: Number.MAX_SAFE_INTEGER,
  origin: "save",
} as const;

export const createHeldRows = <TRow>(options: HeldRowsOptions<TRow>): HeldRows<TRow> => {
  const { push, unplaced, isBusy, screen } = options;
  /** Rows that a live patch moved. */
  const moved = new Map<string, Place>();
  /** Without live patches: where each row landed in the list on screen. */
  const places = new Map<string, number>();
  /** Raised when a row that is held moves again. */
  let version = 0;
  /** Ends with the last page that was asked for. */
  let lastPage = Promise.resolve();

  const sorted = (key: keyof Place, of: Iterable<Place>): number[] =>
    Array.from(of, (place) => place[key]).sort((a, b) => a - b);
  /** The index without the held rows, and with them. */
  const without = (index: number, held: readonly number[]): number =>
    index - held.filter((each) => each < index).length;
  const among = (index: number, held: readonly number[]): number =>
    held.reduce((at, each) => (each <= at ? at + 1 : at), index);
  /** The index of the server's list `to`, in the list on screen. */
  const onScreen = (to: number): number =>
    among(without(to, sorted("to", moved.values())), sorted("at", moved.values()));
  /** A row left the index `out` of one of the lists, or came to `into`. */
  const shift = (key: keyof Place, out = Infinity, into = Infinity): void => {
    for (const place of moved.values()) {
      if (out < place[key]) place[key] -= 1;
      if (into <= place[key]) place[key] += 1;
    }
  };

  const read = async <TItem>(
    range: OffsetRange,
    idOf: (item: TItem) => string,
    itemOf: (rowId: string) => TItem | undefined,
    ask: (range: OffsetRange) => Promise<AdapterResult<Page<TItem>>>,
    earlier: Promise<void>,
    signal: AbortSignal | undefined,
  ): Promise<AdapterResult<Page<TItem>>> => {
    const { offset, limit } = range;
    const isTold = moved.size > 0;
    const away = unplaced();
    const since = version;
    /** Meanwhile another row was moved, or saved: the answer can be from before it or after it. */
    const isPast = (): boolean =>
      signal?.aborted !== true &&
      (since !== version || [...unplaced()].some((rowId) => !away.has(rowId)));
    const again = () => read(range, idOf, itemOf, ask, earlier, signal);
    if (!isTold && (away.size === 0 || places.size === 0)) {
      const answer = await ask(range);
      return answer.ok && isPast() ? again() : answer;
    }
    const at = new Map([...moved].map(([rowId, place]) => [rowId, place.at]));
    for (const rowId of away) if (places.has(rowId)) at.set(rowId, places.get(rowId)!);
    const own = [...at.values()].sort((a, b) => a - b);
    const to = sorted("to", moved.values());
    const first = without(offset, own);
    const size = without(offset + limit, own) - first;
    // One row more on both sides, and as many as can have come in before them, or gone.
    const from = isTold ? among(first, to) : Math.max(0, first - 1 - away.size + at.size);
    const end = isTold ? among(first + size - 1, to) + 1 : first + size + 1 + away.size;
    const answer = await ask({
      ...range,
      offset: from,
      limit: Math.min(Math.max(1, end - from), options.maxRows()),
    });
    if (!answer.ok) return answer;
    if (!isTold) await earlier; // of the same plan: its rows are the ones next to these
    if (isPast()) return again();
    const { items, count } = answer.value;
    const rest = items.filter((item) => !at.has(idOf(item)));
    const out = isTold ? [] : [...away].filter(options.isOut);
    let start = 0;
    if (!isTold) {
      // A row that is loaded tells which rows of the list these are. Far from all that is loaded nothing
      // does, and there is no edge to be seen: only what left the filter is known to be gone.
      const near = rest.findIndex((item) => places.has(idOf(item)));
      const gone = out.filter((rowId) => at.get(rowId)! < from).length;
      const before =
        near < 0 ? without(from, own) + gone : without(places.get(idOf(rest[near]!))!, own) - near;
      start = Math.max(0, first - before);
      // It closes a gap between rows that are loaded: those behind it may be some places off.
      const next = rest[start + size];
      const follows = [...places].find(
        ([rowId, index]) => !at.has(rowId) && without(index, own) === first + size,
      );
      if (next !== undefined && follows !== undefined && follows[0] !== idOf(next)) {
        push([{ ...EVERYWHERE, fromIndex: offset + limit }]);
        // Where they are now, and with them the held rows among them.
        const off = rest.findIndex((item) => idOf(item) === follows[0]) - start - size;
        for (const [rowId, index] of off < -start - size ? [] : places) {
          if (index >= offset + limit) places.set(rowId, index + off);
        }
      }
    }
    const page = rest.slice(start, start + size);
    for (const [rowId, index] of [...at].sort(([, a], [, b]) => a - b)) {
      if (index < offset || index >= offset + limit || index - offset > page.length) continue;
      const item = items.find((each) => idOf(each) === rowId) ?? itemOf(rowId);
      if (item !== undefined) page.splice(index - offset, 0, item);
    }
    return ok({ items: page, ...(count === undefined ? {} : { count: count + out.length }) });
  };

  const held: HeldRows<TRow> = {
    has: (rowId) => moved.has(rowId),
    isHolding: () => moved.size + unplaced().size > 0,
    hold({ rowId, fromIndex, toIndex }) {
      const at = moved.get(rowId)?.at ?? onScreen(fromIndex);
      version += 1;
      moved.delete(rowId);
      shift("to", fromIndex, toIndex);
      moved.set(rowId, { at, to: toIndex });
    },
    confirm(rowId) {
      const place = moved.get(rowId);
      if (place === undefined) return;
      const { at: toIndex, to: fromIndex } = place;
      push([{ kind: "row-move", rowId, fromIndex, toIndex, origin: "save" }]);
    },
    step(patch) {
      if (moved.size === 0) return patch;
      if (patch.kind === "row-move") {
        const fromIndex = onScreen(patch.fromIndex);
        shift("to", patch.fromIndex);
        shift("at", fromIndex);
        const toIndex = onScreen(patch.toIndex);
        shift("to", undefined, patch.toIndex);
        shift("at", undefined, toIndex);
        return { ...patch, fromIndex, toIndex };
      }
      const own = moved.get(patch.rowId);
      const index = own?.at ?? onScreen(patch.index);
      moved.delete(patch.rowId);
      const isInsert = patch.kind === "row-insert";
      for (const [key, i] of [
        ["to", patch.index],
        ["at", index],
      ] as const) {
        if (isInsert) shift(key, undefined, i);
        else shift(key, i);
      }
      return { ...patch, index };
    },
    release(isAll = false) {
      const steps: LivePatch<TRow>[] = [];
      const gone: string[] = [];
      const go = (rowId: string, fromIndex: number, toIndex: number): void => {
        gone.push(rowId);
        if (fromIndex !== toIndex) {
          steps.push({ kind: "row-move", rowId, fromIndex, toIndex, origin: "save" });
        }
      };
      for (const [rowId, { at, to }] of moved) {
        if (!isAll && isBusy(rowId)) continue;
        moved.delete(rowId);
        shift("at", at);
        const into = onScreen(to);
        shift("at", undefined, into);
        go(rowId, at, into);
      }
      // Where the others went is not known: all that is loaded is read again, first what is on screen. A
      // row from elsewhere goes right beside that. So nothing on screen shifts before the answer, and
      // where a loaded block does not fit any more there is a place that loads, and no row too few. They
      // go together, for the places of the others tell where a busy one is.
      const rows = [...unplaced()];
      if (rows.length > 0 && (isAll || !rows.some(isBusy))) {
        const shown = screen().flatMap((row) =>
          typeof row === "number" ? row : (places.get(row) ?? []),
        );
        const beside = {
          above: Math.max(0, Math.min(...shown) - 1),
          below: Math.max(...shown) + 1,
        };
        for (const rowId of rows) {
          const side = shown.length > 0 ? options.sideOf(rowId) : undefined;
          go(rowId, 0, side === undefined ? 0 : beside[side]);
        }
        steps.push(EVERYWHERE);
        places.clear();
      }
      if (steps.length > 0) push(steps);
      if (gone.length > 0) options.released(gone);
    },
    async page(range, idOf, itemOf, ask, signal, isLanding) {
      const earlier = lastPage;
      let isDone = (): void => {};
      if (isLanding) {
        lastPage = new Promise((resolve) => (isDone = resolve));
        signal?.addEventListener("abort", isDone); // an adapter need not answer then
      }
      try {
        const answer = await read(range, idOf, itemOf, ask, earlier, signal);
        if (isLanding && answer.ok && signal?.aborted !== true) {
          answer.value.items.forEach((item, i) => places.set(idOf(item), range.offset + i));
        }
        return answer;
      } finally {
        isDone();
        signal?.removeEventListener("abort", isDone);
      }
    },
    clear() {
      moved.clear();
      places.clear();
    },
  };
  return held;
};
