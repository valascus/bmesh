/** Development check of the contract of structural patches (see `Patch`). */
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
