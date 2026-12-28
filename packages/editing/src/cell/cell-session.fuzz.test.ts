/** The cells of `cell-session.fuzz.harness.ts`: `BMESH_EDIT_SEED`, `BMESH_EDIT_FROM` and `BMESH_EDIT_RUNS` choose the seeds. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOUND, FROM, ONE, reached, run, RUNS, STATES, swapped } from "./cell-session.fuzz.harness";

// `saveTimeout`; promises, frames and `setImmediate` are real.
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

const MODES = [false, true].flatMap((fails) =>
  (["polled", "live", "deferred"] as const).map((mode) => [mode, fails] as const),
);

describe("T-ED-13 random edits, answers, patches and views against a model", () => {
  for (const [mode, fails] of MODES) {
    it(`after every step an unmarked cell is the server's (${mode}${fails ? ", reads fail" : ""})`, async () => {
      const seeds =
        ONE === undefined
          ? [...FOUND, ...Array.from({ length: RUNS }, (_, i) => FROM + i)]
          : [Number(ONE)];
      const failed: string[][] = [];
      for (const seed of seeds) {
        const problems = await run(seed, mode, fails);
        if (problems.length > 0) failed.push(problems);
      }
      if (failed.length > 0) {
        console.info(
          `Failed ${failed.length}: ${failed.map((each) => each.slice(0, 2).join(": ")).join("\n")}`,
        );
      }
      expect(failed[0] ?? []).toEqual([]);
    }, 180_000);
  }
  it("reaches every state that matters", () => {
    if (ONE !== undefined || RUNS < 100) return;
    console.info(
      `States: ${STATES.map((state) => `${state} ${reached.get(state) ?? 0}`).join(", ")}`,
    );
    expect(STATES.filter((state) => !reached.has(state))).toEqual([]);
    expect(swapped.other).toBeGreaterThan(20);
  });
});
