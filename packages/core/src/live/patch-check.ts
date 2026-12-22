/** Development check of the contract of structural patches (see `Patch`). */
import type { LivePatch } from "./patch";

const MAX_CHECKED = 200;

/**
 * True when the inserts, deletes and moves of one push cannot be successive steps. `placeOf` gives the
 * place of a loaded row before the push. The rows on screen may be older or newer than the push, but
 * then every index is off by the same number.
 */
export const contradicts = <TRow>(
  patches: readonly LivePatch<TRow>[],
  placeOf: (rowId: string) => number | undefined,
): boolean => {
  const steps: { out?: number; into?: number }[] = [];
  let off: number | undefined;
  for (const patch of patches.slice(0, MAX_CHECKED)) {
    if (patch.kind === "row-insert") steps.push({ into: patch.index });
    if (patch.kind !== "row-delete" && patch.kind !== "row-move") continue;
    const out = patch.kind === "row-move" ? patch.fromIndex : patch.index;
    let place = placeOf(patch.rowId);
    if (place !== undefined) {
      for (const step of steps) {
        if (step.out !== undefined && step.out < place) place -= 1;
        if (step.into !== undefined && step.into <= place) place += 1;
      }
      off ??= out - place;
      if (out - place !== off) return true;
    }
    steps.push(patch.kind === "row-move" ? { out, into: patch.toIndex } : { out });
  }
  return false;
};
