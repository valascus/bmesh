/**
 * The inserts, deletes and moves that wait in the deferred live mode, in the order they came. They
 * lead from the list on screen to the list of the server. The two functions here are the only place
 * where an offset, a page or a size goes from one to the other.
 */
import type { StructuralPatch } from "../grid/internal/seams";

export interface LoggedChange<TRow> {
  readonly patch: StructuralPatch<TRow>;
  readonly issued: number;
  /** The row of a move, when it was loaded: its old place may be asked for later. */
  readonly row?: TRow | undefined;
}
type Log<TRow> = readonly LoggedChange<TRow>[];

const placesOf = <TRow>(patch: StructuralPatch<TRow>): { out?: number; into?: number } =>
  patch.kind === "row-move"
    ? { out: patch.fromIndex, into: patch.toIndex }
    : patch.kind === "row-insert"
      ? { into: patch.index }
      : { out: patch.index };

/** Rows that the server has more than the list. */
export const growthOf = <TRow>(log: Log<TRow>): number =>
  log.reduce(
    (n, { patch }) =>
      n + (patch.kind === "row-insert" ? 1 : 0) - (patch.kind === "row-delete" ? 1 : 0),
    0,
  );

/** The first place that a change touches: rows before it are where they were. */
export const firstPlaceOf = <TRow>({ patch }: LoggedChange<TRow>): number => {
  const { out = Infinity, into = Infinity } = placesOf(patch);
  return Math.min(out, into);
};

/**
 * Where the server has the rows `[from, to)` of the list. A page that follows a cursor also gets what
 * was inserted right after the row before it.
 */
export const toServer = <TRow>(
  log: Log<TRow>,
  from: number,
  to: number,
  afterCursor = false,
): { readonly from: number; readonly to: number } => {
  for (const { patch } of log) {
    const { out, into } = placesOf(patch);
    if (out !== undefined && out < to) {
      to -= 1;
      if (out < from) from -= 1;
    }
    if (into !== undefined) {
      if (into < from || (into === from && !afterCursor)) {
        from += 1;
        to += 1;
      } else if (into < to) to += 1;
    }
  }
  return { from, to };
};

/** What is at `index` on the server: a row that the log put there, or the place it had in the list. */
export const originOf = <TRow>(log: Log<TRow>, index: number): string | number => {
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const { patch } = log[i]!;
    const { out, into } = placesOf(patch);
    if (into === index) return patch.rowId;
    if (into !== undefined && into < index) index -= 1;
    if (out !== undefined && out <= index) index += 1;
  }
  return index;
};

/** A row that moved away from here, and is not in the page. */
export interface MovedAway {
  readonly movedAway: string;
}
export const isMovedAway = (item: unknown): item is MovedAway =>
  typeof item === "object" && item !== null && "movedAway" in item;

export interface ListPage<TRow> {
  /** The place of the first row in the list. */
  readonly at: number;
  readonly items: readonly (TRow | MovedAway)[];
}

/**
 * The rows of a server page as the list has them: inserted rows are out, deleted ones back.
 * `undefined` when the page does not have an inserted or moved row where the log puts it.
 */
export const toList = <TRow>(
  log: Log<TRow>,
  at: number,
  page: readonly TRow[],
  idOf: (row: TRow) => string,
): ListPage<TRow> | undefined => {
  const items: (TRow | MovedAway)[] = [...page];
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const { patch, row } = log[i]!;
    const { out, into } = placesOf(patch);
    let back: TRow | MovedAway =
      patch.kind === "row-delete" ? patch.row : (row ?? { movedAway: patch.rowId });
    if (into !== undefined) {
      if (into < at) at -= 1;
      else if (into < at + items.length) {
        const [taken] = items.splice(into - at, 1) as [TRow | MovedAway];
        if ((isMovedAway(taken) ? taken.movedAway : idOf(taken)) !== patch.rowId) return undefined;
        back = taken;
      }
    }
    if (out !== undefined) {
      if (out < at) at += 1;
      else if (out <= at + items.length) items.splice(out - at, 0, back);
    }
  }
  return { at, items };
};
