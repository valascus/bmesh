/**
 * Cursor pages are sequential: only the answer before a block brings the cursor it starts at. Flat
 * and grouped views reach a block of the window by the same walk (D-P3-21).
 */
import type { BlockRun } from "./flights";

export interface CursorWalk {
  /** The blocks to plan: the wanted ones and those that lead to the first missing one. */
  readonly blocks: readonly number[];
  /** Blocks that are up to date but have to be read again for the cursor they end with. */
  readonly reread: { readonly from: number; readonly to: number } | undefined;
}

export const walkCursors = (
  wanted: readonly number[],
  isMissing: (block: number) => boolean,
  isReady: (block: number) => boolean,
  canStart: (block: number) => boolean,
): CursorWalk => {
  const blocks = [...wanted].sort((a, b) => a - b);
  const target = blocks.find(isMissing);
  if (target === undefined) return { blocks, reread: undefined };
  let from = target;
  while (from > 0 && !canStart(from)) from -= 1;
  const reread = from !== target && isReady(from) ? { from, to: target - 1 } : undefined;
  for (let b = from; b < target; b += 1) if (!blocks.includes(b)) blocks.push(b);
  return { blocks: blocks.sort((a, b) => a - b), reread };
};

/** One request at a time: the first run whose cursor is known. */
export const firstStartable = (
  runs: readonly BlockRun[],
  canStart: (block: number) => boolean,
): readonly BlockRun[] =>
  runs
    .filter((run) => canStart(run.first))
    .sort((a, b) => a.first - b.first)
    .slice(0, 1);
