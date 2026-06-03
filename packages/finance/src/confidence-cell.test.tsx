import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConfidenceCell } from "./confidence-cell";

afterEach(() => cleanup());

describe("ConfidenceCell", () => {
  it("binds the clamped value to --hbfs-grid-confidence-value and labels the percent", () => {
    render(<ConfidenceCell value={0.42} />);
    const bar = screen.getByRole("img", { name: "Confidence 42%" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 0.42");
    expect(bar.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("value");
    expect(bar.textContent).toContain("42%");
  });

  it("clamps an out-of-range value to [0,1]", () => {
    render(<ConfidenceCell value={1.7} />);
    const bar = screen.getByRole("img", { name: "Confidence 100%" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 1");
  });

  it("renders NaN/null as zero fill with an unknown-confidence label", () => {
    render(<ConfidenceCell value={null} />);
    const bar = screen.getByRole("img", { name: "Unknown confidence" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 0");
    expect(bar.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("unknown");
    expect(bar.querySelector(".hbfs-grid-cell-finance-confidence-text")?.textContent).toBe("");
  });
});
