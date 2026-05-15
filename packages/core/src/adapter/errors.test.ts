import { describe, expect, it } from "vitest";
import { gridError } from "./errors";

describe("gridError", () => {
  it("includes cause only when one is supplied", () => {
    const cause = new Error("boom");

    expect(gridError("adapter", "failed", cause)).toEqual({
      kind: "adapter",
      message: "failed",
      cause,
    });
    expect(gridError("adapter", "failed")).toEqual({
      kind: "adapter",
      message: "failed",
    });
  });

  it("supports lifecycle error kind", () => {
    expect(gridError("lifecycle", "Grid has been destroyed.")).toEqual({
      kind: "lifecycle",
      message: "Grid has been destroyed.",
    });
  });
});
