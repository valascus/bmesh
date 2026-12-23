import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { resolveGridState, type GridStateInput } from "./slots";

/** The content of the state, for a body without slots of the app. */
const renderGridOverlay = (input: Partial<GridStateInput<unknown>>) =>
  resolveGridState({
    queryState: { kind: "idle" },
    rowCount: 0,
    slots: {},
    retry: () => {},
    empty: { hasFilter: false, activeSlots: [], clearFilters: () => {} },
    ...input,
  })?.content;

describe("BMesh slots", () => {
  it("renders the default skeleton when loading without rows", () => {
    render(
      <>{renderGridOverlay({ queryState: { kind: "loading", viewQueryKey: "v" }, rowCount: 0 })}</>,
    );

    expect(document.querySelector(".bmesh-loading-skeleton")).toBeTruthy();
  });

  it("renders the default error banner when the grid has no rows", () => {
    render(
      <>
        {renderGridOverlay({
          queryState: {
            kind: "error",
            viewQueryKey: "v",
            error: { kind: "adapter", message: "Failed" },
          },
          rowCount: 0,
        })}
      </>,
    );

    expect(screen.getByRole("alert").textContent).toBe("FailedTry again");
  });

  it("T-ST-05 renders an inline Try again for a block error while rows stay on screen", () => {
    const retry = vi.fn();
    const { container } = render(
      <>
        {renderGridOverlay({
          queryState: {
            kind: "success",
            viewQueryKey: "v",
            fetchedAt: 1,
            blockError: { kind: "timeout", message: "Slow block" },
          },
          rowCount: 1,
          retry,
        })}
      </>,
    );

    const scoped = within(container);
    expect(scoped.getByRole("alert").textContent).toContain("Slow block");
    fireEvent.click(scoped.getByRole("button"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("renders the default empty state after a successful empty load", () => {
    render(
      <>
        {renderGridOverlay({
          queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
          rowCount: 0,
        })}
      </>,
    );

    expect(screen.getByRole("status").textContent).toBe("No rows yet.");
  });

  it("uses consumer-provided slots before defaults", () => {
    render(
      <>
        {renderGridOverlay({
          queryState: { kind: "loading", viewQueryKey: "v" },
          rowCount: 0,
          slots: { renderLoading: () => <div data-testid="custom-loading" /> },
        })}
      </>,
    );

    expect(screen.getByTestId("custom-loading")).toBeTruthy();
  });
});
