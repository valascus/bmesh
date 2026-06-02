// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BGridConfirmDialog } from "./confirm-dialog";

afterEach(() => cleanup());

describe("BGridConfirmDialog", () => {
  it("renders the request label and routes confirm/cancel through state", () => {
    const resolve = vi.fn();
    render(
      <BGridConfirmDialog
        state={{
          pending: { actionId: "delete", label: "Delete row" },
          request: vi.fn(),
          resolve,
          dismiss: vi.fn(),
        }}
      />,
    );
    expect(screen.getByText("Delete row")).toBeTruthy();
    screen.getByRole("button", { name: /confirm/i }).click();
    expect(resolve).toHaveBeenCalledWith(true);
    screen.getByRole("button", { name: /cancel/i }).click();
    expect(resolve).toHaveBeenCalledWith(false);
  });

  it("renders nothing when there is no pending request", () => {
    const { container } = render(
      <BGridConfirmDialog
        state={{ pending: undefined, request: vi.fn(), resolve: vi.fn(), dismiss: vi.fn() }}
      />,
    );
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
