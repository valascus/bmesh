// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridToolbarContext } from "@hbfs-grid/react";
import { HBFSGridBulkToolbar } from "./bulk-toolbar";

afterEach(() => cleanup());

const context = {
  selection: { count: 3, precision: "exact", isAllMatching: false, clear: vi.fn() },
  bulkActions: [{ id: "x", label: "Write off", scope: "bulk", onClick: vi.fn() }],
  runBulkAction: vi.fn(),
  resolveBulkAction: () => ({ visible: true, disabled: false }),
  isBulkActionPending: () => false,
  messages: (_k: string, fallback: string) => fallback,
} as unknown as GridToolbarContext<{ id: string }>;

describe("HBFSGridBulkToolbar", () => {
  it("shows the selection count and runs a bulk action", () => {
    render(<HBFSGridBulkToolbar context={context} />);
    expect(screen.getByText(/3 selected/i)).toBeTruthy();
    screen.getByRole("button", { name: "Write off" }).click();
    expect(context.runBulkAction).toHaveBeenCalledWith(context.bulkActions[0]);
  });

  it("renders nothing when nothing is selected", () => {
    const empty = { ...context, selection: { ...context.selection, count: 0 } } as typeof context;
    const { container } = render(<HBFSGridBulkToolbar context={empty} />);
    expect(container.firstChild).toBeNull();
  });

  it("marks a bulk action button aria-busy and disabled while it is pending", () => {
    const pending = {
      ...context,
      isBulkActionPending: (id: string) => id === "x",
    } as typeof context;
    render(<HBFSGridBulkToolbar context={pending} />);
    const button = screen.getByRole("button", { name: "Write off" }) as HTMLButtonElement;
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.disabled).toBe(true);
  });
});
