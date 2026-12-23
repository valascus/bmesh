import { describe, expect, it } from "vitest";
import { resolveConfidence, resolveDelta, resolveStatus } from "./finance-values";

describe("resolveStatus", () => {
  const values = {
    matched: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
  } as const;

  it("resolves a known status to its tone and label", () => {
    expect(resolveStatus("matched", values)).toEqual({
      kind: "known",
      tone: "success",
      text: "Matched",
      ariaLabel: "Matched",
    });
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "treats %s as any other unknown status",
    (value) => {
      expect(resolveStatus(value, values)).toEqual({
        kind: "unknown",
        tone: "neutral",
        text: value,
        ariaLabel: value,
      });
    },
  );

  it("knows a status that is called like an inherited property", () => {
    const own = { constructor: { tone: "success", label: "Constructor" } } as const;
    expect(resolveStatus("constructor", own).text).toBe("Constructor");
  });

  it("treats null/undefined as empty + neutral with a no-value label", () => {
    expect(resolveStatus(null, values)).toEqual({
      kind: "empty",
      tone: "neutral",
      text: "",
      ariaLabel: "No value",
    });
    expect(resolveStatus(undefined, values)).toEqual({
      kind: "empty",
      tone: "neutral",
      text: "",
      ariaLabel: "No value",
    });
  });

  it("treats an unknown status as neutral with the raw value as text and label", () => {
    expect(resolveStatus("frozen", values)).toEqual({
      kind: "unknown",
      tone: "neutral",
      text: "frozen",
      ariaLabel: "frozen",
    });
  });
});

describe("resolveDelta", () => {
  it("maps positive to success up, negative to danger down, zero to neutral none", () => {
    expect(resolveDelta(5)).toMatchObject({ tone: "success", direction: "up", text: "5" });
    expect(resolveDelta(-5)).toMatchObject({ tone: "danger", direction: "down", text: "-5" });
    expect(resolveDelta(0)).toMatchObject({ tone: "neutral", direction: "none", text: "0" });
  });

  it("treats -0 as zero via Object.is, not value < 0", () => {
    expect(resolveDelta(-0)).toMatchObject({ tone: "neutral", direction: "none" });
  });

  it("treats NaN as neutral with no arrow and an empty text", () => {
    expect(resolveDelta(NaN)).toEqual({
      kind: "empty",
      tone: "neutral",
      direction: "none",
      text: "",
      ariaLabel: "No value",
    });
  });

  it("treats null/undefined as empty neutral none", () => {
    expect(resolveDelta(null)).toMatchObject({ kind: "empty", direction: "none", text: "" });
    expect(resolveDelta(undefined)).toMatchObject({ kind: "empty", direction: "none", text: "" });
  });

  it("treats Infinity/-Infinity as no value, not an 'Infinity' delta", () => {
    expect(resolveDelta(Infinity)).toEqual({
      kind: "empty",
      tone: "neutral",
      direction: "none",
      text: "",
      ariaLabel: "No value",
    });
    expect(resolveDelta(-Infinity)).toEqual({
      kind: "empty",
      tone: "neutral",
      direction: "none",
      text: "",
      ariaLabel: "No value",
    });
  });

  it("inverts the success/danger mapping when invert is set", () => {
    expect(resolveDelta(5, { invert: true })).toMatchObject({ tone: "danger", direction: "up" });
    expect(resolveDelta(-5, { invert: true })).toMatchObject({
      tone: "success",
      direction: "down",
    });
  });

  it("honours an explicit tone override without changing the arrow", () => {
    expect(resolveDelta(5, { tone: "info" })).toMatchObject({ tone: "info", direction: "up" });
  });
});

describe("resolveConfidence", () => {
  it("clamps to [0,1]", () => {
    expect(resolveConfidence(1.7)).toMatchObject({ value: 1, kind: "value" });
    expect(resolveConfidence(-0.3)).toMatchObject({ value: 0, kind: "value" });
    expect(resolveConfidence(0.42)).toMatchObject({ value: 0.42, kind: "value" });
  });

  it("formats the percent text and aria label for a value", () => {
    expect(resolveConfidence(0.42)).toMatchObject({ text: "42%", ariaLabel: "Confidence 42%" });
  });

  it("treats NaN/null/undefined as zero fill with an unknown-confidence label", () => {
    for (const input of [NaN, null, undefined]) {
      expect(resolveConfidence(input)).toEqual({
        kind: "unknown",
        value: 0,
        text: "",
        ariaLabel: "Unknown confidence",
      });
    }
  });
});
