import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PinnedColumnPane } from "./pinned-column-pane";

describe("<PinnedColumnPane>", () => {
  it("marks the start pane with logical pinned metadata", () => {
    render(
      <PinnedColumnPane side="start">
        <span>start</span>
      </PinnedColumnPane>,
    );

    const pane = screen.getByText("start").parentElement;
    expect(pane?.className).toContain("hbfs-grid-pane-start");
    expect(pane?.getAttribute("data-pinned-pane")).toBe("start");
  });

  it("marks the end pane with logical pinned metadata", () => {
    render(
      <PinnedColumnPane side="end">
        <span>end</span>
      </PinnedColumnPane>,
    );

    const pane = screen.getByText("end").parentElement;
    expect(pane?.className).toContain("hbfs-grid-pane-end");
    expect(pane?.getAttribute("data-pinned-pane")).toBe("end");
  });
});
