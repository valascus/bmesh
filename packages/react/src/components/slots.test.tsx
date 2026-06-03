import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderGridOverlay } from "./slots";

describe("HBFSGrid slots", () => {
  it("renders the default skeleton when loading without rows", () => {
    render(
      <>{renderGridOverlay({ queryState: { kind: "loading", viewQueryKey: "v" }, rowCount: 0 })}</>,
    );

    expect(document.querySelector(".hbfs-grid-loading-skeleton")).toBeTruthy();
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

    expect(screen.getByRole("alert").textContent).toBe("Failed");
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

    expect(screen.getByRole("status").textContent).toBe("No rows match.");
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
