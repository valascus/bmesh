import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterResult, GridApi, GridSnapshot, NormalizedColumn } from "@hbfs-grid/core";
import type { ColumnFilterSlotContext } from "@hbfs-grid/react";
import { HBFSGridColumnFilterControl } from "./column-filter-control";

interface Row {
  id: string;
  account: string;
  amount: number;
  status: "open" | "closed";
  active: boolean;
}

const ok: AdapterResult<void> = { ok: true, value: undefined };

const accountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "account",
  copyable: true,
  column: { id: "account", field: "account", type: "string", header: "Account" },
};

const amountColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number", header: "Amount" },
};

const statusColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "status",
  copyable: true,
  column: {
    id: "status",
    field: "status",
    type: "enum",
    header: "Status",
    values: ["open", "closed"],
  },
};

const activeColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "active",
  copyable: true,
  column: { id: "active", field: "active", type: "boolean", header: "Active" },
};

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "idle" },
  locale: "en-US",
  rows: [],
  rowsStartIndex: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 400,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [accountColumn, amountColumn, statusColumn, activeColumn],
    visibleEnd: [],
    hidden: [],
    widths: { account: 120 },
    totalWidth: 120,
  },
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set() },
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const makeContext = (
  setModel = vi.fn(() => ok),
  overrides: Partial<ColumnFilterSlotContext<Row>> = {},
): ColumnFilterSlotContext<Row> => ({
  api: {} as GridApi<Row>,
  snapshot,
  column: accountColumn,
  label: "Account",
  model: undefined,
  operators: ["contains", "eq", "isNull"],
  messages: (_key, fallback) => fallback,
  setModel,
  ...overrides,
});

describe("HBFSGridColumnFilterControl", () => {
  it("does not install a document-wide focus guard observer", () => {
    const OriginalMutationObserver = globalThis.MutationObserver;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const MutationObserverMock = vi.fn(() => ({ observe, disconnect }));
    globalThis.MutationObserver = MutationObserverMock as unknown as typeof MutationObserver;

    try {
      render(<HBFSGridColumnFilterControl context={makeContext()} defaultOpen />);

      expect(MutationObserverMock).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
    } finally {
      globalThis.MutationObserver = OriginalMutationObserver;
    }
  });

  it("renders a non-modal popover", () => {
    render(<HBFSGridColumnFilterControl context={makeContext()} defaultOpen />);

    expect(screen.getByRole("button", { name: "Filter: Account" })).toBeTruthy();
    const popover = document.querySelector("[data-hbfs-grid-column-filter-popover]");
    expect(popover?.getAttribute("role")).not.toBe("dialog");
    expect(popover?.getAttribute("aria-modal")).toBeNull();
  });

  it("debounces text scalar controls and clears timers on unmount", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    const { unmount } = render(
      <HBFSGridColumnFilterControl context={makeContext(setModel)} defaultOpen />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    unmount();
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).not.toHaveBeenCalled();
  });

  it("applies text scalar controls after the debounce window", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    render(<HBFSGridColumnFilterControl context={makeContext(setModel)} defaultOpen />);

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).toHaveBeenCalledWith({ op: "contains", value: "Cash" });
  });

  it("commits boolean controls immediately without a later string commit", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    render(
      <HBFSGridColumnFilterControl
        context={makeContext(setModel, {
          column: activeColumn,
          label: "Active",
          operators: ["eq", "neq"],
        })}
        defaultOpen
      />,
    );

    fireEvent.change(screen.getByLabelText("Active"), { target: { value: "true" } });
    act(() => vi.advanceTimersByTime(300));

    expect(setModel).toHaveBeenCalledWith({ op: "eq", value: true });
    expect(setModel).not.toHaveBeenCalledWith({ op: "eq", value: "true" });
  });

  it("does not offer list operators for non-enum default controls", () => {
    render(
      <HBFSGridColumnFilterControl
        context={makeContext(
          vi.fn(() => ok),
          {
            column: amountColumn,
            label: "Amount",
            operators: ["eq", "in", "notIn"],
          },
        )}
        defaultOpen
      />,
    );

    expect(screen.getByRole("option", { name: "Equals" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "In" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Not in" })).toBeNull();
  });

  it("keeps list operators for enum default controls", () => {
    render(
      <HBFSGridColumnFilterControl
        context={makeContext(
          vi.fn(() => ok),
          {
            column: statusColumn,
            label: "Status",
            operators: ["eq", "in", "notIn"],
          },
        )}
        defaultOpen
      />,
    );

    expect(screen.getByRole("option", { name: "In" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Not in" })).toBeTruthy();
  });

  it("does not reinstate a cleared external model from a pending debounce", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    const { rerender } = render(
      <HBFSGridColumnFilterControl
        context={makeContext(setModel, {
          model: { op: "contains", value: "Old" },
        })}
        defaultOpen
      />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    rerender(<HBFSGridColumnFilterControl context={makeContext(setModel)} defaultOpen />);
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).not.toHaveBeenCalledWith({ op: "contains", value: "Cash" });
  });

  it("does not overwrite newer local typing when the last local commit reaches context", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    const { rerender } = render(
      <HBFSGridColumnFilterControl context={makeContext(setModel)} defaultOpen />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cas" } });
    act(() => vi.advanceTimersByTime(250));
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    rerender(
      <HBFSGridColumnFilterControl
        context={makeContext(setModel, {
          model: { op: "contains", value: "Cas" },
        })}
        defaultOpen
      />,
    );

    expect((screen.getByLabelText("Account") as HTMLInputElement).value).toBe("Cash");
  });
});
