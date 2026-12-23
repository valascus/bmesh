// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridToolbarContext } from "@bmesh/react";
import { BMeshBulkToolbar } from "./bulk-toolbar";

afterEach(() => cleanup());

const context = {
  api: { getSnapshot: () => ({ rows: [] }) },
  selection: {
    count: 3,
    precision: "exact",
    isAllMatching: false,
    resolving: false,
    clear: vi.fn(),
  },
  bulkActions: [{ id: "x", label: "Write off", scope: "bulk", onClick: vi.fn() }],
  runBulkAction: vi.fn(),
  resolveBulkAction: () => ({ visible: true, disabled: false }),
  isBulkActionPending: () => false,
  messages: (_k: string, fallback: string) => fallback,
} as unknown as GridToolbarContext<{ id: string }>;

describe("BMeshBulkToolbar", () => {
  it("shows the selection count and runs a bulk action", () => {
    render(<BMeshBulkToolbar context={context} />);
    expect(screen.getByText(/3 selected/i)).toBeTruthy();
    screen.getByRole("button", { name: "Write off" }).click();
    expect(context.runBulkAction).toHaveBeenCalledWith(context.bulkActions[0]);
  });

  it("renders nothing when nothing is selected", () => {
    const empty = { ...context, selection: { ...context.selection, count: 0 } } as typeof context;
    const { container } = render(<BMeshBulkToolbar context={empty} />);
    expect(container.firstChild).toBeNull();
  });

  it("T-SL-68 says how many rows are selected, as certain as the count is", () => {
    const bar = (selection: object) =>
      ({ ...context, selection: { ...context.selection, ...selection } }) as typeof context;
    const { rerender } = render(<BMeshBulkToolbar context={bar({ isAllMatching: true })} />);
    expect(screen.getByText("All matching rows selected")).toBeTruthy();
    rerender(<BMeshBulkToolbar context={bar({ count: 98 })} />);
    expect(screen.getByText("98 selected")).toBeTruthy();
    rerender(<BMeshBulkToolbar context={bar({ count: 98, precision: "approximate" })} />);
    expect(screen.getByText("About 98 selected")).toBeTruthy();
    rerender(<BMeshBulkToolbar context={bar({ resolving: true })} />);
    expect(screen.getByText("Selecting rows… Press Esc to cancel.")).toBeTruthy();
  });

  it("marks a bulk action button aria-busy and disabled while it is pending, and keeps its focus", () => {
    const pending = {
      ...context,
      isBulkActionPending: (id: string) => id === "x",
    } as typeof context;
    render(<BMeshBulkToolbar context={pending} />);
    const button = screen.getByRole("button", { name: "Write off" }) as HTMLButtonElement;
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // Not `disabled`, which would drop the focus to the page.
    button.focus();
    expect(document.activeElement).toBe(button);
    vi.mocked(context.runBulkAction).mockClear();
    button.click();
    expect(context.runBulkAction).not.toHaveBeenCalled();
  });
});
