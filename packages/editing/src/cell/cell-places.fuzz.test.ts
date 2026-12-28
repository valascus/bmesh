/** The places of the rows of `cell-session.fuzz.harness.ts`, with the same variables: the rest of `cell-session.fuzz.test.ts`. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FOUND_PLACES,
  FROM,
  LIST_RUNS,
  ONE,
  placed,
  PLACES,
  runPlaces,
  RUNS,
} from "./cell-session.fuzz.harness";

// `saveTimeout`; promises, frames and `setImmediate` are real.
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());

const MODES = [false, true].flatMap((fails) =>
  (["polled", "live", "deferred"] as const).map((mode) => [mode, fails] as const),
);

describe("T-ED-13 random edits, answers, patches and views against a model", () => {
  for (const [mode, fails] of MODES) {
    it(`T-ED-29 the rows of a long list are the server's, without a gap or a double (${mode}${fails ? ", reads fail" : ""})`, async () => {
      const seeds =
        ONE === undefined
          ? [...FOUND_PLACES, ...Array.from({ length: LIST_RUNS }, (_, i) => FROM + i)]
          : [Number(ONE)];
      const failed: string[][] = [];
      for (const seed of seeds) {
        const problems = await runPlaces(seed, mode, fails);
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
      `Places: ${PLACES.map((state) => `${state} ${placed.get(state) ?? 0}`).join(", ")}`,
    );
    expect(PLACES.filter((state) => !placed.has(state))).toEqual([]);
  });
});
