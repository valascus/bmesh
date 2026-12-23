/**
 * Cursor pages are sequential: only the answer before a block brings the cursor it starts at. Flat
 * and grouped views reach a block of the window by the same walk (D-P3-21).
 */
import { ascending } from "../grid/internal/equality";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { Range } from "../adapter/query";
import type { BlockRun } from "./flights";

export interface CursorWalk {
  /** The blocks to plan: the wanted ones and those that lead to the first missing one. */
  readonly blocks: readonly number[];
  /** Blocks that are up to date but have to be read again for the cursor they end with. */
  readonly reread: { readonly from: number; readonly to: number } | undefined;
}

/** The blocks that have to be read, in order, before the first missing one of `wanted`. */
export const leadingTo = (
  wanted: readonly number[],
  isMissing: (block: number) => boolean,
  canStart: (block: number) => boolean,
): readonly number[] => {
  const target = wanted.find(isMissing);
  if (target === undefined) return [];
  let from = target;
  while (from > 0 && !canStart(from)) from -= 1;
  return Array.from({ length: target - from }, (_, i) => from + i);
};

export const walkCursors = (
  wanted: readonly number[],
  isMissing: (block: number) => boolean,
  isReady: (block: number) => boolean,
  canStart: (block: number) => boolean,
): CursorWalk => {
  const blocks = ascending(wanted);
  const leading = leadingTo(blocks, isMissing, canStart);
  const from = leading[0];
  const reread =
    from !== undefined && isReady(from) ? { from, to: from + leading.length - 1 } : undefined;
  return {
    blocks: ascending([...leading, ...blocks]),
    reread,
  };
};

/** One request at a time: the first run, from its first block whose cursor is known. */
export const firstStartable = (
  runs: readonly BlockRun[],
  canStart: (block: number) => boolean,
): readonly BlockRun[] =>
  runs
    .flatMap((run) => {
      let { first, count } = run;
      for (; count > 0 && !canStart(first); count -= 1) first += 1;
      return count > 0 ? [{ ...run, first, count }] : [];
    })
    .sort((a, b) => a.first - b.first)
    .slice(0, 1);

/** `limit` rows from `offset`; an adapter that pages with cursors starts after `cursor` instead. */
export const pageRange = (
  { pagination }: Pick<AdapterCapabilities, "pagination">,
  offset: number,
  limit: number,
  cursor?: string,
): Range =>
  pagination === "cursor"
    ? { kind: "cursor", direction: "next", limit, ...(cursor !== undefined && { cursor }) }
    : { kind: "offset", offset, limit };
