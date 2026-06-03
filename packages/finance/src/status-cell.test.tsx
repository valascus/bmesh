import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StatusCell } from "./status-cell";

const values = {
  matched: { tone: "success", label: "Matched" },
  review: { tone: "warning", label: "Needs review" },
} as const;

afterEach(() => cleanup());

describe("StatusCell", () => {
  it("renders a known status with tone class, finance-state hook, and text", () => {
    render(<StatusCell value="matched" values={values} />);
    const badge = screen.getByText("Matched");
    expect(badge.classList.contains("hbfs-grid-cell-finance")).toBe(true);
    expect(badge.classList.contains("hbfs-grid-cell-tone-success")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("known");
    expect(badge.getAttribute("aria-label")).toBe("Matched");
  });

  it("renders an unknown status as neutral with the raw value", () => {
    render(<StatusCell value="frozen" values={values} />);
    const badge = screen.getByLabelText("frozen");
    expect(badge.classList.contains("hbfs-grid-cell-tone-neutral")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("unknown");
    expect(badge.textContent).toBe("frozen");
  });

  it("renders null as an empty neutral badge with a no-value label", () => {
    render(<StatusCell value={null} values={values} />);
    const badge = screen.getByLabelText("No value");
    expect(badge.classList.contains("hbfs-grid-cell-tone-neutral")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("empty");
    expect(badge.textContent).toBe("");
  });
});
