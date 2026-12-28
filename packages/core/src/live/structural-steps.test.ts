/** The contract of structural patches: successive steps, and no move for a row that only shifts. */
import { describe, expect, it } from "vitest";
import { prng } from "../fetch/soak.harness";
import type { Patch } from "./patch";
import { structuralSteps } from "./structural-steps";

interface Row {
  id: string;
}
const row = (id: string): Row => ({ id });
const byId = (ids: readonly string[]) => new Map(ids.map((id) => [id, row(id)]));
const steps = (before: readonly string[], after: readonly string[]) =>
  structuralSteps(byId(before), byId(after))!;

/** Applies the patches one after the other, and checks that each finds its row where it says. */
const replay = (before: readonly string[], patches: readonly Patch<Row>[]): string[] => {
  const list = [...before];
  for (const patch of patches) {
    if (patch.kind === "row-insert") list.splice(patch.index, 0, patch.rowId);
    if (patch.kind === "row-delete") expect(list.splice(patch.index, 1)).toEqual([patch.rowId]);
    if (patch.kind === "row-move") {
      expect(list.splice(patch.fromIndex, 1)).toEqual([patch.rowId]);
      list.splice(patch.toIndex, 0, patch.rowId);
    }
  }
  return list;
};

describe("structural steps", () => {
  it("T-LV-27 one change is one step, whatever shifts", () => {
    const ids = Array.from({ length: 3_000 }, (_, i) => `r${i}`);
    expect(
      steps(
        ids,
        ids.filter((id) => id !== "r2280"),
      ),
    ).toEqual([{ kind: "row-delete", rowId: "r2280", row: row("r2280"), index: 2_280 }]);
    expect(steps(ids, ["new", ...ids])).toEqual([
      { kind: "row-insert", rowId: "new", row: row("new"), index: 0 },
    ]);
    const moved = ids.filter((id) => id !== "r5");
    moved.splice(900, 0, "r5");
    expect(steps(ids, moved)).toEqual([
      { kind: "row-move", rowId: "r5", fromIndex: 5, toIndex: 900 },
    ]);
  });

  it("T-LV-27 any two versions of a list: the steps lead from one to the other", () => {
    for (let seed = 1; seed <= 1_500; seed += 1) {
      const rand = prng(seed);
      const before = Array.from({ length: Math.floor(rand() * 12) }, (_, i) => `r${i}`);
      const after = before.filter(() => rand() > 0.25);
      for (let i = 0; i < rand() * 5; i += 1) {
        after.splice(Math.floor(rand() * (after.length + 1)), 0, `new${i}`);
      }
      const shuffles = seed % 7 === 0 ? 20 : rand() * 3;
      for (let i = 0; i < shuffles && after.length > 0; i += 1) {
        const [out] = after.splice(Math.floor(rand() * after.length), 1);
        after.splice(Math.floor(rand() * (after.length + 1)), 0, out!);
      }
      expect(replay(before, steps(before, after)), `seed ${seed}`).toEqual(after);
    }
  });

  it("T-LV-27 a list in reverse takes a step per row, or is read again when that is too many", () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => `r${i}`);
    const some = ids.slice(0, 3_000);
    const patches = steps(some, [...some].reverse());
    expect(patches).toHaveLength(2_999);
    expect(replay(some, patches)).toEqual([...some].reverse());
    expect(steps(ids, [...ids].reverse())).toBeUndefined();
  });
});
