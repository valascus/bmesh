/**
 * Row mode at random: typing, commit, cancel, open, add, duplicate, remove, paste, submit, changes by the form
 * itself, and checks that answer late, in any order, never, or with an exception. The rules are in
 * `row-mode.harness.ts`. They run over the real session and a grid; a small reference session with faults built in
 * shows that they find what they are for.
 *
 * `BMESH_ROW_FROM` and `BMESH_ROW_RUNS` choose the seeds, `BMESH_ROW_TRACE=1` adds the stack of a failure.
 */
import { expect, it } from "vitest";
import { createReferenceSession, FAULTS, type Fault } from "./row-mode.reference";
import { makeScenario, runScenario, shorten, type MountRowMode } from "./row-mode.harness";
import type { LateFormOptions } from "./late-form.harness";
import { mountSession } from "./row-grid.harness";

const FROM = Number(process.env.BMESH_ROW_FROM ?? 1);
const RUNS = Number(process.env.BMESH_ROW_RUNS ?? 1_000);

const mount =
  (fault: Fault): MountRowMode =>
  (form) => ({ session: createReferenceSession(form, fault), end: () => {} });

const firstFailure = async (
  mounted: MountRowMode,
  runs: number,
  more?: Partial<LateFormOptions>,
): Promise<string | undefined> => {
  for (let seed = FROM; seed < FROM + runs; seed += 1) {
    const scenario = makeScenario(seed);
    if ((await runScenario(mounted, scenario, more)) === undefined) continue;
    const { failure } = await shorten(mounted, scenario, more);
    return `seed ${seed}\n${failure}`;
  }
  return undefined;
};

it("late checks close, open and focus nothing that has changed since", async () => {
  expect(await firstFailure(mountSession, RUNS)).toBeUndefined();
});

it.each(FAULTS)("the test finds: %s", async (fault) => {
  expect(await firstFailure(mount(fault), 1_000)).toMatch(/=> /);
});

// What a session cannot make good: these two are the contract of the source.
it("a form that writes the errors of a late answer shows what is not true", async () => {
  const failure = await firstFailure(mountSession, 1_000, { writesOldErrors: true });
  expect(failure).toMatch(/ says "/);
});
it("a form whose restoreRow calculates nothing leaves other lines wrong after a cancel", async () => {
  const failure = await firstFailure(mountSession, 1_000, { forgetsToCalculate: true });
  expect(failure).toMatch(/the values of/);
});
