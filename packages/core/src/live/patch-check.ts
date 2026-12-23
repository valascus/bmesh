/** Development check of the contract of structural patches (see `Patch`). */
import type { Block } from "../fetch/block-cache";
import type { FetchScheduler, GridContext } from "../grid/internal/seams";
import type { LivePatch } from "./patch";

const MAX_CHECKED = 200;

/**
 * True when these inserts, deletes and moves cannot be successive steps. `placeOf` gives the place of
 * a loaded row before the first of them, and its block. A block may be older or newer than the
 * patches, but then the indices of all its rows are off by the same number.
 */
export const contradicts = <TRow>(
  patches: readonly LivePatch<TRow>[],
  placeOf: (rowId: string) => { readonly place: number; readonly block: unknown } | undefined,
): boolean => {
  const steps: { out?: number; into?: number }[] = [];
  const offs = new Map<unknown, number>();
  for (const patch of patches.slice(0, MAX_CHECKED)) {
    if (patch.kind === "row-insert") steps.push({ into: patch.index });
    if (patch.kind !== "row-delete" && patch.kind !== "row-move") continue;
    const out = patch.kind === "row-move" ? patch.fromIndex : patch.index;
    const at = placeOf(patch.rowId);
    if (at !== undefined) {
      let { place } = at;
      for (const step of steps) {
        if (step.out !== undefined && step.out < place) place -= 1;
        if (step.into !== undefined && step.into <= place) place += 1;
      }
      const off = offs.get(at.block) ?? out - place;
      if (out - place !== off) return true;
      offs.set(at.block, off);
    }
    steps.push(patch.kind === "row-move" ? { out, into: patch.toIndex } : { out });
  }
  return false;
};

/** Warns about patches that cannot be steps from the list as it is now, or as `placeNow` says. */
export const reportContradictions = <TRow>(
  {
    ctx,
    fetch,
    query,
  }: {
    readonly ctx: Pick<GridContext<TRow>, "diagnostics">;
    readonly fetch: Partial<Pick<FetchScheduler<TRow>, "cache">>;
    readonly query: { isGrouped(): boolean; rowKey(): string };
  },
  patches: readonly LivePatch<TRow>[],
  placeNow = (_rowId: string, place: number, _block: Block<TRow>): number => place,
): void => {
  const placeOf = (rowId: string) => {
    // Rows of a sort that was taken back can be there still: they have the places of the other order.
    const at = fetch.cache
      ?.locate(rowId)
      .filter(({ block }) => block.key.queryKey === query.rowKey())
      .at(-1);
    if (!at) return undefined;
    const place = placeNow(rowId, at.block.start + at.index, at.block);
    return place < 0 ? undefined : { place, block: at.block };
  };
  if (query.isGrouped() || !contradicts(patches, placeOf)) return;
  const message =
    "Live patches contradict each other: an index refers to the list after the patches before it, and a row that only shifts is not a move.";
  ctx.diagnostics.warn({ kind: "contradicting-patches", message });
};
