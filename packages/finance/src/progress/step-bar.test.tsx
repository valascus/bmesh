import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StepBar } from "./step-bar";

afterEach(() => cleanup());

const steps = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-bmesh-finance-step]"),
];

describe("T-SUM-06: StepBar", () => {
  it("draws one segment per step: done strong, current soft, the rest empty", () => {
    const { container } = render(<StepBar count={4} done={2} current={2} />);
    const segments = steps(container);
    expect(segments.map((s) => s.getAttribute("data-bmesh-finance-step"))).toEqual([
      "done",
      "done",
      "current",
      "pending",
    ]);
    expect(segments.map((s) => s.className)).toEqual([
      expect.stringContaining("bmesh-cell-finance-bar-strong"),
      expect.stringContaining("bmesh-cell-finance-bar-strong"),
      expect.stringContaining("bmesh-cell-finance-bar-soft"),
      expect.stringContaining("bmesh-cell-finance-bar-empty"),
    ]);
  });

  it("is aria-hidden, 4 px high, with 4 px minimum-width flexible segments", () => {
    const { container } = render(<StepBar count={3} done={3} current={null} />);
    const root = container.querySelector<HTMLElement>("[data-bmesh-finance-bar]");
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(root?.style.blockSize).toBe("4px");
    for (const segment of steps(container)) {
      expect(segment.style.minInlineSize).toBe("4px");
      expect(segment.style.flex).toBe("1 1 0px");
    }
    expect(steps(container).every((s) => s.getAttribute("data-bmesh-finance-step") === "done")).toBe(
      true,
    );
  });

  it("returned and not-started bars are all empty (no current)", () => {
    const { container } = render(<StepBar count={3} done={0} current={null} />);
    expect(
      steps(container).every((s) => s.getAttribute("data-bmesh-finance-step") === "pending"),
    ).toBe(true);
  });

  it("clamps: 16 steps draw, 17 or more draw nothing (the caption carries the figure)", () => {
    const sixteen = render(<StepBar count={16} done={4} current={4} />);
    expect(steps(sixteen.container)).toHaveLength(16);
    cleanup();
    const seventeen = render(<StepBar count={17} done={4} current={4} />);
    expect(seventeen.container.firstChild).toBeNull();
    cleanup();
    expect(render(<StepBar count={0} done={0} current={null} />).container.firstChild).toBeNull();
  });
});
