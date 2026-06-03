import { describe, expect, it } from "vitest";
import en from "./en.json" with { type: "json" };
import { defaultMessages } from "./messages";

describe("en.json catalog completeness", () => {
  it("has exactly the same keys as defaultMessages (no orphans either way)", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(defaultMessages).sort());
  });

  it("matches defaultMessages values verbatim", () => {
    expect(en).toEqual(defaultMessages);
  });
});
