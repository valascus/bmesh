import { describe, expect, it } from "vitest";
import { FINANCE_TONES, type FinanceTone, toneClassName } from "./tones";

describe("finance tones", () => {
  it("exposes the closed five-tone set", () => {
    expect(FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });

  it("maps a tone to its hbfs-grid-cell-tone-* class", () => {
    const tones: FinanceTone[] = [...FINANCE_TONES];
    expect(tones.map(toneClassName)).toEqual([
      "hbfs-grid-cell-tone-danger",
      "hbfs-grid-cell-tone-success",
      "hbfs-grid-cell-tone-warning",
      "hbfs-grid-cell-tone-info",
      "hbfs-grid-cell-tone-neutral",
    ]);
  });
});
