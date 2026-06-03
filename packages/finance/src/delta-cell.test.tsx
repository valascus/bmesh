import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DeltaCell } from "./delta-cell";

afterEach(() => cleanup());

describe("DeltaCell", () => {
  it("renders a positive delta as success with an up arrow", () => {
    render(<DeltaCell value={12} />);
    const badge = screen.getByLabelText("Up 12");
    expect(badge.classList.contains("hbfs-grid-cell-tone-success")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("up");
    expect(badge.querySelector("[aria-hidden='true']")).not.toBeNull();
    expect(badge.textContent).toContain("12");
  });

  it("renders a negative delta as danger with a down arrow", () => {
    render(<DeltaCell value={-4} />);
    const badge = screen.getByLabelText("Down -4");
    expect(badge.classList.contains("hbfs-grid-cell-tone-danger")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("down");
  });

  it("renders zero (and -0) as neutral with no arrow", () => {
    render(<DeltaCell value={-0} />);
    const badge = screen.getByLabelText("No change 0");
    expect(badge.classList.contains("hbfs-grid-cell-tone-neutral")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("none");
    expect(badge.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("renders NaN as an empty neutral badge with no arrow", () => {
    render(<DeltaCell value={NaN} />);
    const badge = screen.getByLabelText("No value");
    expect(badge.classList.contains("hbfs-grid-cell-tone-neutral")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("empty");
    expect(badge.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("inverts the tone mapping when invert is set", () => {
    render(<DeltaCell value={12} invert />);
    expect(screen.getByLabelText("Up 12").classList.contains("hbfs-grid-cell-tone-danger")).toBe(
      true,
    );
  });

  it("honours an explicit tone override without changing the arrow", () => {
    render(<DeltaCell value={12} tone="info" />);
    const badge = screen.getByLabelText("Up 12");
    expect(badge.classList.contains("hbfs-grid-cell-tone-info")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("up");
  });

  it("lets an explicit tone win over invert", () => {
    render(<DeltaCell value={12} invert tone="warning" />);
    const badge = screen.getByLabelText("Up 12");
    expect(badge.classList.contains("hbfs-grid-cell-tone-warning")).toBe(true);
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("up");
  });

  it("folds a currency-formatted text into both the visible badge and the aria-label", () => {
    render(<DeltaCell value={1200} text="$1,200" />);
    // aria-label must not drift from the displayed currency string.
    const badge = screen.getByLabelText("Up $1,200");
    expect(badge.textContent).toContain("$1,200");
    expect(badge.textContent).not.toContain("1200");
    expect(badge.getAttribute("data-hbfs-grid-cell-finance-state")).toBe("up");
  });

  it("folds text into the down aria-label too", () => {
    render(<DeltaCell value={-1200} text="-$1,200" />);
    const badge = screen.getByLabelText("Down -$1,200");
    expect(badge.textContent).toContain("-$1,200");
  });

  it("folds text into the no-change aria-label", () => {
    render(<DeltaCell value={0} text="$0.00" />);
    const badge = screen.getByLabelText("No change $0.00");
    expect(badge.textContent).toContain("$0.00");
    expect(badge.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("keeps the no-value label for empty values even when text is supplied", () => {
    render(<DeltaCell value={NaN} text="$0.00" />);
    expect(screen.getByLabelText("No value")).not.toBeNull();
  });
});
