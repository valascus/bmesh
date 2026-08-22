import { describe, expect, it } from "vitest";
import { FINANCE_TONES, type FinanceTone, toneClassName } from "./tones";

describe("finance tones", () => {
  it("exposes the closed five-tone set", () => {
    expect(FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });

  it("maps a tone to its bmesh-cell-tone-* class", () => {
    const tones: FinanceTone[] = [...FINANCE_TONES];
    expect(tones.map(toneClassName)).toEqual([
      "bmesh-cell-tone-danger",
      "bmesh-cell-tone-success",
      "bmesh-cell-tone-warning",
      "bmesh-cell-tone-info",
      "bmesh-cell-tone-neutral",
    ]);
  });
});
