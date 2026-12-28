import { Sel } from "@bmesh/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterResult, GridApi, GridSnapshot, NormalizedColumn } from "@bmesh/core";
import type { ColumnFilterSlotContext } from "@bmesh/react";
import { BMeshColumnFilterControl } from "./column-filter-control";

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
  selection: Sel.fromIds([]),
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

describe("BMeshColumnFilterControl", () => {
  it("does not install a document-wide focus guard observer", () => {
    const OriginalMutationObserver = globalThis.MutationObserver;
    const observe = vi.fn();
    const disconnect = vi.fn();
    const MutationObserverMock = vi.fn(() => ({ observe, disconnect }));
    globalThis.MutationObserver = MutationObserverMock as unknown as typeof MutationObserver;

    try {
      render(<BMeshColumnFilterControl context={makeContext()} defaultOpen />);

      expect(MutationObserverMock).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
    } finally {
      globalThis.MutationObserver = OriginalMutationObserver;
    }
  });

  it("renders a non-modal popover", () => {
    render(<BMeshColumnFilterControl context={makeContext()} defaultOpen />);

    expect(screen.getByRole("button", { name: "Filter: Account" })).toBeTruthy();
    const popover = document.querySelector("[data-bmesh-column-filter-popover]");
    expect(popover?.getAttribute("role")).not.toBe("dialog");
    expect(popover?.getAttribute("aria-modal")).toBeNull();
  });

  it("marks its button while a filter is on, with the same name and the word of the app", () => {
    const words = {
      messages: (key: string, fallback: unknown) =>
        key === "filter.triggerText" ? "Filtern" : fallback,
    } as Partial<ColumnFilterSlotContext<Row>>;
    const { rerender } = render(
      <BMeshColumnFilterControl context={makeContext(undefined, words)} />,
    );
    const button = screen.getByRole("button", { name: "Filter: Account" });
    expect(button.textContent).toBe("Filtern");
    expect(button.hasAttribute("data-bmesh-filtered")).toBe(false);
    rerender(
      <BMeshColumnFilterControl
        context={makeContext(undefined, { ...words, model: { op: "eq", value: "a" } })}
      />,
    );
    expect(screen.getByRole("button", { name: "Filter: Account" })).toBe(button);
    expect(button.hasAttribute("data-bmesh-filtered")).toBe(true);
    expect(button.textContent).toBe("Filtern");
  });

  it("debounces text scalar controls and clears timers on unmount", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    const { unmount } = render(
      <BMeshColumnFilterControl context={makeContext(setModel)} defaultOpen />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    unmount();
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).not.toHaveBeenCalled();
  });

  it("applies text scalar controls after the debounce window", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    render(<BMeshColumnFilterControl context={makeContext(setModel)} defaultOpen />);

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).toHaveBeenCalledWith({ op: "contains", value: "Cash" });
  });

  it("commits boolean controls immediately without a later string commit", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    render(
      <BMeshColumnFilterControl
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
      <BMeshColumnFilterControl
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
      <BMeshColumnFilterControl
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
      <BMeshColumnFilterControl
        context={makeContext(setModel, {
          model: { op: "contains", value: "Old" },
        })}
        defaultOpen
      />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    rerender(<BMeshColumnFilterControl context={makeContext(setModel)} defaultOpen />);
    act(() => vi.advanceTimersByTime(250));

    expect(setModel).not.toHaveBeenCalledWith({ op: "contains", value: "Cash" });
  });

  it("does not overwrite newer local typing when the last local commit reaches context", () => {
    vi.useFakeTimers();
    const setModel = vi.fn(() => ok);
    const { rerender } = render(
      <BMeshColumnFilterControl context={makeContext(setModel)} defaultOpen />,
    );

    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cas" } });
    act(() => vi.advanceTimersByTime(250));
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "Cash" } });
    rerender(
      <BMeshColumnFilterControl
        context={makeContext(setModel, {
          model: { op: "contains", value: "Cas" },
        })}
        defaultOpen
      />,
    );

    expect((screen.getByLabelText("Account") as HTMLInputElement).value).toBe("Cash");
  });

  describe("a range", () => {
    const dateColumn: NormalizedColumn<Row> = {
      kind: "schema",
      id: "date",
      copyable: true,
      column: { id: "date", field: "account", type: "date", header: "Amount" },
    };
    const moneyColumn: NormalizedColumn<Row> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "currency", header: "Amount" },
    };
    const range = (
      column: NormalizedColumn<Row> = amountColumn,
      operators: ColumnFilterSlotContext<Row>["operators"] = ["between", "gte", "lte"],
    ) => {
      vi.useFakeTimers();
      const setModel = vi.fn(() => ok);
      render(
        <BMeshColumnFilterControl
          context={makeContext(setModel, { column, label: "Amount", operators })}
          defaultOpen
        />,
      );
      const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
      const fill = (from: string, to: string): void => {
        fireEvent.change(field("Amount start"), { target: { value: from } });
        fireEvent.change(field("Amount end"), { target: { value: to } });
        act(() => vi.advanceTimersByTime(300));
      };
      return { setModel, field, fill };
    };

    it.each([
      [amountColumn, "20", "10"],
      [amountColumn, "9", "-10"],
      [amountColumn, "100", "20"],
      [moneyColumn, "9007199254740993.02", "9007199254740993.01"],
      [moneyColumn, "0.300000000000000001", "0.3"],
      [dateColumn, "2026-03-06", "2026-03-05"],
    ])("T-QS-12 refuses a start after its end, in words beside the field", (column, from, to) => {
      const { setModel, field, fill } = range(column);
      fill(from, to);
      expect(setModel).not.toHaveBeenCalled();
      const words = screen.getByRole("alert");
      expect(words.textContent).toBe("Not applied: the start is after the end.");
      for (const name of ["Amount start", "Amount end"]) {
        expect(field(name).getAttribute("aria-invalid")).toBe("true");
        expect(field(name).getAttribute("aria-describedby")).toBe(words.id);
      }
      fill(to, from);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(field("Amount start").getAttribute("aria-invalid")).toBeNull();
      expect(setModel).toHaveBeenCalledTimes(1);
    });

    it("T-QS-12 takes the same value twice, and says nothing before the user stops typing", () => {
      const { setModel, field, fill } = range();
      fill("20", "20.0");
      expect(setModel).toHaveBeenLastCalledWith({ op: "between", value: [20, 20] });
      fireEvent.change(field("Amount end"), { target: { value: "1" } });
      act(() => vi.advanceTimersByTime(200));
      fireEvent.change(field("Amount end"), { target: { value: "100" } });
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => vi.advanceTimersByTime(300));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(setModel).toHaveBeenLastCalledWith({ op: "between", value: [20, 100] });
    });

    it.each([
      [amountColumn, "20", 20],
      [moneyColumn, "9007199254740993.01", "9007199254740993.01"],
      [moneyColumn, "10.50", 10.5],
      [dateColumn, "2026-03-05", "2026-03-05"],
    ])("T-QS-13 takes one bound as an open range, exactly", (column, text, value) => {
      const { setModel, fill } = range(column);
      fill(text, "");
      expect(setModel).toHaveBeenLastCalledWith({ op: "gte", value });
      fill("", text);
      expect(setModel).toHaveBeenLastCalledWith({ op: "lte", value });
      fill("", "");
      expect(setModel).toHaveBeenLastCalledWith(null);
    });

    it("INV-5 says that both are needed where the adapter has no open range", () => {
      const { setModel, fill } = range(amountColumn, ["between"]);
      fill("20", "");
      expect(setModel).toHaveBeenLastCalledWith(null);
      expect(screen.getByRole("alert").textContent).toBe("Enter both values.");
    });

    it("keeps the filter while a field holds what is no value yet", () => {
      const { setModel, field, fill } = range();
      fill("10", "20");
      setModel.mockClear();
      const end = field("Amount end");
      Object.defineProperty(end, "validity", { value: { badInput: true } });
      fireEvent.change(end, { target: { value: "" } });
      act(() => vi.advanceTimersByTime(300));
      expect(setModel).not.toHaveBeenCalled();
    });

    it("empties the fields and the words with the clear button", () => {
      const { setModel, field, fill } = range();
      fill("20", "10");
      fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
      act(() => vi.advanceTimersByTime(300));
      expect(setModel).toHaveBeenLastCalledWith(null);
      expect(field("Amount start").value + field("Amount end").value).toBe("");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      ["0.0000001", 1e-7],
      ["1000000000000000000000", 1e21],
    ])("sends %s as the number that it is, for a server that takes no text", (text, value) => {
      const { setModel, fill } = range(amountColumn);
      fill(text, "");
      expect(setModel).toHaveBeenLastCalledWith({ op: "gte", value });
    });

    it("reads the fields when it is applied, and sends nothing that came from outside", () => {
      const { setModel, field, fill } = range();
      fill("20", "30");
      setModel.mockClear();
      // As a browser does from half a number to an empty field: no `change`, the value was "" already.
      const end = field("Amount end");
      let isHalf = true;
      Object.defineProperty(end, "validity", { get: () => ({ badInput: isHalf }) });
      fireEvent.input(end, { target: { value: "" } });
      act(() => vi.advanceTimersByTime(300));
      expect(setModel).not.toHaveBeenCalled();
      isHalf = false;
      fireEvent.keyUp(end, { key: "Backspace" });
      act(() => vi.advanceTimersByTime(300));
      expect(setModel.mock.calls).toEqual([[{ op: "gte", value: 20 }]]);
    });

    it("does not send a saved range again, and keeps its words", () => {
      vi.useFakeTimers();
      const setModel = vi.fn(() => ok);
      const at = (value: readonly [number, number]) => (
        <BMeshColumnFilterControl
          context={makeContext(setModel, {
            column: amountColumn,
            label: "Amount",
            operators: ["between", "gte", "lte"],
            model: { op: "between", value },
          })}
          defaultOpen
        />
      );
      const { rerender } = render(at([10, 20]));
      expect(screen.queryByRole("alert")).toBeNull();
      rerender(at([20, 10]));
      act(() => vi.advanceTimersByTime(300));
      expect(setModel).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toBe(
        "No row can match: the start is after the end.",
      );
    });

    it("says so when a saved range that is in force is the wrong way round", () => {
      render(
        <BMeshColumnFilterControl
          context={makeContext(undefined, {
            column: amountColumn,
            label: "Amount",
            operators: ["between", "gte", "lte"],
            model: { op: "between", value: [20, 10] },
          })}
          defaultOpen
        />,
      );
      expect(screen.queryByRole("alert")?.textContent).toMatch(/start is after the end/);
    });
  });
});
