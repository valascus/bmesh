// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BMeshSelectAllBanner } from "./select-all-banner";

afterEach(() => cleanup());

const ctx = {
  visible: true,
  isAllMatching: false,
  canSelectAll: true,
  selectAllLabel: "Select all 1000",
  selectedCount: 2,
  selectedCountPrecision: "exact" as const,
  selectAll: vi.fn(),
  clear: vi.fn(),
};

describe("BMeshSelectAllBanner", () => {
  it("renders the precision-driven select-all action and calls selectAll on click", () => {
    render(<BMeshSelectAllBanner context={ctx} />);
    const button = screen.getByRole("button", { name: "Select all 1000" });
    button.click();
    expect(ctx.selectAll).toHaveBeenCalledTimes(1);
  });

  it("T-SL-66 says when the number of selected rows is not certain, or not known", () => {
    const { rerender } = render(<BMeshSelectAllBanner context={ctx} />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    rerender(
      <BMeshSelectAllBanner context={{ ...ctx, selectedCountPrecision: "approximate" as const }} />,
    );
    expect(screen.getByText("About 2 selected")).toBeTruthy();
    rerender(
      <BMeshSelectAllBanner
        context={{ ...ctx, selectedCount: undefined, selectedCountPrecision: "none" as const }}
      />,
    );
    expect(screen.getByText("Rows selected")).toBeTruthy();
  });

  it("renders nothing when not visible", () => {
    const { container } = render(<BMeshSelectAllBanner context={{ ...ctx, visible: false }} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a clear action when the selection is already all-matching", () => {
    const clearCtx = { ...ctx, isAllMatching: true, clear: vi.fn() };
    render(<BMeshSelectAllBanner context={clearCtx} />);
    const button = screen.getByRole("button", { name: "Clear selection" });
    button.click();
    expect(clearCtx.clear).toHaveBeenCalledTimes(1);
    expect(screen.getByText("All matching rows selected")).toBeTruthy();
  });
});
