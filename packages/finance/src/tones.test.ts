import { describe, expect, it } from "vitest";
import { FINANCE_TONES, type FinanceTone, toneClassName } from "./tones";

describe("finance tones", () => {
  it("exposes the closed five-tone set", () => {
    expect(FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });

  it("maps a tone to its bgrid-cell-tone-* class", () => {
    const tones: FinanceTone[] = [...FINANCE_TONES];
    expect(tones.map(toneClassName)).toEqual([
      "bgrid-cell-tone-danger",
      "bgrid-cell-tone-success",
      "bgrid-cell-tone-warning",
      "bgrid-cell-tone-info",
      "bgrid-cell-tone-neutral",
    ]);
  });
});
