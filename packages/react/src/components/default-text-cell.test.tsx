import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@bgrid/core";
import { DefaultTextCell } from "./default-text-cell";

interface Row {
  id: string;
  amount: number | null;
}

afterEach(() => cleanup());

const makeApi = (getFormattedCellValue: () => string, listeners: Array<() => void>): GridApi<Row> =>
  ({
    getFormattedCellValue,
    subscribeCell: (_rowId: string, _columnId: string, listener: () => void) => {
      listeners.push(listener);
      return () => {};
    },
    subscribeRow: (_rowId: string, listener: () => void) => {
      listeners.push(listener);
      return () => {};
    },
    focusCell: () => ({ ok: true, value: undefined }),
  }) as never;

const defaultCellProps = {
  columnType: "number",
  ariaSelected: false,
  ariaCurrent: false,
  className: "bgrid-cell",
  dataFocused: false,
  interactions: {},
};

describe("<DefaultTextCell>", () => {
  it("does not perform a redundant formatted-value read on mount", () => {
    const listeners: Array<() => void> = [];
    const getFormattedCellValue = vi.fn(() => "10");
    const api = makeApi(getFormattedCellValue, listeners);

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={1}
        {...defaultCellProps}
      />,
    );

    expect(screen.getByRole("gridcell").textContent).toBe("10");
    expect(getFormattedCellValue).toHaveBeenCalledTimes(1);
  });

  it("owns an explicit text node so empty cells can update later", () => {
    const listeners: Array<() => void> = [];
    let formatted = "";
    const api = makeApi(() => formatted, listeners);

    render(
      <DefaultTextCell
        api={api}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={1}
        {...defaultCellProps}
      />,
    );
    const cell = screen.getByRole("gridcell");

    expect(cell.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(cell.textContent).toBe("");

    formatted = "loaded";
    act(() => {
      listeners[0]?.();
    });

    expect(cell.textContent).toBe("loaded");
  });

  it("invokes the composerRef with the mounted element", () => {
    let received: HTMLElement | null = null;
    render(
      <DefaultTextCell
        api={makeApi(() => "10", [])}
        rowId="r1"
        columnId="amount"
        crossField={false}
        ariaColIndex={2}
        {...defaultCellProps}
        composerRef={(el) => {
          received = el;
        }}
      />,
    );
    expect(received).not.toBeNull();
  });
});
