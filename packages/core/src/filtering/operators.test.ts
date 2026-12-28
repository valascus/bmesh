import { expect, it } from "vitest";
import { allOperators, Operator } from "./operators";

it("the list of operators has each one, in the order of the object", () => {
  expect(allOperators).toEqual(Object.values(Operator));
});
