/**
 * What a change of the rows means for a cell range (R-PRO-04): the user picked the rows between two corners. It
 * ends when a corner was moved, stands in another group than before, or the corners are further apart. One row
 * more or less between them is no reason, nor is anything above them.
 */
import type { LivePatch } from "../live/patch";
import type { RangeSelection } from "./selection";

/** Where the row of a corner is in its list. */
export interface CornerPlace {
  /** The list that the row is in: a group, the flat list, or the rows on top of it. */
  readonly scope: string;
  readonly at: number;
  /** Its block is up to date. */
  readonly isReady: boolean;
}

interface Corners {
  readonly scopes: string;
  /** Rows from the anchor to the focus; negative upwards. */
  readonly span: number;
  /** False: one corner is where a refresh put it, and the other one is still to come. */
  readonly isSure: boolean;
  readonly isReady: boolean;
}

export interface RangeCornersDeps<TRow> {
  range(): RangeSelection | undefined;
  placeOf(rowId: string): CornerPlace | undefined;
  /** With the rows of all groups, for corners that were picked in two of them. */
  indexOf(rowId: string): number | undefined;
  /** Another number whenever rows came, went or moved. */
  structure(): number;
  /** Why a patch may change the rows, their order or their groups (`GridContext.named`). */
  named(patch: LivePatch<TRow>): string | undefined;
  isDragged(): boolean;
  end(): void;
}

const isApart = (was: Corners, now: Corners, isMoved: boolean): boolean =>
  now.scopes !== was.scopes ||
  (isMoved && now.span !== was.span) ||
  now.span * was.span < 0 ||
  Math.abs(now.span) > Math.abs(was.span) + 1;

export const createRangeCorners = <TRow>(deps: RangeCornersDeps<TRow>) => {
  /** Since the last change of the rows. Undefined: no range, or one of a single row, which cannot stretch. */
  let was: Corners | undefined;
  /** Before the live changes that are being made in place. */
  let held: Corners | undefined;
  /** A live change named a corner: it may have another place now. */
  let isMoved = false;
  let seen: number;

  const read = (): Corners | undefined => {
    const range = deps.range();
    if (!range || range.anchor.rowId === range.focus.rowId) return undefined;
    const from = deps.placeOf(range.anchor.rowId);
    const to = deps.placeOf(range.focus.rowId);
    if (!from || !to) return undefined;
    const isOneList = from.scope === to.scope;
    const indexOf = (rowId: string): number => deps.indexOf(rowId) ?? NaN;
    return {
      scopes: JSON.stringify([from.scope, to.scope]),
      span: isOneList ? to.at - from.at : indexOf(range.focus.rowId) - indexOf(range.anchor.rowId),
      isSure: from.isReady === to.isReady,
      isReady: from.isReady && to.isReady,
    };
  };

  return {
    /** The range is another one. */
    set(): void {
      was = read();
      held = undefined;
      isMoved = false;
      seen = deps.structure();
    },
    /** Call before the change is made: it may move a corner. A field that is only summed moves nothing. */
    note(patch: LivePatch<TRow>): void {
      if (!was || isMoved || patch.kind === "group-update") return;
      const { anchor, focus } = deps.range()!;
      if (patch.rowId !== anchor.rowId && patch.rowId !== focus.rowId) return;
      const reason = deps.named(patch);
      isMoved = reason !== undefined && !reason.endsWith("(aggregations)");
    },
    /** Rows are about to change in place, and both corners with them. */
    hold(): void {
      if (was) held ??= read();
    },
    /** Rows are about to be published. Costs one comparison when they are the same ones. */
    check(): void {
      if (!was || seen === deps.structure()) return;
      seen = deps.structure();
      const now = read();
      const from = held ?? was;
      const isInPlace = held !== undefined;
      held = undefined;
      // Without a corner the range is lost, and the mounted grid clears it. Of a list that is being read again
      // only one corner may have landed: what counts is where both are then.
      if (!now || !(isInPlace || now.isReady)) return;
      const isKnown = from.isSure || isInPlace;
      if (isKnown && isApart(from, now, isMoved) && !deps.isDragged()) return deps.end();
      was = isInPlace ? { ...was, scopes: now.scopes, span: was.span + now.span - from.span } : now;
      isMoved = false;
    },
  };
};
