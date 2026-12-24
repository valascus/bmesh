/**
 * What a change of the rows means for a cell range (R-PRO-04). The user picked the rows between two corners: it ends
 * when another row is between them, or a corner went elsewhere. It stays when picked rows leave, and when the rows
 * around it change. In doubt it ends: a copy must not take a row that nobody picked.
 */
import type { LivePatch } from "../live/patch";
import type { RangeSelection } from "./selection";

/** A loaded row on display. */
export interface RangeRow {
  readonly rowId: string;
  /** Of a line: the row that it is under. */
  readonly parentId: string | undefined;
  /** Its block is up to date. */
  readonly isReady: boolean;
}

export interface RangeCornersDeps<TRow> {
  range(): RangeSelection | undefined;
  /** The place on display. */
  indexOf(rowId: string): number | undefined;
  /** The loaded rows in these places, in order, and how many places have a detail row or a line. */
  rowsIn(
    first: number,
    last: number,
  ): { readonly rows: readonly RangeRow[]; readonly under: number };
  groupOf(rowId: string): string | undefined;
  /** Another number whenever rows came, went or moved. */
  structure(): number;
  /** Why a patch may change the rows, their order or their groups (`GridContext.named`). */
  named(patch: LivePatch<TRow>): string | undefined;
  end(): void;
}

export const createRangeCorners = <TRow>(deps: RangeCornersDeps<TRow>) => {
  const read = () => {
    const { anchor, focus } = deps.range()!;
    const [from, to] = [deps.indexOf(anchor.rowId), deps.indexOf(focus.rowId)];
    if (from === undefined || to === undefined) return undefined;
    const first = Math.min(from, to);
    const last = Math.max(from, to);
    const { rows, under } = deps.rowsIn(first, last);
    /** Without what stands under a row; places that are not loaded count. */
    const size = last - first + 1 - under;
    return {
      rows,
      first,
      last,
      size,
      gaps: size - rows.filter(({ parentId }) => parentId === undefined).length,
      isUpwards: to < from,
      groups: JSON.stringify([deps.groupOf(anchor.rowId), deps.groupOf(focus.rowId)]),
      /** Of a list that is being read again one corner may have landed, and the other one not. */
      isReady: [anchor, focus].every(
        ({ rowId }) => rows.find((row) => row.rowId === rowId)?.isReady,
      ),
    };
  };

  /** Undefined: nothing to compare. A range within one row goes with its row. */
  let was: ReturnType<typeof read>;
  /** The rows that were picked, as far as they were ever loaded. */
  let picked = new Set<string>();
  /** Picked rows that were never loaded: which ones they are is not known. */
  let unseen = 0;
  /** Rows that a live change put somewhere in the loaded list. */
  const came = new Set<string>();
  /** A live change named a corner: it may have another place. */
  let isMoved = false;
  let isDragged = false;
  let seen: number;

  const forget = (): void => {
    came.clear();
    isMoved = false;
  };
  const set = (): void => {
    const range = deps.range();
    was = !range || isDragged || range.anchor.rowId === range.focus.rowId ? undefined : read();
    forget();
    if (!was) return;
    picked = new Set(was.rows.map(({ rowId }) => rowId));
    unseen = was.gaps;
    seen = deps.structure();
  };

  /** The picked row next to a corner is outside now, so the corner went past it. */
  const hasPassed = (now: NonNullable<typeof was>, ids: readonly string[]): boolean => {
    const group = deps.groupOf(ids[0]!);
    for (const rowId of ids.slice(1)) {
      const index = deps.indexOf(rowId);
      if (index === undefined || deps.groupOf(rowId) !== group) continue; // it left
      return index < now.first || index > now.last;
    }
    return false;
  };

  return {
    /** The range is another one. */
    set,
    /** Nothing ends a range while the user drags it; the rows that it has at the end are the picked ones. */
    drag(isOn: boolean): void {
      isDragged = isOn;
      set();
    },
    /** Call before the change is made. A field that is only summed moves nothing. */
    note(patch: LivePatch<TRow>): void {
      if (!was || patch.kind === "group-update") return;
      const { rowId, kind } = patch;
      const { anchor, focus } = deps.range()!;
      if (rowId === anchor.rowId || rowId === focus.rowId) {
        const reason = deps.named(patch);
        isMoved ||= reason !== undefined && !reason.endsWith("(aggregations)");
      } else if ((kind === "row-insert" || kind === "row-move") && !picked.has(rowId)) {
        came.add(rowId);
      }
    },
    /**
     * Rows are about to be published. Costs one comparison when they are the same ones. `isInPlace`: live changes
     * were made in the loaded rows, which counts at once; otherwise what is still being read does not count.
     */
    check(isInPlace = false): void {
      if (!was || seen === deps.structure()) return;
      seen = deps.structure();
      const now = read();
      // Without a corner the range is lost, and the mounted grid clears it.
      if (!now || !(isInPlace || now.isReady)) return;
      const strangers = now.rows.filter(({ rowId, isReady }) =>
        isInPlace ? came.has(rowId) : isReady && !picked.has(rowId),
      );
      const isStrange = isInPlace
        ? strangers.length > 0
        : strangers.length > unseen ||
          strangers.some(({ parentId }) => parentId !== undefined && picked.has(parentId));
      const ids = was.rows.flatMap(({ rowId, parentId }) =>
        parentId === undefined ? [rowId] : [],
      );
      if (
        isStrange ||
        now.size > was.size ||
        now.isUpwards !== was.isUpwards ||
        now.groups !== was.groups ||
        (isMoved && (hasPassed(now, ids) || hasPassed(now, ids.reverse())))
      ) {
        return deps.end();
      }
      forget();
      for (const { rowId } of strangers) picked.add(rowId);
      unseen = Math.min(unseen - strangers.length, now.gaps);
      was = now;
    },
  };
};
