/** `cell-session.fuzz.test.ts` for a grid that got `editing`: see `entry.harness.ts`. */
import "./entry.harness.on";
import "./cell-session.fuzz.test";
import { expect, it } from "vitest";
import { ONE, renewed, RUNS } from "./cell-session.fuzz.harness";

it("T-ED-50 some of them went on in a new grid, over the same source and over another one", () => {
  if (ONE !== undefined || RUNS < 100) return;
  expect(Math.min(renewed.same, renewed.other)).toBeGreaterThan(20);
});
