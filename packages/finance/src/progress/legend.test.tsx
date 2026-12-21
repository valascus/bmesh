import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MatchBarLegend, SignOffLegend } from "./legend";

afterEach(() => cleanup());

describe("T-A11Y-06 (unit part): distinct legend names", () => {
  it("names the two lists differently", () => {
    render(
      <>
        <MatchBarLegend />
        <SignOffLegend />
      </>,
    );
    const lists = screen.getAllByRole("list");
    expect(lists.map((list) => list.getAttribute("aria-label"))).toEqual([
      "Key to the match bar",
      "Key to the sign-off steps",
    ]);
    expect(screen.getByRole("list", { name: "Key to the match bar" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Key to the sign-off steps" })).toBeTruthy();
  });

  it("lists the entries as text, with decorative dots", () => {
    const { container } = render(
      <>
        <MatchBarLegend />
        <SignOffLegend />
      </>,
    );
    expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Auto-matched",
      "Manually matched",
      "Tagged",
      "Untagged",
      "Signed",
      "Awaiting",
      "Not reached",
    ]);
    for (const dot of container.querySelectorAll(".bmesh-cell-finance-legend-dot")) {
      expect(dot.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("takes the names from the message catalog", () => {
    render(<SignOffLegend messages={{ "finance.legend.signOffSteps": "Légende des étapes" }} />);
    expect(screen.getByRole("list", { name: "Légende des étapes" })).toBeTruthy();
  });
});
